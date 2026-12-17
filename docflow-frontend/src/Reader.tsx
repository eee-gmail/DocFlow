import {useRef,useState} from 'react'
import {Preview,type PageControl} from './Preview'
import type {FileRow} from './services/contract'
import {FileMark,Glyph} from './Desk'
import './reviewDesk.css'

export function Reader({file,files,move}:{file:FileRow;files:FileRow[];move:(file:FileRow)=>void}){
  const [indexOpen,setIndex]=useState(false)
  const [zoom,setZoom]=useState(100)
  const [page,setPage]=useState(1),[pages,setPages]=useState(0)
  const view=useRef<PageControl>(null)
  const index=files.findIndex(f=>f.id===file.id&&f.version===file.version&&f.sha256===file.sha256)
  function open(f:FileRow){
    if(f.id===file.id)return
    setPage(1);setPages(0);move(f)
  }
  return <section className="reader rv-reader" onKeyDown={e=>{
    if(e.target instanceof HTMLInputElement||e.target instanceof Element&&e.target.closest('.pdfPages'))return
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault()
      const next=files[index+(e.key==='ArrowDown'?1:-1)]
      if(next)open(next)
    }
  }}>
    <div className="toolbar">
      <button aria-expanded={indexOpen} aria-pressed={indexOpen} onClick={()=>setIndex(!indexOpen)}><Glyph name="folder"/>文件目录</button>
      <button disabled={index<=0} onClick={()=>open(files[index-1])}>上一份</button>
      <span>{index+1} / {files.length}</span>
      <button disabled={index<0||index>=files.length-1} onClick={()=>open(files[index+1])}>下一份</button>
      {file.contentType==='application/pdf'&&<div className="rv-read-pages">
        <button disabled={page<=1} onClick={()=>view.current?.go(page-1)}>上一页</button>
        <form onSubmit={e=>{e.preventDefault();view.current?.go(Number(new FormData(e.currentTarget).get('page')))}} >
          <input name="page" aria-label="跳到页码" key={page} type="number" min={1} max={pages} required defaultValue={page}/> / {pages||'…'}
        </form>
        <button disabled={page>=pages} onClick={()=>view.current?.go(page+1)}>下一页</button>
      </div>}
      <div className="segments">
        <button aria-label="缩小" disabled={zoom<=50} onClick={()=>setZoom(Math.max(50,zoom-25))}>−</button>
        <button title="恢复原始比例" onClick={()=>setZoom(100)}>{zoom}%</button>
        <button aria-label="放大" disabled={zoom>=250} onClick={()=>setZoom(Math.min(250,zoom+25))}>＋</button>
      </div>
    </div>
    <div className="reading-area">
      {indexOpen&&<nav className="df-library" aria-label="可预览的文件">{files.map(f=><button key={f.id} aria-current={f.id===file.id?'true':undefined} onClick={()=>open(f)}>
        <FileMark name={f.name}/><span>{f.relativePath||f.name} · V{f.revisionNo}</span></button>)}</nav>}
      <div className="reading-paper" key={file.id} tabIndex={0}>{index<0?<p>原文件已变化，请关闭后重新选择。</p>:
        <Preview file={file} zoom={zoom} onZoom={setZoom} onPages={setPages} desk={{control:view,onPage:setPage,overlay:()=>null}}/>}</div>
    </div>
  </section>
}
