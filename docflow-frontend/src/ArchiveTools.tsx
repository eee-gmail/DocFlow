import { useEffect, useRef, useState, type DragEvent } from 'react'
import { formatBytes,formatSpeed } from './lib/format'
import { phaseName, type Project, type FileRow } from './services/contract'
import { validUploadSize,type TransferManager } from './hooks/useTransfers'
import { streamCanPause,streamCanResume,type DownloadManager } from './hooks/useDownload'

export function Paper({name,folder=false}:{name?:string;folder?:boolean}) {
  const ext=name?.includes('.') ? name.split('.').pop()!.toUpperCase() : ''
  const tone=ext==='PDF'?'red':/^(XLSX?|CSV)$/.test(ext)?'green':/^(ZIP|RAR|7Z)$/.test(ext)?'gold':/^(JPE?G|PNG)$/.test(ext)?'violet':'blue'
  return folder ? <span aria-hidden="true" className="wallet"><i/><b/></span> :
    <span aria-hidden="true" className={'sheet '+tone}><i/>{tone==='gold'&&<b/>}<em>{ext.slice(0,4)||'FILE'}</em></span>
}

// A drop can contain nested directories. Read all batches, including those after entry 100.
async function collect(entry:FileSystemEntry,out:File[]) {
  if(entry.isFile){
    const file=await new Promise<File>((yes,no)=>(entry as FileSystemFileEntry).file(yes,no))
    if(entry.fullPath.slice(1).includes('/')) Object.defineProperty(file,'webkitRelativePath',{value:entry.fullPath.slice(1)})
    out.push(file)
  }else if(entry.isDirectory){
    const reader=(entry as FileSystemDirectoryEntry).createReader()
    while(true){
      const children=await new Promise<FileSystemEntry[]>((yes,no)=>reader.readEntries(yes,no))
      if(!children.length) break
      for(const child of children) await collect(child,out)
    }
  }
}
import {canPick,chooseSources,filesFromHandles} from './lib/handles'
export function Slot({enqueue}:{enqueue:(files:File[])=>void}){
  const [over,setOver]=useState(0),[note,msg]=useState(''),[reading,setReading]=useState(false)
  const timer=useRef(0),alive=useRef(true)
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;clearTimeout(timer.current)}},[])
  const accept=(files:File[])=>{
    if(!alive.current)return
    clearTimeout(timer.current)
    if(files.length)enqueue(files)
    msg(files.length?'已加入队列 '+files.length+' 项':'未读取到文件，请使用下方选择按钮')
    timer.current=window.setTimeout(()=>msg(''),2200)
  }
  const drop=async(e:DragEvent)=>{
    e.preventDefault();setOver(0)
    if(reading)return
    const files=Array.from(e.dataTransfer.files)
    const entries=Array.from(e.dataTransfer.items).filter(x=>x.kind==='file').map(x=>x.webkitGetAsEntry?.())
    const items=Array.from(e.dataTransfer.items).filter(i=>i.kind==='file') as (DataTransferItem & {getAsFileSystemHandle?:()=>Promise<FileSystemHandle|null>})[]
    if(items.length&&items.every(i=>i.getAsFileSystemHandle)){
      setReading(true)
      try{
        const handles=await Promise.all(items.map(i=>i.getAsFileSystemHandle!()))
        if(handles.every(h=>h!==null)){accept(await filesFromHandles(handles));return}
      }catch{ /* fallback to the captured entries */ }
      finally{setReading(false)}
    }
    if(!entries.some(x=>x?.isDirectory)){accept(files);return}
    setReading(true)
    try{
      const all:File[]=[]
      for(const item of entries){if(!item)throw Error();await collect(item,all)}
      accept(all)
    }catch{if(alive.current)msg('目录读取失败，请重新选择文件夹')}
    finally{if(alive.current)setReading(false)}
  }
  return <section className={'dropzone slot'+(over?' dragging':note.startsWith('已加入')?' posted':'')}
    onDragOver={e=>{e.preventDefault();if(e.dataTransfer.types.includes('Files'))setOver(e.dataTransfer.items.length||1)}}
    onDragLeave={e=>{if(!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))setOver(0)}}
    onDrop={drop}>
    <div className="slot-figure" aria-hidden="true"><div><i/><b/><em>↑</em></div></div>
    <div><h2>{over?'松开以投递':'上传底稿'}</h2>
    <span role="status">{reading?'正在读取目录…':over?'已识别 '+over+' 个拖入项':note||'拖入文件或文件夹'}</span></div>
    <div className="toolbar">{[true,false].map(folder=><label key={String(folder)} className={'button pick'+(folder?'':' primary')}>
      {folder?'选择文件夹':'选择文件'}<input disabled={reading} type="file" multiple onClick={e=>{
        if(!canPick(folder))return
        const input=e.currentTarget
        if(input.dataset.basic){delete input.dataset.basic;return}
        e.preventDefault();setReading(true)
        void chooseSources(folder).then(accept).catch(err=>{
          if(err?.name!=='AbortError'){input.dataset.basic='1';msg('无法访问，请再点一次使用普通选择')}
        }).finally(()=>setReading(false))
      }} ref={input=>{if(folder)input?.setAttribute('webkitdirectory','')}} onChange={e=>{
        if(e.target.files?.length)accept(Array.from(e.target.files));e.target.value=''
      }}/></label>)}</div>
  </section>
}

