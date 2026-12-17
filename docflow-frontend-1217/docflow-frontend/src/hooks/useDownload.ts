import { useEffect, useRef, useState } from 'react'
import { api, ApiError, checked, reportEvent } from '../services/api'
import type { FileRow } from '../services/contract'
import { directory as fileDirectory } from '../Desk'
import {listDownloads,saveDownload,getDownload,type Source,type DownloadFile} from '../lib/downloadStore'
import {DownloadChanged,partSize,downloadWriter} from '../lib/downloadWriter'
import {removePartial} from '../lib/downloadCleanup'
import { delay, hashFile } from './useTransfers'

type Pickers = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
  showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>
}
const pickers = () => window as Pickers
export const supportsBatchSave = () => window.isSecureContext && typeof pickers().showDirectoryPicker === 'function' &&
  'locks' in navigator && 'indexedDB' in window

type Status = 'queued' | 'preparing' | 'downloading' | 'verifying' | 'paused' | 'done' | 'error' | 'ready' | 'handedOff'
type Mode = 'stream' | 'browser' | 'zip'
export type DownloadItem = {
  id: string; projectId:string; name: string; mode: Mode; status: Status; bytes: number; total: number; speed: number;
  url?: string; error?: string; restartRequired?: boolean; writing?:boolean
  path?:string; folder?:string; revisionNo?:number; resumedAt?:number; interrupted?:boolean; fileCount?:number
  received?:number; expiresAt?:string
}
const metadata = (files:DownloadFile[]) => files.length > 1 ? {fileCount:files.length} :
  {path:files[0].relativePath,folder:files[0].folder,revisionNo:files[0].revisionNo}
