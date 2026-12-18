import { SpeedChart } from './QueueParts'
import {account,organization} from './demoLabels'
import { useLayoutEffect, useRef, useState } from 'react'
import { directory, FileMark, Glyph } from './Desk'
import { formatBytes } from './lib/format'
import { phaseName,timestamp,type FileRow,type LogPage,type Project } from './services/contract'
import { Preview } from './Preview'
import { useReadingPlace } from './Reader'

type Job = {status:string;received?:number;sent?:number;writing?:boolean}

export function TransferConsole({jobs,internal,visible=true}:{jobs:Job[];internal:boolean;visible?:boolean}) {
  // Never count previously saved chunks or deduplication as network traffic.
  const amount=jobs.reduce((sum,job)=>sum+(job.received??job.sent??0),0)
  const running=jobs.some(job=>!job.writing&&['uploading','downloading'].includes(job.status))
  return <SpeedChart amount={amount} internal={internal} visible={visible} running={running}/>
}

export function FileInspector({files,id,internal,move,close,download,read,picking,reading,actions,project,state,userId}:{
  project:Project;state:string;userId?:string
  files:FileRow[];id:string;internal:boolean;move:(id:string)=>void;close:()=>void;download:(file:FileRow)=>void;read:(file:FileRow)=>void;picking:boolean;reading:boolean;actions?:React.ReactNode
}) {
  const [copy,setCopy]=useState('')
  const index=files.findIndex(file=>file.id===id)
  const file=files[index]
  const {control,initial,capture}=useReadingPlace(userId,file)
  const drawer=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    drawer.current?.closest('dialog')?.scrollTo(0,0)
    setCopy('')
  },[id])
  if (!file) return null
  const canDownload=internal && project.canDownload
  const preview=['application/pdf','image/png','image/jpeg'].includes(file.contentType)
  return <aside ref={drawer} className="inspector" tabIndex={0} aria-label="文件检查器" onScrollCapture={capture} onKeyDown={e=>{
      if(e.target instanceof Element&&e.target.closest('input,textarea,select,.pdfPages'))return
      if(['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.key)){
        e.preventDefault()
        const next=files[index+(['ArrowDown','ArrowRight'].includes(e.key)?1:-1)]
        if(next)move(next.id)
      }
    }}>
    <header><Glyph name="eye"/>文件速览
      <button className="icon end" aria-label="上一份" disabled={!index} onClick={()=>move(files[index-1].id)}><Glyph name="back"/></button>
      <span>{index+1} / {files.length}</span>
      <button className="icon" aria-label="下一份" disabled={index===files.length-1} onClick={()=>move(files[index+1].id)}><Glyph name="next"/></button>
      <button className="icon" aria-label="关闭速览" onClick={close}><Glyph name="close"/></button>
    </header>
    <div className="drawer-preview">
      {preview ? !reading&&<Preview key={file.id+'@'+file.version} file={file}
        desk={file.contentType==='application/pdf'?{control,initial,onPage:()=>{},overlay:()=>null}:undefined}/> :
        <div className="index-sheet"><small>{project.issuer}</small><FileMark name={file.name}/><h2>{file.name}</h2>
          <p>{directory(file)} · {phaseName(file.phase)}阶段　V{file.revisionNo}</p></div>}
    </div>
    <section className="drawer-info">
      <div className="spread"><h2>{file.name}</h2>{preview&&<button className="plain" onClick={()=>read(file)}>进入阅读模式</button>}</div>
      <p className={'status '+(file.reviewStatus==='APPROVED'?'ok':file.returnOfFileId&&(internal||file.state==='SAVED')?'attention':'marked')}>{state}{file.autoSubmitSelected&&file.state==='SAVED'?' · 到期提交此版':''}</p>
      <dl>
        <dt>所属项目</dt><dd>{project.name} / {directory(file)}</dd>
        <dt>文件版本</dt><dd>V{file.revisionNo}　{phaseName(file.phase)}阶段</dd>
        <dt>文件大小</dt><dd>{formatBytes(file.size)}</dd>
        <dt>最后更新</dt><dd>{timestamp(file.updatedAt)}</dd>
        {file.submittedAt&&<><dt>{file.submissionMethod==='AUTO'?'自动提交':'手动提交'}</dt><dd>{timestamp(file.submittedAt)}</dd></>}
        {file.returnedAt&&<><dt>上次打回</dt><dd>{timestamp(file.returnedAt)}<br/>{file.returnReason}</dd></>}
        {internal&&typeof file.bytesChanged==='boolean'&&<><dt>字节对比</dt><dd>{file.bytesChanged?'字节已变':'字节未变'}，内容需人工核对</dd></>}
      </dl>
      <div className="drawer-actions">{actions}
        {canDownload&&<button disabled={picking} onClick={()=>download(file)}><Glyph name="download"/>加入下载</button>}
      </div>
      <details key={file.id}><summary>文件路径与 SHA-256</summary>
        <p>{file.relativePath||file.name}</p><code>{file.sha256}</code>
        <button onClick={async()=>{
          try { await navigator.clipboard.writeText(file.sha256); setCopy(file.id) }
          catch { setCopy('failed:'+file.id) }
        }}>{copy===file.id?'已复制':copy==='failed:'+file.id?'请手动复制摘要':'复制摘要'}</button>
      </details>
    </section>
  </aside>
}

export function AuditTrail({data,projects,names}:{data:LogPage;projects:Project[];names:Record<string,string>}) {
  return <div className="audit-trail">{data.items.map(row=><details key={row.id}>
    <summary><time>{timestamp(row.time)}</time><b>{names[row.action]||row.action}</b>
      <span>{account(row.actor)}　{projects.find(p=>p.id===row.projectId)?.name||row.projectId}</span>
      <em data-result={row.result}>{row.result==='SUCCESS'?'成功':'失败'}</em></summary>
    <div>{row.reason&&<p>{row.action==='RETURN'?'打回原因':row.action==='GRANT'?'授权原因':'说明'}　{row.reason}</p>}
      {row.effectiveClosesAt&&<p>有效截止　{timestamp(row.effectiveClosesAt)}</p>}
      <p>用户 ID　{row.userId||"系统"} · 角色 / 机构　{row.role}　{row.organizationId && organization(row.organizationId)}</p>
      {row.source&&<p>客户端上报 · {row.name} · {row.bytes} 字节 · {row.taskId}</p>}{row.uploadId&&<p>上传任务 {row.uploadId}</p>}{row.draftFileId&&<p>原版本 v{row.originalVersion} · 草稿 ID　{row.draftFileId}</p>}
      {row.fileId&&<p>文件 ID　{row.fileId}</p>}<p>来源 IP　{row.ip||'—'}</p><p>请求编号　{row.requestId}</p>
    </div>
  </details>)}</div>
}
