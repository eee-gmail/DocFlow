import { chunkSummary } from './lib/workbench'
import { Paper } from './ArchiveTools'
import { QueueRow, QueueTabs, TxIcon, transferSize as formatBytes, useQueueView } from './QueueParts'
import { useState } from 'react'
import { validUploadSize, type Transfer, type TransferManager } from './hooks/useTransfers'
import { timestamp } from './lib/beijingTime'
import { SelectAll } from './SelectAll'

const taskText = {
  queued: '排队', hashing: '校验原文件', uploading: '上传中', retrying: '等待重试',
  paused: '已暂停', merging: '合并校验', done: '已保存', error: '待处理',
}
const stopped = (task: Transfer) => task.status === 'paused' || task.status === 'error'
const pausable = (task: Transfer) => ['queued', 'hashing', 'uploading', 'retrying'].includes(task.status)
const validSize = (task: Transfer) => validUploadSize(task.size)
const cancellable = (task: Transfer) => !['done', 'merging'].includes(task.status)
const setDirectoryInput = (input: HTMLInputElement | null) => { input?.setAttribute('webkitdirectory', '') }

type Item = { kind: 'file'; task: Transfer } | { kind: 'folder'; key: string; name: string; tasks: Transfer[] }

function groupByFolder(tasks: Transfer[]) {
  const items: Item[] = []
  const folders = new Map<string, Extract<Item, { kind: 'folder' }>>()
  for (const task of tasks) {
    if (!task.path?.includes('/')) {
      items.push({ kind: 'file', task })
      continue
    }
    const name = task.path.split('/')[0]
    const key = JSON.stringify([task.projectId, task.folderBatchId || name])
    let folder = folders.get(key)
    if (!folder) {
      folder = { kind: 'folder', key, name, tasks: [] }
      folders.set(key, folder)
      items.push(folder)
    }
    folder.tasks.push(task)
  }
  return items
}

type Actions = { code?:string;manager: TransferManager; report: (message: string) => void }
type Selection = {
  selected: ReadonlySet<string>
  select: (ids: string[], checked: boolean) => void
  busy: boolean
  cancel: (tasks: Transfer[]) => void
}

function ChunkMap({task}:{task:Transfer}){
  const [open,setOpen]=useState(false),[group,choose]=useState(0)
  const {total,received,block,state,range,count}=chunkSummary(task)
  const start=Math.min(group,Math.max(0,Math.ceil(total/block)-1))*block
  const end=Math.min(start+block,total)
  return <details className="chunk-map" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>分片明细　{received.size} / {total} 已确认{task.failed?.length?'　异常片号 '+task.failed.map(n=>n+1).join('、'):''}</summary>
    {open&&<>
      <small>按 1 起算　每格最多 {block} 片　点击查看片号与状态</small>
      <section className="matrix">{Array.from({length:count},(_,g)=>{
        const {from,until,tone}=range(g)
        const label='第 '+(from+1)+(until>from+1?' 至 '+until:'')+' 片，'+tone
        return <button key={g} aria-pressed={start===from} data-tone={tone} title={label} aria-label={label} onClick={()=>choose(g)}/>
      })}</section>
      <section className="matrix-key">{['已确认','发送','待传','部分确认','重试','异常'].map(s=><span key={s}><i data-tone={s}/>{s}</span>)}</section>
      <p>{Array.from({length:end-start},(_,i)=>'第 '+(start+i+1)+' 片 '+state(start+i)).join('　')}</p>
    </>}
  </details>
}

