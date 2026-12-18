import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {FileMark,Glyph,CompanyMark,shortTime} from './Desk'
import {formatBytes} from './lib/format'
import {request} from './services/api'
import type {FileRow,Project} from './services/contract'

export type LibraryRoute={
  page:'projects'|'detail'|'transfers'|'audit'
  projectId?:string
  list:{windowFilter:string;task:boolean;org:string;query:string;shelf:boolean;focus:string;byDate:boolean;stars:boolean;starQuery:string}
  detail:{folder:string;status:string;search:string;grid:boolean;sort:number;collapsed:boolean;group:boolean}
  scroll:{projects:number;detail:number;transfers:number;audit:number}
  last:'detail'|'projects'
}

// The history holds navigation state only. Files and access rights are re-read on entry.
export function useLibraryHistory(owner:string,route:LibraryRoute,restore:(route:LibraryRoute)=>void){
  const ready=useRef(false)
  const current=useRef(route)
  const onRestore=useRef(restore)
  const saved=useRef('')
  const restoring=useRef(false)
  const key='library:'+owner
  const save=useCallback((push=false)=>{
    if(!ready.current)return
    try{
      const state={docflow:key,view:current.current}
      const signature=JSON.stringify(state)
      if(signature!==saved.current){
        history.replaceState(state,'')
        saved.current=signature
      }
      if(push)history.pushState(state,'')
    }catch{/* In-app breadcrumbs work without browser history. */}
  },[key])
  useLayoutEffect(()=>{current.current=route;onRestore.current=restore;save()})
  useEffect(()=>{
    const before=history.scrollRestoration
    history.scrollRestoration='manual'
    function pop(e:PopStateEvent){
      if(!ready.current||e.state?.docflow!==key)return
      saved.current=''
      restoring.current=true
      try{onRestore.current(e.state.view)}finally{restoring.current=false}
    }
    function hide(){current.current.scroll[current.current.page]=window.scrollY;save()}
    window.addEventListener('popstate',pop)
    window.addEventListener('pagehide',hide)
    return ()=>{history.scrollRestoration=before;window.removeEventListener('popstate',pop);window.removeEventListener('pagehide',hide)}
  },[key,save])
  return {
    begin:()=>{ready.current=true;return history.state?.docflow===key?history.state.view as LibraryRoute:undefined},
    push:()=>{if(!restoring.current){current.current.scroll[current.current.page]=window.scrollY;save(true)}},
  }
}

