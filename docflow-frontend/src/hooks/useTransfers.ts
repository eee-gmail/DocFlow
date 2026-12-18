import { useEffect, useRef, useState } from 'react'
import {remember,forget,recover,authorize,canAuthorize,hasSourceHandle} from '../lib/handles'
import { api, ApiError,reportEvent } from '../services/api'
import type { FileVersion, Upload } from '../services/contract'

type State = 'queued' | 'hashing' | 'uploading' | 'retrying' | 'paused' | 'merging' | 'done' | 'error'
type Execution = {id:string; controller:AbortController; done?:Promise<void>; uploadId?:string}
const configuredConcurrency=Number(import.meta.env.VITE_UPLOAD_CONCURRENCY || 3)
export const uploadConcurrency=Number.isInteger(configuredConcurrency)&&configuredConcurrency>=1&&configuredConcurrency<=100 ? configuredConcurrency : 3
const configuredChunkMiB = Number(import.meta.env.VITE_UPLOAD_CHUNK_MIB || 8)
export const defaultChunkMiB = Number.isInteger(configuredChunkMiB) && configuredChunkMiB >= 5 && configuredChunkMiB <= 10
  ? configuredChunkMiB : 8
export type Transfer = { id: string; projectId: string; name: string; size: number; hash?: string; wasActive?:boolean;duplicate?:boolean; uploaded: number; hashProgress: number;
  status: State; uploadId?: string; error?: string; chunkSize: number; path?: string; destination?:string; folderBatchId?: string; replace?: FileVersion;
  verifiedModified?: number; revisionNo?:number; expiresAt?:string; interrupted?:boolean; sent?:number;
  speed: number; confirmed?: number[]; sending?: number[]; backoff?: number[]; failed?: number[]; initKey?: string; restartIfClosed?: boolean }