function FileTransfer({ task, code, manager, selected, select, busy, cancel, compact = false }: Actions & Selection & {
  task: Transfer; compact?: boolean
}) {
  const name = compact ? task.path?.split('/').slice(1).join('/') || task.name : task.name
  const needsSource = stopped(task) && validSize(task) && !manager.hasFile(task)
  const hashing = task.status === 'hashing'
  const label = !validSize(task)?(task.size?'超出限制':'空文件'):task.duplicate?'沿用原件':needsSource?'等待原文件':
    task.status==='error'&&task.interrupted?'网络中断':task.status==='paused'&&task.error?.includes('窗口')?'窗口已关闭':taskText[task.status]
  const actions = !cancellable(task)||!validSize(task) ? null : <>
        {stopped(task) && validSize(task) && !needsSource && <button disabled={busy} onClick={() => manager.resume(task)}><TxIcon name={task.status==='error'?'retry':'play'}/>{task.status === 'error' ? '重试' : '继续'}</button>}
        {needsSource&&manager.canAuthorize(task)&&<button disabled={busy} onClick={()=>void manager.authorize(task)}>授权继续</button>}
        {needsSource && <label className="button pick">重选原文件<input disabled={busy} type="file" onChange={event => {
          const file = event.currentTarget.files?.[0]
          if (file) manager.resume(task, file)
          event.currentTarget.value = ''
        }}/></label>}
        {pausable(task) && <button disabled={busy} onClick={() => manager.pause(task)}><TxIcon name="pause"/>暂停</button>}
  </>
  const folder=[task.destination,...(task.path?.split('/').slice(0,-1)??[])].filter(Boolean).join(' / ')
  const meta=[code,compact?'':folder].filter(Boolean).join(' / ')+(task.revisionNo?'　V'+task.revisionNo:'')
  return <QueueRow name={name} meta={meta||(!compact?'底稿上传':'')}
    compact={compact} label={label} status={task.status} error={task.error} bytes={task.uploaded} total={task.size}
    speed={task.speed} hash={hashing?task.hashProgress:undefined} actions={actions}
    checkbox={cancellable(task)&&<input type="checkbox" aria-label={'选择传输 '+name} checked={selected.has(task.id)}
      onChange={event=>select([task.id],event.currentTarget.checked)}/>}>
    {task.path||task.name}　{formatBytes(task.size)}　{task.duplicate?'内容重复，沿用原件':label}
    {stopped(task)&&task.uploadId&&<div>已确认 {formatBytes(task.uploaded)}，继续时将查询服务端分片并仅补传缺片。{task.expiresAt&&'任务有效至 '+timestamp(task.expiresAt)+'（北京时间）'}</div>}
    <div>任务编号　{task.uploadId||task.id}　分片大小　{formatBytes(task.chunkSize)}</div>
    {task.confirmed && (task.status!=='done'||task.confirmed.length>0) && task.size > task.chunkSize && <ChunkMap task={task}/>}
    {cancellable(task) && <button disabled={busy} className="danger" onClick={() => cancel([task])}>取消上传</button>}
  </QueueRow>
}