type WritableHandle=FileSystemFileHandle & {
  queryPermission(options:{mode:'readwrite'}):Promise<PermissionState>
  requestPermission(options:{mode:'readwrite'}):Promise<PermissionState>
}
const writeAccess={mode:'readwrite'} as const
function exclusive(id:string,work:()=>Promise<void>){
  return navigator.locks.request('docflow.download.'+id,{ifAvailable:true},async lock=>{
    if(!lock)throw Error('此任务正在其他页面下载，请在原页面操作')
    await work()
  })
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const pickerCancelled = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'
export const streamCanPause = (task: DownloadItem) => task.mode === 'stream' && ['queued','preparing','downloading','verifying'].includes(task.status)
export const streamCanResume = (task: DownloadItem) => task.mode === 'stream' && (task.status === 'paused' || task.status === 'error' && !task.restartRequired)

async function newTarget(directory: FileSystemDirectoryHandle, name: string) {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || '底稿'
  const dot = safe.lastIndexOf('.')
  const stem = dot > 0 ? safe.slice(0, dot) : safe
  const suffix = dot > 0 ? safe.slice(dot) : ''
  for (let index = 0; ; index++) {
    const candidate = index ? `${stem} (${index})${suffix}` : safe
    try { await directory.getFileHandle(candidate) }
    catch (error) {
      if (error instanceof DOMException && error.name === 'TypeMismatchError') continue
      if (error instanceof DOMException && error.name === 'NotFoundError') return directory.getFileHandle(candidate, { create:true })
      throw error
    }
  }
}

// Completed history is scoped to this tab and account. Do not retain handles,
// server URLs or cached file contents after a successful verification.
function history(owner?:string):DownloadItem[]{
  if(!owner)return []
  try{
    const rows=JSON.parse(sessionStorage.getItem('docflow.downloads.done.'+owner)??'[]')
    return Array.isArray(rows)?rows.filter(t=>t?.mode==='stream'&&t.status==='done').slice(0,20):[]
  }catch{return []}
}

export function useDownload(notify: (message:string) => void, owner?:string) {
  const [tasks,setTasks] = useState<DownloadItem[]>(()=>history(owner))
  const [picking,setPicking] = useState(false)
  const sources = useRef(new Map<string, Source>())
  const execution = useRef<{ id: string; controller: AbortController } | undefined>(undefined)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; execution.current?.controller.abort() }
  }, [])
  const update = (id: string, patch: Partial<DownloadItem>) => setTasks(rows => rows.map(row => row.id === id ? {...row,...patch} : row))
  useEffect(()=>{
    if(!owner||!supportsBatchSave())return
    let live=true
    void (async()=>{
      const saved=await listDownloads(owner)
      const restored:DownloadItem[]=[]
      for(const src of saved){
        if(!live)return
        if(!src.handle||sources.current.has(src.key))continue
        const canWrite=await (src.handle as WritableHandle).queryPermission(writeAccess).catch(()=>'prompt')==='granted'
        if(!live||sources.current.has(src.key))continue
        sources.current.set(src.key,src)
        restored.push({id:src.key,name:src.handle.name,projectId:src.files[0].projectId,mode:'stream',...metadata(src.files),
          status:src.error?'error':canWrite&&src.active?'queued':'paused',bytes:src.bytes,total:src.files[0].size,speed:0,
          resumedAt:src.resumedAt, interrupted:src.interrupted,
          error:canWrite?src.error:'请授权写入原下载文件后继续'})
      }
      if(live&&restored.length){
        setTasks(rows=>[...restored,...rows])
        notify('已恢复 '+restored.length+' 个未完成任务，可在传输中心查看')
      }
    })().catch(()=>{if(live)notify('无法读取下载记录，请检查浏览器存储权限')})
    return ()=>{live=false}
  },[owner])
  const enqueue = async (files: FileRow[], mode: Mode, handle?: FileSystemFileHandle,directory?:FileSystemDirectoryHandle,modified?:number) => {
    const id = crypto.randomUUID()
    const name = mode === 'zip' ? '底稿文件.zip' : files[0].name
    // A partial file must have exactly one writer, even when another download is paused.
    const selection=files.map(file=>{
      const {id,version,projectId,relativePath,revisionNo,sha256,size}=file
      return {id,version,projectId,relativePath,revisionNo,sha256,size,folder:fileDirectory(file)}
    })
    const src:Source={files:selection,handle,directory,modified,bytes:0,committed:0,key:id,owner:owner??'',active:true}
    if(handle)await saveDownload(src)
    sources.current.set(id,src)
    setTasks(rows => [...rows, { id,projectId:files[0].projectId, name:handle?.name||name, mode, status:'queued', bytes:0, total:mode === 'zip' ? 0 : files[0].size, speed:0,...metadata(selection) }])
  }
  useEffect(() => {
    if (execution.current) return
    const task = tasks.find(row => row.status === 'queued')
    if (!task) return
    const source = sources.current.get(task.id)
    if (!source) return
    const controller = new AbortController()
    const signal = controller.signal
    execution.current = { id:task.id, controller }
    const run = async () => {
      update(task.id, { status:'preparing', error:undefined, interrupted:false, speed:0,writing:false })
      try {
        if(source.handle){
          const saved=await getDownload(source.owner,task.id)
          if(!saved)throw new DownloadChanged('下载已在其他页面完成或移除')
          Object.assign(source,saved,{active:true,error:undefined,interrupted:false})
          update(task.id,{bytes:source.bytes})
          if(source.job&&Date.parse(source.job.expiresAt)<=Date.now()){
            source.job=undefined
            source.requestKey=crypto.randomUUID()
          }
          await saveDownload(source)
        }
        let job = source.job ?? await api.download(source.files.map(({id,version})=>({fileId:id,version})), source.requestKey??source.key, signal)
        source.job = job
        while (job.status === 'BUILDING') {
          await delay(750, signal)
          job = await api.downloadStatus(job.id, signal)
          source.job = job
        }
        if (job.status !== 'READY') throw new DownloadChanged(job.status==='FAILED'?'打包失败，请返回项目重新下载':'下载任务已失效，请重新下载')
        const file = source.files[0]
        const url = task.mode === 'zip' ? api.archive(job.id) : api.content(file.id, job.id)
        if (!source.handle) {
          update(task.id, { status:'ready', url, expiresAt:job.expiresAt })
          if (task.mode === 'browser') {
            const link = document.createElement('a')
            link.href = url
            link.download = task.name
            link.click()
            update(task.id, { status:'handedOff' })
          }
          sources.current.delete(task.id)
          return
        }
        const head = await checked(await fetch(url, {method:'HEAD', signal}))
        const etag = head.headers.get('ETag')
        if (!etag || etag.startsWith('W/') || source.etag && source.etag !== etag ||
          Number(head.headers.get('Content-Length')) !== file.size || head.headers.get('X-File-SHA256') !== file.sha256) {
          throw new DownloadChanged('文件版本或下载元数据已变化，请重新下载')
        }
        source.etag = etag
        if (source.bytes>0 && source.bytes<file.size) source.resumedAt=source.bytes
        update(task.id,{resumedAt:source.resumedAt})
        await saveDownload(source)
        await transferFile(task, source, url, etag, signal, patch => update(task.id, patch))
        await saveDownload(source,undefined,true)
        try{
          const completed={...task,status:'done',bytes:task.total,speed:0,error:undefined,resumedAt:source.resumedAt,received:undefined}
          sessionStorage.setItem('docflow.downloads.done.'+source.owner,JSON.stringify(
            [completed,...history(owner).filter(row=>row.id!==task.id)].slice(0,20)))
        }catch{ /* Saving the history is optional. */ }
        reportEvent('DOWNLOAD_VERIFIED',{...task,bytes:task.total});update(task.id, { status:'done', speed:0 })
        sources.current.delete(task.id)
      } catch (error) {
        const unavailable = error instanceof ApiError && [404,409,410,412,416].includes(error.status)
        const restartRequired = error instanceof DownloadChanged || unavailable
        const interrupted = !signal.aborted && error instanceof TypeError && /fetch|network|load failed/i.test(message(error))
        const reason = signal.aborted ? undefined : unavailable ? '下载任务或文件版本已失效，请返回项目重新下载'
          : interrupted ? '网络连接中断，请检查网络后重试' : message(error)
        if(source.handle){
          source.active=false
          source.error=reason
          source.interrupted=interrupted
          await saveDownload(source,undefined,restartRequired).catch(()=>{})
        }
        if(!signal.aborted)reportEvent('DOWNLOAD_FAILED',{...task,bytes:source.bytes})
        update(task.id, { status:signal.aborted ? 'paused' : 'error', bytes:source.bytes, speed:0, restartRequired,writing:false,
          interrupted,error:reason })
        if (restartRequired) sources.current.delete(task.id)
      } finally {
        execution.current = undefined
        if (alive.current) setTasks(rows => [...rows])
      }
    }
    if(task.mode==='stream')void exclusive(task.id,run).catch(error=>{
      execution.current=undefined
      update(task.id,{status:'paused',speed:0,error:message(error)})
    })
    else void run()
  }, [tasks])

  const removing=useRef(new Set<string>())
  async function addTarget(directory:FileSystemDirectoryHandle,file:FileRow){
    const handle=await newTarget(directory,file.name)
    const initial=await handle.getFile()
    if(initial.size)throw Error('目标已存在，请重新选择目录')
    try {
      await enqueue([file],'stream',handle,directory,initial.lastModified)
    } catch(error) {
      await removePartial(handle,directory,0,initial.lastModified,file.size).catch(()=>{})
      throw error
    }
  }
  const choose = async (work: () => Promise<void>) => {
    if (picking) return
    setPicking(true)
    try { await work() } catch (error) { if (!pickerCancelled(error)) notify(message(error)) }
    finally { setPicking(false) }
  }
  return {
    tasks,picking,
    start: (file: FileRow) => void choose(async () => {
      if(!supportsBatchSave()){enqueue([file],'browser');return}
      const dir=await pickers().showDirectoryPicker!({mode:'readwrite'})
      if(alive.current){await addTarget(dir,file);notify('已加入下载队列，重名文件自动编号')}
    }),
    cancel:async(items:DownloadItem[])=>{
      const rows=items.filter(t=>streamCanResume(t)&&!removing.current.has(t.id))
      if(!rows.length||!confirm('取消 '+rows.length+' 项下载并删除对应的本地未完成文件？'))return
      rows.forEach(t=>removing.current.add(t.id))
      for(const t of rows){
        try{
          const src=sources.current.get(t.id)
          if(!src?.handle||!src.directory)throw Error()
          await exclusive(t.id,async()=>{
            const saved=await getDownload(src.owner,t.id)
            if(!saved?.handle||!saved.directory)return
            await saveDownload(saved,undefined,true)
            try{
              await removePartial(saved.handle,saved.directory,saved.committed,saved.modified,t.total)
            }catch{notify(t.name+' 已取消，文件已完整、已变化或无删除权限，请检查本地目录')}
          })
        }catch(error){
          notify(message(error))
          removing.current.delete(t.id)
          continue
        }
        reportEvent('DOWNLOAD_CANCEL',t)
        sources.current.delete(t.id)
        setTasks(old=>old.filter(x=>x.id!==t.id))
        removing.current.delete(t.id)
      }
    },
    batch: (files: FileRow[]) => void choose(async () => {
      if (!supportsBatchSave() || !files.length) return
      const directory = await pickers().showDirectoryPicker!({ mode:'readwrite' })
      let count = 0
      try {
        for (const file of files) {
          if (!alive.current) return
          await addTarget(directory,file)
          count++
        }
      } finally { if (count) notify(`已加入 ${count} 个下载任务`) }
    }),
    zip: (files: FileRow[]) => { if (files.length > 1) enqueue(files, 'zip') },
    pause: (items: DownloadItem[]) => {
      items.filter(streamCanPause).forEach(t=>reportEvent('DOWNLOAD_PAUSE',t))
      const ids = new Set(items.filter(streamCanPause).map(item => item.id))
      const current = execution.current
      if (current && ids.has(current.id)) current.controller.abort()
      for(const row of items.filter(t=>ids.has(t.id)&&t.status==='queued')){
        const src=sources.current.get(row.id)
        if(src)void exclusive(row.id,async()=>{
          const saved=await getDownload(src.owner,src.key)
          if(saved)await saveDownload({...saved,active:false})
        }).catch(()=>notify('暂停状态未能保存'))
      }
      setTasks(rows => rows.map(row => ids.has(row.id) && row.status === 'queued' ? {...row,status:'paused'} : row))
    },
    dismiss: (item:DownloadItem)=>{
      if(item.status!=='error'||streamCanResume(item))return
      sources.current.delete(item.id)
      setTasks(rows=>rows.filter(t=>t.id!==item.id))
    },
    retryRequest: (item:DownloadItem)=>{
      if(item.mode!=='stream' && item.status==='error' && !item.restartRequired && sources.current.has(item.id)){
        update(item.id,{status:'queued',error:undefined})
      }
    },
    resume: async (items:DownloadItem[])=>{
      for(const t of items.filter(streamCanResume)){
        const src=sources.current.get(t.id)
        if(!src?.handle||removing.current.has(t.id))continue
        try{
          if(await (src.handle as WritableHandle).requestPermission(writeAccess)!=='granted')throw Error('请允许写入原下载文件后继续')
          if(!alive.current||removing.current.has(t.id)||!sources.current.has(t.id))continue
          reportEvent('DOWNLOAD_RESUME',t)
          update(t.id,{status:'queued',error:undefined})
        }catch(error){update(t.id,{error:message(error)})}
      }
    },
    handOff: (item: DownloadItem) => update(item.id, {status:'handedOff'}),
  }
}