export const validUploadSize = (size: number) => size > 0 && size <= 5 * 1024 ** 3
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
export const delay = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason)
  const abort = () => { window.clearTimeout(timer); reject(signal.reason) }
  const timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
  signal.addEventListener('abort', abort, { once: true })
})
type HashState = { checkpoint?: {offset:number; state:Uint8Array}; digest?:string }
export const hashFile = (file: File, signal: AbortSignal, progress = (_percent: number) => {}, cache?:HashState) => new Promise<string>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason)
  const worker = new Worker(new URL('../workers/hash.worker.ts', import.meta.url), { type: 'module' })
  const dispose = () => { worker.terminate(); signal.removeEventListener('abort', abort) }
  const abort = () => { dispose(); reject(signal.reason) }
  signal.addEventListener('abort', abort, { once: true })
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') {
      if (cache) cache.checkpoint = data.checkpoint
      progress(data.progress)
    }
    else { dispose(); if (data.type === 'done') resolve(data.hash); else reject(new Error(data.message)) }
  }
  worker.onerror = () => { dispose(); reject(new Error('校验工作线程启动失败')) }
  worker.postMessage({ file, chunkSize: 4 * 1024 ** 2, checkpoint:cache?.checkpoint, resumable:!!cache })
})
async function chunkHash(bytes: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await bytes.arrayBuffer())
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2,'0')).join('')
}
async function retry<T>(fn: () => Promise<T>, signal: AbortSignal, waiting: () => void): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try { return await fn() } catch (error) {
      signal.throwIfAborted()
      if (attempt >= 3 || !(error instanceof TypeError || error instanceof ApiError && [429,500,502,503,504].includes(error.status))) throw error
      waiting()
      while (!navigator.onLine) await delay(600,signal)
      // A transport can report online even while DevTools blocks requests.
      await delay([1000,5000,30000][attempt] + Math.random() * 300,signal)
    }
  }
}
function readQueue(key: string): Transfer[] {
  try {
    return JSON.parse(localStorage.getItem(key) || '[]').map((t: Transfer) =>
      t.status === 'error' ? { ...t, sent:0, speed: 0 } : { ...t, sent:0, status: 'paused', wasActive:t.status!=='paused', speed: 0, error: undefined })
  } catch { return [] }
}
export function useTransfers(userId: string, onComplete: (project: string,duplicate?:boolean) => void, chunkMiB = defaultChunkMiB, concurrency = uploadConcurrency) {
  const key = 'docflow.transfers.v2.' + userId
  const [queue,setQueue] = useState<Transfer[]>(() => readQueue(key))
  const latestQueue = useRef(queue)
  latestQueue.current = queue
  const sources = useRef(new Map<string, File>())
  // Only the task's own restored handle can reuse a digest across reloads.
  const hashes = useRef(new WeakMap<File, HashState>())
  const attachRestored = (t:Transfer,file:File) => {
    if(t.uploadId && t.hash && /^[a-f0-9]{64}$/i.test(t.hash) && hasSourceHandle(file) &&
       file.name===t.name && file.size===t.size && file.lastModified>0 &&
       file.lastModified===t.verifiedModified){
      hashes.current.set(file,{digest:t.hash})
    }
    sources.current.set(t.id,file)
  }
  const run = useRef<Execution | null>(null)
  const cancelling = useRef(new Set<string>())
  const callback = useRef(onComplete)
  callback.current = onComplete
  const update = (id: string, patch: Partial<Transfer>) => setQueue(old => old.map(t => t.id === id ? {...t,...patch} : t))

  const original=useRef(queue)
  useEffect(()=>{
    let alive=true
    async function restore(){
      for(const t of original.current){
        if(!alive)return
        const stillWaiting=()=>alive&&!sources.current.has(t.id)&&!cancelling.current.has(t.id)&&latestQueue.current.some(a=>a.id===t.id&&['paused','error'].includes(a.status))
        try{
          let task=t.uploadId?await api.task(t.uploadId):undefined
          if(!stillWaiting())continue
          if(task?.status==='UPLOADING'&&task.uploadedChunks.length===task.totalChunks&&t.wasActive&&!task.errorCode)
            task=await api.complete(task.uploadId,new AbortController().signal)
          while(alive&&task?.status==='MERGING'){await new Promise(r=>setTimeout(r,900));if(!alive)return;task=await api.task(task.uploadId)}
          if(!stillWaiting())continue
          if(task?.status==='COMPLETED'){
            update(t.id,{status:'done',uploaded:t.size,duplicate:task.duplicate,revisionNo:task.file?.revisionNo,error:undefined})
            forget(key+t.id);callback.current(t.projectId,task.duplicate);continue
          }
          if(task?.status==='UPLOADING'){
            const uploaded=task.uploadedChunks.reduce((sum,n)=>sum+Math.min(task!.chunkSize,t.size-n*task!.chunkSize),0)
            update(t.id,{uploaded,confirmed:task.uploadedChunks,chunkSize:task.chunkSize,expiresAt:task.expiresAt,sending:[],backoff:[]})
          }
          const f=await recover(key+t.id).catch(()=>undefined)
          if(!stillWaiting())continue
          if(!f||f.name!==t.name||f.size!==t.size){update(t.id,{error:canAuthorize(key+t.id)?'请授权读取原文件，或重选原文件进行校验':'请重选原文件以校验并补传缺片'});continue}
          attachRestored(t,f)
          reportEvent('UPLOAD_RESTORED',t)
          const failed=task?.status==='FAILED' || task?.status==='CANCELLED'
          update(t.id,{status:failed?'error':t.wasActive&&!task?.errorCode?'queued':t.status,
            error:failed?'原任务已终止，重试将重新上传':task?.errorCode==='UPLOAD_WINDOW_CLOSED'?'窗口关闭，延期后继续':t.error})
        }catch(error){if(stillWaiting())update(t.id,{status:'error',error:message(error)})}
      }
    }
    void restore();return ()=>{alive=false}
  },[key])
  const lastSaved = useRef<Transfer[] | undefined>(undefined)
  useEffect(() => {
    const persist = () => {
      const current = latestQueue.current
      if (current === lastSaved.current) return
      try {
        localStorage.setItem(key, JSON.stringify(current.filter(task => task.status !== 'done')))
        lastSaved.current = current
      } catch { /* browser storage may be unavailable */ }
    }
    const checkpoint = window.setInterval(persist, 750)
    window.addEventListener('pagehide', persist)
    return () => {
      window.clearInterval(checkpoint)
      window.removeEventListener('pagehide', persist)
      persist()
    }
  }, [key])
  useEffect(() => () => run.current?.controller.abort(),[])
  useEffect(() => {
    if (run.current) return
    const t = queue.find(task => task.status === 'queued' && sources.current.has(task.id) && !cancelling.current.has(task.id))
    if (!t) return
    const file = sources.current.get(t.id)!
    const controller = new AbortController()
    const signal = controller.signal
    const execution: Execution = {id:t.id,controller}
    run.current = execution
    const waiting = () => update(t.id,{status:'retrying',speed:0})
    const work = async () => {
      try {
        const cache = hashes.current.get(file) ?? {}
        hashes.current.set(file,cache)
        if (!cache.digest) {
          const hashProgress = Math.floor((cache.checkpoint?.offset ?? 0) / file.size * 100)
          update(t.id,{status:'hashing',error:undefined,hashProgress,sending:[],backoff:[],failed:[]})
          cache.digest = await hashFile(file,signal,p => update(t.id,{hashProgress:p}),cache)
          cache.checkpoint = undefined
        }
        const hash = cache.digest
        signal.throwIfAborted()
        if (t.hash && t.hash !== hash) {
          forget(key+t.id);reportEvent('FILE_CONFLICT',t)
          sources.current.delete(t.id)
          throw new Error('内容与原任务不同，请重选原文件')
        }
        update(t.id,{hash,verifiedModified:hasSourceHandle(file)?file.lastModified:undefined,
          hashProgress:100,status:'uploading',sending:[],backoff:[],failed:[],interrupted:false})
        let task: Upload
        const initialize = (key: string) => retry(()=>api.init({ projectId:t.projectId,name:t.name,size:t.size,sha256:hash,
          chunkSize:t.chunkSize,relativePath:t.destination?t.destination+'/'+(t.path||t.name):t.path,replace:t.replace },key,signal),signal,waiting)
        const restart = () => {
          const initKey = crypto.randomUUID()
          update(t.id, { initKey, uploadId: undefined, uploaded: 0, confirmed: [] })
          return initialize(initKey)
        }
        if (t.uploadId) {
          try { task = await retry(()=>api.task(t.uploadId!,signal),signal,waiting) }
          catch (error) {
            if (!t.restartIfClosed || !(error instanceof ApiError) || ![404,410].includes(error.status)) throw error
            task = await restart()
          }
          if (t.restartIfClosed && ['FAILED','EXPIRED','CANCELLED'].includes(task.status)) task = await restart()
        } else task = await initialize(t.initKey || t.id)
        const uploadId = task.uploadId
        execution.uploadId = uploadId
        update(t.id,{uploadId,restartIfClosed:false,expiresAt:task.expiresAt})
        const closedMessage = '上传窗口已关闭。请在本阶段重新放权后点击继续，已确认分片保留至任务到期。'
        if (task.status === 'UPLOADING') {
          const length = (n: number) => Math.min(task.chunkSize,file.size-n*task.chunkSize)
          const done = new Set(task.uploadedChunks)
          let uploaded = [...done].reduce((sum,n)=>sum+length(n),0)
          const start = performance.now(), base = uploaded
          const pending = Array.from({length:task.totalChunks},(_,i)=>i).filter(n=>!done.has(n))
          update(t.id,{status:'uploading',uploaded,confirmed:[...done],chunkSize:task.chunkSize})
          if(task.errorCode==='UPLOAD_WINDOW_CLOSED')throw new ApiError(closedMessage,403,task.errorCode)
          let failure: unknown
          const sending=new Set<number>(),backoff=new Set<number>(),failed=new Set<number>()
          const publish=()=>update(t.id,{sending:[...sending],backoff:[...backoff],failed:[...failed],
            status:backoff.size?'retrying':'uploading',speed:backoff.size?0:(uploaded-base)/Math.max(.1,(performance.now()-start)/1000)})
          let cursor=0
          const workers = Array.from({length:Math.min(pending.length,concurrency)},async () => {
            let current:number|undefined
            try {
              while (cursor<pending.length && !failure) {
                signal.throwIfAborted()
                const n = pending[cursor++]
                current=n
                sending.add(n); publish()
                const bytes = file.slice(n*task.chunkSize,n*task.chunkSize+length(n))
                const h = await chunkHash(bytes)
                await retry(()=>{
                  if(backoff.delete(n)){sending.add(n);publish()}
                  return api.chunk(uploadId,n,bytes,h,signal)
                },signal,()=>{sending.delete(n);backoff.add(n);publish()})
                sending.delete(n)
                uploaded += bytes.size
                done.add(n)
                update(t.id,{uploaded,sent:(t.sent??0)+uploaded-base,confirmed:[...done]});publish();current=undefined
              }
            } catch (error) {
              if(current!==undefined){
                sending.delete(current);backoff.delete(current)
                if(!signal.aborted&&!(error instanceof ApiError && error.code==='UPLOAD_WINDOW_CLOSED'))failed.add(current)
                publish()
              }
              if(error instanceof ApiError&&error.code==='UPLOAD_WINDOW_CLOSED')failure=error
              else failure ??= error
            }
          })
          await Promise.all(workers)
          if (failure) throw failure
          task = await retry(()=>api.complete(uploadId,signal),signal,waiting)
        }
        while (task.status === 'MERGING') {
          update(t.id,{status:'merging',uploaded:file.size,speed:0})
          await delay(700,signal)
          task = await retry(()=>api.task(uploadId,signal),signal,waiting)
        }
        if (task.status === 'UPLOADING' && task.errorCode === 'UPLOAD_WINDOW_CLOSED')
          throw new ApiError(closedMessage,403,task.errorCode)
        if (task.status !== 'COMPLETED') throw new Error(task.errorCode || task.status)
        forget(key+t.id);update(t.id,{status:'done',duplicate:task.duplicate,revisionNo:task.file?.revisionNo,uploaded:file.size,speed:0,confirmed:task.uploadedChunks})
        sources.current.delete(t.id)
        callback.current(t.projectId,task.duplicate)
      } catch (error) {
        if (error instanceof ApiError && error.code === 'UPLOAD_WINDOW_CLOSED') {
          update(t.id,{status:'paused',speed:0,error:'窗口已关闭，重新放权后可继续未过期的同阶段任务。'})
          return
        }
        if(!signal.aborted)reportEvent('UPLOAD_FAILED',latestQueue.current.find(row=>row.id===t.id)??t)
        const interrupted=error instanceof TypeError && /fetch|network|load failed/i.test(message(error))
        update(t.id,signal.aborted ? {status:'paused',speed:0} : {status:'error',interrupted,
          error:interrupted?'网络连接中断，请检查网络后重试':message(error),speed:0})
      } finally {
        run.current = null
        setQueue(old => [...old])
      }
    }
    execution.done = work()
  },[queue,concurrency])
  const add = (projectId: string, list: Iterable<File>, replace?: FileVersion, destination='') => {
    const files = Array.from(list)
    const batches=new Map<string,string>()
    const tasks = files.map(file => {
      const id = crypto.randomUUID()
      remember(key+id,file);sources.current.set(id,file)
      const root=file.webkitRelativePath.split('/')[0]
      if(root&&!batches.has(root))batches.set(root,crypto.randomUUID())
      const folderBatchId=batches.get(root)
      const invalid = !validUploadSize(file.size)
      return {id,projectId,name:file.name,size:file.size,path:file.webkitRelativePath || undefined,destination,folderBatchId,
        chunkSize:chunkMiB * 1024 ** 2,replace,uploaded:0,hashProgress:0,speed:0,
        status:invalid ? 'error' : 'queued',error:invalid ? '文件须大于 0 字节且不超过 5 GiB' : undefined} satisfies Transfer
    })
    setQueue(old => [...old,...tasks])
  }
  const resumeFolder = (tasks: Transfer[], files: FileList) => {
    const candidates = new Map(Array.from(files, file => [file.webkitRelativePath, file]))
    const restored = new Set<string>()
    for (const task of tasks) {
      if (!task.path || sources.current.has(task.id) || !['paused','error'].includes(task.status)) continue
      const file = candidates.get(task.path)
      if (!file || file.size !== task.size || !validUploadSize(file.size)) continue
      sources.current.set(task.id, file)
      reportEvent('UPLOAD_RESELECT',task);restored.add(task.id)
    }
    if (restored.size) {
      setQueue(old => old.map(task => restored.has(task.id) ? { ...task, status: 'queued', error: undefined, restartIfClosed: task.status === 'error' } : task))
    }
    return restored.size
  }
  const cancelMany = async (tasks: Transfer[]) => {
    const targets = tasks.filter(t => !['done','merging'].includes(t.status) && !cancelling.current.has(t.id))
    for (const task of targets) cancelling.current.add(task.id)
    const results = []
    for (const t of targets) {
      try {
        const execution = run.current?.id === t.id ? run.current : undefined
        execution?.controller.abort()
        await execution?.done
        const latest = latestQueue.current.find(item => item.id === t.id)
        const uploadId = execution?.uploadId || latest?.uploadId || t.uploadId
        if (uploadId && latest?.status !== 'done') {
          try { await api.cancel(uploadId) } catch (error) {
            if (!(error instanceof ApiError)) throw error
            if (error.status === 409) {
              const task = await api.task(uploadId)
              if (task.status === 'MERGING') throw new Error('服务端正在合并，请继续查询任务以查看结果')
              if (!['COMPLETED','FAILED','CANCELLED','EXPIRED'].includes(task.status)) throw error
              if (task.status === 'COMPLETED') {
                sources.current.delete(t.id)
                update(t.id, {status:'done', uploaded:t.size, speed:0})
                callback.current(t.projectId,task.duplicate)
                results.push(`${t.name}：文件已保存`)
                continue
              }
            } else if (![404,410].includes(error.status)) throw error
          }
        }
        if (latest?.status === 'done') { results.push(`${t.name}：文件已保存`); continue }
        sources.current.delete(t.id)
        forget(key+t.id);reportEvent('UPLOAD_LOCAL_CANCEL',t)
        setQueue(old => old.filter(item => item.id !== t.id))
      } catch (error) {
        update(t.id, { status: 'paused', speed: 0, error: message(error) })
        results.push(`${t.name}：${message(error)}`)
      } finally { cancelling.current.delete(t.id) }
    }
    return { cancelled: targets.length - results.length, errors: results }
  }
  return {
    queue,add,resumeFolder,cancelMany,
    controlMany: (tasks:Transfer[],pause:boolean)=>{
      tasks.forEach(t=>reportEvent(pause?'UPLOAD_PAUSE':t.status==='error'?'UPLOAD_RETRY':'UPLOAD_RESUME',t))
      const ids=new Set(tasks.map(t=>t.id))
      if(pause&&run.current&&ids.has(run.current.id))run.current.controller.abort()
      setQueue(old=>old.map(t=>{
        if(!ids.has(t.id)||cancelling.current.has(t.id))return t
        if(pause)return ['queued','hashing','uploading','retrying'].includes(t.status)?{...t,status:'paused',speed:0}:t
        return ['paused','error'].includes(t.status)&&validUploadSize(t.size)&&sources.current.has(t.id)
          ?{...t,status:'queued',error:undefined,restartIfClosed:t.status==='error'}:t
      }))
    },
    pause: (t: Transfer) => {
      if (cancelling.current.has(t.id)) return
      reportEvent('UPLOAD_PAUSE',t)
      if (run.current?.id === t.id) run.current.controller.abort()
      else update(t.id,{status:'paused'})
    },
    resume: (t: Transfer, file?: File) => {
      if (!validUploadSize(t.size) || cancelling.current.has(t.id)) return
      if (file && (t.name !== file.name || t.size !== file.size)) { reportEvent('FILE_CONFLICT',t);update(t.id,{error:'请选择同名且大小相同的原文件'}); return }
      reportEvent(file?'UPLOAD_RESELECT':t.status==='error'?'UPLOAD_RETRY':'UPLOAD_RESUME',t)
      if (file) sources.current.set(t.id,file)
      if (!sources.current.has(t.id)) { update(t.id,{error:'重选原文件以继续'}); return }
      update(t.id,{status:'queued',error:undefined,restartIfClosed:t.status==='error'})
    },
    canAuthorize:(t:Transfer)=>canAuthorize(key+t.id),
    authorize:async(t:Transfer)=>{
      try{
        const f=await authorize(key+t.id)
        if(!f||f.name!==t.name||f.size!==t.size)throw Error()
        if(!latestQueue.current.some(v=>v.id===t.id&&['paused','error'].includes(v.status)))return
        attachRestored(t,f);reportEvent('UPLOAD_RESTORED',t)
        update(t.id,{status:'queued',error:undefined,restartIfClosed:t.status==='error'})
      }catch{update(t.id,{error:'暂时无法读取，请重新选择原文件'})}
    },
    hasFile: (t: Transfer) => sources.current.has(t.id),
    replaceFolder: async (tasks: Transfer[], files: File[]) => {
      const projectId = tasks[0]?.projectId
      if (!projectId || !files.length) return
      if (!files.some(file => validUploadSize(file.size))) throw new Error('新文件夹没有可上传的文件')
      if (!(await api.project(projectId)).canUpload) throw new Error('当前项目上传窗口已关闭')
      const ids = new Set(tasks.map(task => task.id))
      const unfinished = latestQueue.current.filter(t => ids.has(t.id) && t.status !== 'done')
      if (!unfinished.length || unfinished.some(t => t.status === 'merging' || cancelling.current.has(t.id))) {
        throw new Error('原文件夹的任务已变化，请刷新列表后再操作')
      }
      const result = await cancelMany(unfinished)
      if (result.errors.length || result.cancelled !== unfinished.length) throw new Error(`已取消 ${result.cancelled} 项，新文件夹未入队。${result.errors[0] || '请查看原任务状态后再试'}`)
      add(projectId, files, undefined, tasks[0].destination)
    },
  }
}
export type TransferManager = ReturnType<typeof useTransfers>