function FolderTransfer({ folder,batch,code, manager, report, selected, select, busy, cancel }: Actions & Selection & {
  folder: Extract<Item, { kind: 'folder' }>;batch:Transfer[]
}) {
  const [expanded, setExpanded] = useState(false)
  const [limit, setLimit] = useState(100)
  const [replacing, setReplacing] = useState(false)
  const { tasks, name } = folder
  const activeBatch = batch.filter(task => task.status !== 'done')
  const missing = tasks.filter(task => stopped(task) && validSize(task) && !manager.hasFile(task))
  const complete = batch.filter(task => task.status === 'done').length
  const needsSource = missing.length
  const errors = batch.filter(task => task.status === 'error').length
  const total = batch.reduce((sum, task) => sum + task.size, 0)
  const uploaded = batch.reduce((sum, task) => sum + task.uploaded, 0)
  const active = batch.some(task => pausable(task) || task.status === 'merging')
  let status = '已暂停'
  if (complete === batch.length) status = '已完成'
  else if (active) status = '传输中'
  else if (needsSource > 0) status = '等待原文件'
  else if (errors > 0) status = '有文件待处理'
  const ids = tasks.filter(cancellable).map(task => task.id)
  const visibleIds=new Set(ids)
  return <section className="transfer-folder">
    <div className="folder-header">
      {ids.length?<SelectAll label={`全选文件夹 ${name} 当前可操作的任务`} ids={ids} selected={selected} onChange={checked => select(ids, checked)} />:<span aria-hidden="true" className="tx-check-gap"/>}
      <button className="folder-toggle plain" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Paper folder/>
        <span className="folder-name">
          <strong title={name}>{code&&<span className="task-code">{code}　</span>}{name}</strong>
          <small>{complete} / {batch.length} 已保存{batch.length!==tasks.length&&' · 当前显示 '+tasks.length+' 项'}{needsSource ? ` · ${needsSource} 项待重选` : ''}{errors ? ` · ${errors} 项异常` : ''}</small>
        </span>
        <span className="folder-expand">{expanded ? '收起' : '展开'}</span>
      </button>
      <span className="progress-dial" style={{backgroundImage:`conic-gradient(var(--blue) ${100*uploaded/Math.max(1,total)}%, var(--line) 0)`}}>
        <b>{Math.floor(100*uploaded/Math.max(1,total))}%</b>
      </span>
      <span className={complete === batch.length ? 'pill good' : 'pill'}>{status}</span>
    </div>
    <progress aria-label={`${name} 整体上传进度`} value={uploaded} max={Math.max(1, total)} />
    <div className="transfer-foot">
      <span>{formatBytes(uploaded)} / {formatBytes(total)}</span>
      <div className="toolbar">
      {needsSource > 0 && <label className="button pick">重选原文件夹
        <input disabled={busy || replacing} type="file" multiple ref={setDirectoryInput} onChange={event => {
          const files = event.currentTarget.files
          if (files?.length) {
            const restored = manager.resumeFolder(missing, files)
            if (restored > 0) report(`已匹配 ${restored} 个文件，等待校验${restored < needsSource ? `。还有 ${needsSource - restored} 个未匹配` : ''}`)
            else report('未找到匹配的原文件，请选择原文件夹')
          }
          event.currentTarget.value = ''
        }} />
      </label>}
      {activeBatch.length > 0 && activeBatch.every(t=>visibleIds.has(t.id)&&cancellable(t)) && <label className="button pick">{replacing ? '正在更换…' : '更换文件夹'}
        <input disabled={busy || replacing} type="file" multiple ref={setDirectoryInput} onChange={event => {
          const files = Array.from(event.currentTarget.files || [])
          event.currentTarget.value = ''
          if (!files.length || !window.confirm('取消原文件夹中尚未保存的任务，并开始上传新文件夹？已保存的文件会保留。')) return
          setReplacing(true)
          void manager.replaceFolder(batch, files).then(() => report('新文件夹已加入上传队列'))
            .catch(error => report(error instanceof Error ? error.message : String(error))).finally(() => setReplacing(false))
        }} />
      </label>}
      </div>
    </div>
    {expanded && <div className="folder-children">
      {tasks.slice(0, limit).map(task =>
        <FileTransfer key={task.id} {...{ task, manager, report, selected, select, busy: busy || replacing, cancel }} compact />)}
      {limit < tasks.length && <button className="plain" onClick={() => setLimit(limit + 100)}>显示更多文件</button>}
    </div>}
  </section>
}