async function transferFile(task: DownloadItem, source: Source, url: string, etag: string, signal: AbortSignal,
  report: (patch: Partial<DownloadItem>) => void) {
  const file = source.files[0]
  const handle = source.handle!
  const start = performance.now(), initial = source.bytes
  const waiting=()=>report({writing:true,speed:0})
  const writer=await downloadWriter(source,waiting)
  await writer.restore(signal)
  report({status:'downloading',bytes:source.bytes,writing:false})
  try{
    while(source.bytes<file.size){
      signal.throwIfAborted()
      const end=Math.min(file.size-1,source.bytes+partSize-1)
      const response = await checked(await fetch(url, { signal, headers:{ Range:`bytes=${source.bytes}-${end}`, 'If-Range':etag } }))
      if (response.status !== 206 || response.headers.get('Content-Range') !== `bytes ${source.bytes}-${end}/${file.size}` || response.headers.get('ETag') !== etag) {
        await response.body?.cancel()
        throw new DownloadChanged('文件版本或 Range 响应已变化，请重新下载')
      }
      const bytes = await response.arrayBuffer()
      if (bytes.byteLength !== end - source.bytes + 1) throw new Error('分段下载长度不一致')
      signal.throwIfAborted()
      await writer.append(bytes)
      report({bytes:source.bytes,received:(task.received??0)+source.bytes-initial,writing:false,speed:(source.bytes-initial)/Math.max(.1,(performance.now()-start)/1000)})
    }
  }finally{
    await writer.finish()
  }
  report({status:'verifying',speed:0,bytes:task.total,writing:false})
  const persisted=await handle.getFile()
  if(persisted.size!==file.size||await hashFile(persisted,signal)!==file.sha256)
    throw new DownloadChanged('本地文件校验失败，请重新下载')
}

export type DownloadManager = ReturnType<typeof useDownload>