const parseIds=(value:string|null):Set<string>=>{
  try{const ids=JSON.parse(value||'[]')
    if(Array.isArray(ids))return new Set(ids.filter(id=>typeof id==='string'&&id.length>0&&id.length<=64))
  }catch{/* Corrupt bookmarks should not prevent sign-in. */}
  return new Set()
}
export function useFileStars(owner:string,active:boolean,notify:(s:string)=>void){
  const key='docflow.stars.'+owner
  const [ids,setIds]=useState<Set<string>>(()=>{try{return parseIds(localStorage.getItem(key))}catch{return new Set()}})
  const [rows,setRows]=useState<FileRow[]>([])
  const [loading,setLoading]=useState(ids.size>0)
  const [failure,setFailure]=useState(false), [attempt,retry]=useState(0)
  const write=useCallback((next:Set<string>)=>{
    setIds(next)
    try{localStorage.setItem(key,JSON.stringify([...next]))}catch{notify('当前浏览器只能在本次使用期间保留星标')}
  },[key])
  useEffect(()=>{
    const update=(e:StorageEvent)=>{if(e.key===key||e.key===null)setIds(parseIds(e.newValue))}
    window.addEventListener('storage',update)
    return()=>window.removeEventListener('storage',update)
  },[key])
  useEffect(()=>{
    if(!active)return
    if(!ids.size){setRows([]);setLoading(false);setFailure(false);return}
    const control=new AbortController()
    const signal=control.signal
    setLoading(true);setFailure(false)
    async function load(){
      const found=new Map<string,FileRow>()
      const all=Array.from(ids)
      for(let i=0;i<all.length;i+=50){
        const params=new URLSearchParams()
        for(const id of all.slice(i,i+50))params.append('id',id)
        const files=await request<FileRow[]>('/projects/files/lookup?'+params,'GET',undefined,{signal})
        if(signal.aborted)return
        for(const f of files)found.set(f.id,f)
      }
      setRows(all.flatMap(id=>found.get(id)??[]).reverse())
      // A failed refresh must never erase stars. Only prune after every batch succeeds.
      if(found.size!==ids.size)write(new Set(all.filter(id=>found.has(id))))
    }
    void load().catch(()=>{if(!signal.aborted){setFailure(true);setRows([])}}).finally(()=>{if(!signal.aborted)setLoading(false)})
    return()=>control.abort()
  },[active,ids,attempt,write])
  function toggle(id:string){
    const next=new Set(ids)
    if(!next.delete(id))next.add(id)
    else setRows(list=>list.filter(f=>f.id!==id))
    write(next)
  }
  function forget(deleted:string[]){
    if(!deleted.some(id=>ids.has(id)))return
    const next=new Set(ids)
    for(const id of deleted)next.delete(id)
    write(next)
  }
  return {ids,rows,loading,failure,toggle,forget,reload:()=>retry(n=>n+1)}
}
type Stars=ReturnType<typeof useFileStars>
export function matchStars(rows:FileRow[],projects:Project[],query:string){
  const map=new Map(projects.map(p=>[p.id,p]))
  const needle=query.trim().toLowerCase()
  return rows.filter(f=>{
    const project=map.get(f.projectId)
    return project&&[f.name,f.relativePath,'V'+f.revisionNo,project.code,project.issuer,project.name].some(s=>s?.toLowerCase().includes(needle))
  })
}
export function StarredList({stars,items,query,projects,open,status,reset}:{
  stars:Stars;items:FileRow[];query:string;projects:Project[];open:(project:Project,file?:FileRow)=>void;status:(f:FileRow)=>string;reset:()=>void
}){
  const map=new Map(projects.map(p=>[p.id,p]))
  if(stars.failure)return <div role="alert" className="blank">星标文件暂时无法读取。<button className="plain" onClick={stars.reload}>重试</button></div>
  if(stars.loading&&!items.length)return <p className="blank" role="status">正在核对星标文件…</p>
  return <>
    <div className="tools"><h2>{query?'搜索结果':'星标文件'}</h2><small>{items.length} 份 · {new Set(items.map(f=>f.projectId)).size} 个项目</small>
      <span className="end"/><button className="icon" title="刷新星标" onClick={stars.reload}><Glyph name="retry"/></button>
    </div>
    {items.length?<div className="star-library">
      <div className="star-entry star-header"><span>文件名</span><span>所属项目</span><span>大小</span><span>状态</span><span>更新时间</span></div>
      {items.map(f=>{
        const project=map.get(f.projectId)!
        return <div key={f.id} className="star-entry">
          <button title={'速览 '+(f.relativePath||f.name)} onClick={()=>open(project,f)}><FileMark name={f.name}/><span className="truncate">{f.name}</span><small>V{f.revisionNo}</small></button>
          <button title={'进入 '+project.name} onClick={()=>open(project)}><CompanyMark id={project.id}/><span className="truncate">{project.name}</span></button>
          <small>{formatBytes(f.size)}</small><span>{status(f)}</span><small>{shortTime(f.updatedAt)}</small>
          <button className="icon starred" title="取消星标" aria-label={'取消星标 '+f.name} onClick={()=>stars.toggle(f.id)}><Glyph name="star"/></button>
        </div>
      })}
    </div>:<div className="review-empty"><span><Glyph name="star"/></span><h3>{query?'没有匹配的星标':'还没有星标文件'}</h3>
      <p>{query?'换个文件名、版次或项目名称试试。':'点击文件右侧的星标，就能从这里找到不同项目的底稿。'}</p><button className="plain" onClick={reset}>{query?'清空搜索':'浏览项目'}</button></div>}
  </>
}