export function Checklist({project,selection,files,pending,stale}:{project:Project;selection:FileRow[];files:FileRow[];pending:number;stale:boolean}){
  const groups=new Map<string,FileRow[]>()
  const ids=new Set(selection.map(f=>f.id))
  const other=files.filter(f=>f.phase===project.phase&&f.state==='SAVED'&&!ids.has(f.id)).length
  for(const file of selection){
    const path=file.relativePath||file.name
    const key=path.slice(0,Math.max(0,path.lastIndexOf('/')))
    if(!groups.has(key))groups.set(key,[])
    groups.get(key)!.push(file)
  }
  return <section className="receipt">
    <h3>{project.name}</h3><small>{project.code}　{phaseName(project.phase)}阶段</small>
    <div><strong>本次提交 {selection.length} 份</strong><b>{formatBytes(selection.reduce((n,f)=>n+f.size,0))}</b></div>
    <section>{Array.from(groups,([path,items])=><details key={path} open={selection.length<=8}>
      <summary>{path||'项目根目录'}　{items.length} 份</summary>
      {items.map(file=><p key={file.id}>{file.name}　<small>版本 V{file.revisionNo}　{formatBytes(file.size)}</small></p>)}
    </details>)}</section>
    <p>本阶段另有 {other} 份草稿未选中，本项目有 {pending} 项传输尚未保存。</p>
    {stale?<p role="alert" className="inline-error">窗口、阶段或已选文件有变化，请返回重新核对。</p>:<small>复验通过后，所选底稿将锁定，同一底稿的其他草稿会归档。</small>}
  </section>
}

export function Dock({manager,downloader,internal,visit,projects}:{projects:Project[];manager:TransferManager;downloader:DownloadManager;internal:boolean;visit:()=>void}){
  const [expanded,toggle]=useState(false)
  const codes=new Map(projects.map(p=>[p.id,p.code]))
  const rows=internal?downloader.tasks.filter(t=>!['done','handedOff'].includes(t.status)).map(t=>({
    id:t.id,name:t.name,value:t.mode==='stream'&&t.total?t.bytes/t.total:null,speed:t.speed,retry:t.status==='error',
    label:t.writing?'写入磁盘':({preparing:'准备中',queued:'排队',downloading:'下载中',error:t.interrupted?'网络中断':'需处理',paused:'已暂停',ready:'可领取',verifying:'校验中',done:'完成',handedOff:'浏览器下载'})[t.status],
    cancel:t.status==='paused'?()=>void downloader.cancel([t]):null,pause:streamCanPause(t)?()=>downloader.pause([t]):null,resume:streamCanResume(t)?()=>downloader.resume([t]):null
  })):manager.queue.filter(t=>t.status!=='done').map(t=>({
    id:t.id,name:(codes.get(t.projectId)||t.projectId)+'　'+(t.path||t.name),value:t.size?t.uploaded/t.size:null,speed:t.speed,retry:t.status==='error',
    label:({hashing:'校验中',queued:'排队',uploading:'上传中',retrying:'重试中',paused:'暂停',error:'待处理',merging:'合并中',done:'完成'})[t.status],
    cancel:null,pause:['queued','uploading','retrying','hashing'].includes(t.status)?()=>manager.pause(t):null,
    resume:['paused','error'].includes(t.status)&&validUploadSize(t.size)&&manager.hasFile(t)?()=>manager.resume(t):null
  }))
  const speed=rows.reduce((n,row)=>n+row.speed,0)
  const pausable=rows.filter(r=>r.pause)
  const pausedDownloads=downloader.tasks.filter(t=>t.status==='paused'&&streamCanResume(t))
  const pausedUploads=manager.queue.filter(t=>t.status==='paused'&&validUploadSize(t.size)&&manager.hasFile(t))
  const ready=internal?pausedDownloads:pausedUploads
  useEffect(()=>{if(!rows.length)toggle(false)},[rows.length])
  if(!rows.length)return null
  return <aside className="dock" aria-label="传输快捷面板" onKeyDown={e=>{if(e.key==='Escape')toggle(false)}}>
    <button className="dock-head" aria-expanded={expanded} onClick={()=>toggle(!expanded)}><i/>{internal?'下载':'上传'} {rows.length} 项　{speed?formatSpeed(speed):rows[0].label}<b>{expanded?'−':'+'}</b></button>
    {expanded&&<section><div>{rows.slice(0,12).map(row=><article key={row.id}>
      <div><strong title={row.name}>{row.name}</strong><small>{row.label}{row.value===null?'':'　'+Math.floor(row.value*100)+'%'}</small>
        {row.value!==null&&<progress value={row.value} max={1}/>}</div>
      {row.pause&&<button onClick={row.pause}>暂停</button>}
      {row.cancel&&<button onClick={row.cancel}>取消</button>}
      {row.resume&&<button onClick={row.resume}>{row.retry?'重试':'继续'}</button>}
    </article>)}</div>
    {rows.length>12&&<small>另有 {rows.length-12} 项，请到中心查看</small>}
    <footer>{internal&&!!pausedDownloads.length&&<button onClick={()=>void downloader.cancel(pausedDownloads)}>取消已暂停</button>}{!!pausable.length&&<button onClick={()=>internal?downloader.pause(downloader.tasks.filter(streamCanPause)):manager.controlMany(manager.queue.filter(t=>['queued','uploading','retrying','hashing'].includes(t.status)),true)}>暂停 {pausable.length} 项</button>}
      {!!ready.length&&<button onClick={()=>internal?downloader.resume(pausedDownloads):manager.controlMany(pausedUploads,false)}>继续 {ready.length} 项</button>}
      <button className="primary" onClick={visit}>传输中心</button></footer></section>}
  </aside>
}