export function TransferList({ manager, projectId, report,projects=[],owner }: Actions & { owner?:string;projectId?: string;projects?:{id:string;code:string;name?:string}[] }) {
  const [busy, setBusy] = useState(false)
  const tasks = manager.queue.filter(task => !projectId || task.projectId === projectId)
  const {filter,hidden,change,selected,setSelected}=useQueueView(owner,projectId?'project:'+projectId:'uploads',tasks.at(-1)?.id,!!projectId)
  const saved=tasks.filter(task=>task.status==='done').length
  const codes=new Map(projects.map(p=>[p.id,p.name||p.code]))
  const batches=new Map<string,Transfer[]>()
  for(const item of groupByFolder(tasks))if(item.kind==='folder')batches.set(item.key,item.tasks)
  const list = tasks.filter(task => {
    if (filter === 'active') return pausable(task) || task.status === 'merging'
    if (filter === 'attention') return stopped(task)
    if (filter === 'finished') return task.status === 'done'
    return !hidden || task.status !== 'done'
  })
  const selectable=list.filter(cancellable)
  const ids = selectable.map(task => task.id)
  const chosen = selectable.filter(task => selected.has(task.id))
  const toPause = chosen.filter(pausable)
  const toResume = chosen.filter(task => task.status === 'paused' && validSize(task) && manager.hasFile(task))
  const toRetry = chosen.filter(task => task.status === 'error' && validSize(task) && manager.hasFile(task))
  const cancel = (targets: Transfer[]) => {
    if (!window.confirm(`取消 ${targets.length} 个未保存任务？任务已上传的分片将无法继续使用。`)) return
    setBusy(true)
    void manager.cancelMany(targets).then(({ cancelled, errors }) => report(
      errors.length ? `已取消 ${cancelled} 项，${errors.length} 项未取消。${errors[0]}` : `已取消 ${cancelled} 项`,
    )).finally(() => setBusy(false))
  }
  const select = (changed: string[], checked: boolean) => setSelected(current => {
    const updated = new Set(ids.filter(id => current.has(id)))
    for (const id of changed) {
      if (checked) updated.add(id)
      else updated.delete(id)
    }
    return updated
  })
  const running=list.filter(pausable)
  const waiting=list.filter(task=>task.status==='paused'&&validSize(task)&&manager.hasFile(task))
  return <div className={'tx-queue'+(projectId?' tx-embedded':'')}>
    <QueueTabs value={filter} change={change}
      tabs={[['all',hidden?'未完成':'全部',tasks.length-(hidden?saved:0)],['active','正在上传',tasks.filter(t=>pausable(t)||t.status==='merging').length],
        ['attention','需处理',tasks.filter(stopped).length],['finished','已保存',saved]]}>
      {!!ids.length&&<label><SelectAll label="全选当前可操作的上传任务" ids={ids} selected={selected} onChange={checked=>select(ids,checked)}/>
        {chosen.length?'已选 '+chosen.length+' 项':'全选'}</label>}
      {filter==='all'&&!chosen.length&&(saved>0||hidden)&&<button aria-pressed={hidden} onClick={()=>change('all',!hidden)}>{hidden?'显示已保存':'隐藏已保存'}</button>}
      {!chosen.length&&running.length>0&&<button disabled={busy} onClick={()=>manager.controlMany(running,true)}>全部暂停</button>}
      {!chosen.length&&waiting.length>0&&<button disabled={busy} onClick={()=>manager.controlMany(waiting,false)}>继续已暂停</button>}
        {toPause.length > 0 && <button disabled={busy} onClick={() => manager.controlMany(toPause,true)}>暂停 {toPause.length} 项</button>}
        {toResume.length > 0 && <button disabled={busy} onClick={() => manager.controlMany(toResume,false)}>继续 {toResume.length} 项</button>}
        {toRetry.length > 0 && <button disabled={busy} onClick={() => manager.controlMany(toRetry,false)}>重试 {toRetry.length} 项</button>}
        {chosen.length > 0 && <button disabled={busy} className="danger" onClick={() => cancel(chosen)}>取消上传 {chosen.length} 项</button>}
    </QueueTabs>
    {groupByFolder(list).map(item => item.kind === 'folder'
      ? <FolderTransfer key={item.key} folder={item} batch={batches.get(item.key)!} code={codes.get(item.tasks[0].projectId)} {...{ manager, report, selected, select, busy, cancel }} />
      : <FileTransfer key={item.task.id} task={item.task} code={codes.get(item.task.projectId)} {...{ manager, report, selected, select, busy, cancel }} />)}
    {!list.length && <p className="empty" role="status">{!tasks.length?'暂无上传任务，进入项目选择文件后可在这里查看进度。':<>
      {filter==='all'?'所有文件均已保存。':filter==='active'?'暂无正在上传的文件。':filter==='attention'?'暂无需要处理的上传任务。':'暂无已保存的上传记录。'}
      <button className="plain" onClick={()=>change('all',false)}>查看全部 {tasks.length} 项</button></>}</p>}
    {!!list.length&&!projectId&&<p className="tx-note"><TxIcon name="clock"/>点击文件名可查看已确认分片。已保存的底稿可在项目文件中提交。</p>}
  </div>
}
