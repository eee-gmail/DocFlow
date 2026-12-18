import {useState,useEffect,useId,useLayoutEffect,useRef,type CSSProperties,type KeyboardEvent as ReactKey} from 'react'
import {markIndex} from './demoLabels'
import type {FileRow} from './services/contract'
const icons={folder:'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20',book:'M12 6q-5-3-10-1v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',arrow:'m9 6 6 6-6 6',back:'M20 12H4m7-7-7 7 7 7',next:'M4 12h16m-7-7 7 7-7 7',down:'m6 9 6 6 6-6',download:'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',swap:'M6 20V4L2 8M6 4l4 4M18 4v16l4-4m-4 4-4-4',grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',list:'M4 5h1m4 0h12M4 12h1m4 0h12M4 19h1m4 0h12',audit:'M15 3H4v18h16V8zm0 0v5h5M8 14l3 3 5-6',star:'m12 2 3.2 6.6 7.2 1-5.2 5.1 1.2 7.1-6.4-3.4-6.4 3.4 1.2-7.1-5.2-5.1 7.2-1z',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0M16 16l5 5',split:'M3 4h18v16H3zM12 4v16',palette:'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0M12 3v18m3-17v16m3-13v10',check:'m4 12 5 5L20 6',pause:'M8 5v14M16 5v14',play:'M7 4v16l12-8Z',retry:'M3 11a9 9 0 1 1 2 7M3 4v7h7',error:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v6m0 4v-.5',close:'M5 5l14 14M5 19 19 5',wave:'M2 12h5l3-8 4 16 3-8h5',sort:'M4 6h10m-10 5h7m-7 5h4M18 4v16m-4-4 4 4 4-4',user:'M4 21a8 7 0 0 1 16 0M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0',eye:'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',move:'M2 12h20M8 6l-6 6 6 6m8-12 6 6-6 6',pin:'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0m-5 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0'}
export function Glyph({name}:{name:keyof typeof icons}){
 return <svg className="ico" aria-hidden="true" viewBox="0 0 24 24"><path d={icons[name]}/></svg>
}
const schemes = {light:'日间模式', dark:'夜间模式'}
type Scheme = keyof typeof schemes
function SchemeIcon({value}:{value:Scheme}){
 return <svg viewBox="0 0 24 24" aria-hidden="true" className="ico">{value==='light'
   ? <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></>
   : <path d="M20.9 14.1A9.2 9.2 0 0 1 9.9 3.1a9 9 0 1 0 11 11Z"/>}</svg>
}
export function Mode(){
 const [mode,setMode]=useState<Scheme>(()=>{
   try { return localStorage.getItem('docflow-mode')==='dark'?'dark':'light' } catch { return 'light' }
 })
 const [focus,setFocus]=useState<Scheme>()
 const trigger=useRef<HTMLButtonElement>(null)
 const root=useRef<HTMLDivElement>(null)
 const menuId=useId()
 const open=focus!==undefined
 useLayoutEffect(()=>{
   const html=document.documentElement
   html.dataset.mode=mode
   html.dataset.theme=mode
 },[mode])
 useLayoutEffect(()=>{
   if(focus)root.current?.querySelector<HTMLButtonElement>('button[data-scheme="'+focus+'"]')?.focus({preventScroll:true})
 },[focus])
 useEffect(()=>{
   if(!open)return
   const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setFocus(undefined)}
   document.addEventListener('pointerdown',outside)
   return ()=>document.removeEventListener('pointerdown',outside)
 },[open])
 function close(){
   setFocus(undefined)
   trigger.current?.focus({preventScroll:true})
 }
 function choose(next:Scheme){
   setMode(next)
   try{localStorage.setItem('docflow-mode',next)}catch{/* still apply for this session */}
   close()
 }
 return <div className="mode" ref={root} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setFocus(undefined)}}
   onKeyDown={e=>{
     if(e.ctrlKey||e.metaKey||e.altKey)return
     if(open&&e.key==='Escape')close()
     else if(open&&e.key==='Tab'){close();return}
     else if(e.key==='Home'&&open)setFocus('light')
     else if(e.key==='End'&&open)setFocus('dark')
     else if(e.key==='ArrowDown'||e.key==='ArrowUp')setFocus(focus?focus==='light'?'dark':'light':e.key==='ArrowDown'?'light':'dark')
     else return
     e.preventDefault()
     e.stopPropagation()
   }}>
   <button type="button" ref={trigger} className="mode-trigger" aria-haspopup="menu" aria-label="界面配色"
     aria-expanded={open} aria-controls={open?menuId:undefined} aria-description={'当前为'+schemes[mode]}
     onClick={()=>setFocus(open?undefined:mode)}><SchemeIcon value={mode}/><span>{schemes[mode]}</span><Glyph name="down"/></button>
   {open&&<div id={menuId} className="mode-options" role="menu" aria-label="界面配色">
     {(['light','dark'] as const).map(value=>
       <button key={value} type="button" role="menuitemradio" aria-checked={value===mode} tabIndex={-1}
         data-scheme={value} onClick={()=>choose(value)}>
         <SchemeIcon value={value}/><span>{schemes[value]}</span>{value===mode&&<Glyph name="check"/>}
       </button>)}
   </div>}
 </div>
}
export function SearchBox({value,set,project=false,hint}:{value:string;set:(v:string)=>void;project?:boolean;hint?:string}){
 const input=useRef<HTMLInputElement>(null)
 useEffect(()=>{
  function key(e:KeyboardEvent){
    if(e.key!=='/'||e.defaultPrevented||e.repeat||e.isComposing||e.metaKey||e.ctrlKey||e.altKey||
       document.querySelector('dialog[open],[role=menu]')||
       (e.target instanceof Element&&e.target.closest('input,textarea,select,[contenteditable]')))return
    e.preventDefault()
    input.current?.focus()
    input.current?.select()
  }
  document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key)
 },[])
 const label=hint||(project?'搜索项目、发行人或编号':'搜索文件名、格式或版次')
 return <label className="find"><Glyph name="search"/><input type="search" ref={input} className={project?'project-search':''} placeholder={label} aria-label={label} aria-keyshortcuts="/" value={value} onChange={e=>set(e.target.value)}/><kbd aria-hidden="true">/</kbd></label>
}
// Small two-ink seals sized for a 24px project rail.
const emblems=[
 ['#1542a7','#2ca8f1','M12 1 22 7v10l-6 3.5V10L6 4.5Z','M2 7l4-2.5 4 2.4V16l4 2.3v3L12 23 2 17Z'],
 ['#4734a4','#9b73e0','M1 15 12 9l11 6-11 7Z','M1 9l11-6 11 6-11 6Z'],
 ['#00866e','#44c4aa','M9 2h6v7h7v6H9Z','M2 9h5v8h8v5H9v-7H2Z'],
 ['#213464','#f28830','M1 20 10 3h4L6 20Zm8 0 7-13 7 13h-5l-2-4-2 4Z','M16 2h6l-3 5Z'],
 ['#205fab','#0bb7bc','M1 4h22l-4 5H5Zm4 11h14l4 5H1Z','M8 11h8v2H8Z'],
 ['#213465','#e8504a','M1 4h7l6 8-6 8H1l6-8Z','M10 4h7l6 8-6 8h-7l6-8Z'],
 ['#1e4bad','#44acdb','M12 2a7 7 0 1 0-7 12V9a2 2 0 1 1 2 2v5A7 7 0 0 0 12 2Z','M12 22a7 7 0 1 0 7-12v5a2 2 0 1 1-2-2V8a7 7 0 0 0-5 14Z'],
 ['#153865','#e7ad26','M2 3h6v18H2zm7 12 4-4 10 10h-8Z','M9 8l6-5h8L9 15Z'],
 ['#11644c','#80bc2c','M1 18 9 3h6L7 18Zm9 3 8-15h5l-8 15Z','M12 1h5L7 21H2Z'],
 ['#1653c5','#5aa5ea','M3 3h18v18H3Zm4 4v10h10V7Z','M9 9h6v6H9ZM1 7h4v3H1Zm18 7h4v3h-4Z'],
 ['#04745a','#88b232','M11 21C2 20 1 14 1 9c9 0 10 5 10 12ZM13 21c0-7 2-11 10-12 0 8-3 11-10 12Z','M12 1q7 6 0 12-7-6 0-12Z'],
 ['#4645a6','#df5b79','M2 20V4l10 7 10-7v16h-5v-7l-5 4-5-4v7Z','M9 3h6v3l-3 2-3-2Z'],
 ['#163c6a','#f88725','M2 18h14v4H2ZM4 16V8l9-6 3 4-7 5v5Z','M13 10l5-4 5 6-4 4-3-3Z'],
 ['#1575ba','#40c597','M12 1 17 8Q6 11 11 22C1 20 2 13 6 8Z','M19 10q8 10-6 12-3-9 6-12Z'],
 ['#174c90','#4493d9','M1 12h22l-5 7H6Z','M4 10 11 2v8Zm9 0V2l7 8ZM2 21h20v2H2Z'],
 ['#185987','#10a29a','M2 6 10 2V14L2 19Z','M13 2 22 6V22L13 17Z'],
 ['#163b76','#ed842e','M2 6L11 2V9L2 13ZM2 16L11 12V22L2 18Z','M13 2L22 6V13L13 9ZM13 12L22 16V18L13 22Z'],
 ['#2050aa','#11a9bd','M12 1 23 20H1Zm0 7L7 17h10Z','M1 7 20 14v3L1 10Z'],
 ['#0e5380','#40bfc1','M3 6 12 1l9 5v8l-3 2V8l-6-3-6 3v8l-3-2Z','M1 16l11 4 11-4v3l-11 4-11-4ZM8 10l4-2 4 2v5l-4 2-4-2Z'],
]
export function CompanyMark({id}:{id:string}){
 const [ink,light,a,b]=emblems[markIndex(id)%emblems.length]
 return <span className="company-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fillRule="evenodd">
   <path fill={ink} d={a}/><path fill={light} d={b}/>
 </svg></span>
}
export function folderPath(file:FileRow){
 const path=file.relativePath||''
 return path.includes('/')?path.slice(0,path.lastIndexOf('/')):''
}
export function directory(file:FileRow){
 return folderPath(file)||'项目根目录'
}
export function FileMark({name}:{name:string}){
 const ext=name.includes('.')?name.split('.').pop()!.slice(0,3).toUpperCase():'FILE'
 const color=ext==='PDF'?'#e45250':['XLS','CSV'].includes(ext)?'#23966a':['ZIP','RAR','7Z'].includes(ext)?'#cf833d':['JPG','PNG','JPE'].includes(ext)?'#8562cb':'#347add'
 return <span className="ft" style={{'--ft':color} as CSSProperties}><b>{ext}</b></span>
}
const beijingShort=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
export const shortTime=(iso:string)=>{
 const date=new Date(iso)
 return Number.isNaN(date.getTime())?'—':beijingShort.format(date)
}
const colors=[['#2060de','#77baff','#3374ee'],['#7356c7','#b8acff','#8264d7'],['#147d7e','#66cec1','#218f94'],['#cc7434','#ffc279','#e48941']]
const covers=colors.map((_,k)=><svg aria-hidden="true" viewBox="0 0 250 100" preserveAspectRatio="none" fill="none" stroke="#fff" strokeWidth=".95" strokeOpacity=".48">
 {Array.from({length:27},(_,i)=>{const z=i*3.7;return k%4===0?<path key={i} d={`M${51+z} 110 L${141+z} ${39-z*.7} l72 30 v96`}/>:k%4===1?<ellipse key={i} cx={181+i*2} cy={54+i*.8} rx={32+i*2.8} ry={59+i*1.6} transform={`rotate(${i*3.5} 184 65)`}/>:k%4===2?<path key={i} d={`M${14+z} 115 C128 ${75-z},146 ${160-z*1.3},273 ${15-z}`}/>:<rect key={i} x={100+i*2} y={18-i*1.7} width="120" height="100" rx="10" transform={`rotate(${i*2.2} 185 70)`}/>})}</svg>)
const slots=4
type ShelfItem={id?:string;title:string;desc:string;open:()=>void}
// Store the first visible index, not a pixel offset. Only a fingerprint of the
// ordered result is needed, so file and folder names never enter session storage.
function shelfKey(scope:string,ids:string){
 let hash=0
 for(let i=0;i<ids.length;i++)hash=(Math.imul(31,hash)+ids.charCodeAt(i))|0
 return 'docflow.shelf.'+scope+'.'+hash.toString(36)
}
export function Volumes({items,restoreKey}:{items:ShelfItem[];restoreKey?:string}){
 const track=useRef<HTMLDivElement>(null)
 const trackId=useId()
 const [start,setStart]=useState(0)
 const ids=JSON.stringify(items.map(item=>item.id??item.title))
 const last=Math.max(0,items.length-slots)
 const key=restoreKey&&last>0?shelfKey(restoreKey,ids):''
 useLayoutEffect(()=>{
   const row=track.current
   let first=0
   if(key)try{
     const saved=Number(sessionStorage.getItem(key))
     if(Number.isInteger(saved)&&saved>0&&saved<=last) first=saved
   }catch{/* Scroll restoration is optional. */}
   setStart(first)
   if(row)row.scrollTo({left:last?first*(row.scrollWidth-row.clientWidth)/last:0,behavior:'instant'})
 },[ids,key,last])
 if(!items.length)return null
 function scrolled(){
   const row=track.current
   if(!last||!row||row.scrollWidth<=row.clientWidth)return
   const first=Math.max(0,Math.min(last,Math.round(last*row.scrollLeft/(row.scrollWidth-row.clientWidth))))
   if(first===start)return
   setStart(first)
   if(key)try{
     if(first)sessionStorage.setItem(key,String(first))
     else sessionStorage.removeItem(key)
   }catch{/* Still allow navigation if site storage is disabled. */}
 }
 function slide(first:number){
   const row=track.current
   if(!last||!row)return
   const left=Math.max(0,Math.min(first,last))*(row.scrollWidth-row.clientWidth)/last
   row.scrollTo({left,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
 }
 function move(e:ReactKey<HTMLButtonElement>,k:number){
   const to=({ArrowRight:k+1,ArrowLeft:k-1,Home:0,End:items.length-1,PageDown:k+slots,PageUp:k-slots} as Record<string,number>)[e.key]
   if(to===undefined||e.altKey||e.metaKey||e.ctrlKey)return
   e.preventDefault()
   const dest=Math.max(0,Math.min(to,items.length-1))
   const row=track.current!
   ;(row.children[dest] as HTMLButtonElement).focus({preventScroll:true})
   if(dest<start||dest>=start+slots)slide(dest-(k-start))
 }
 return <div className="volume-strip">
 <div ref={track} id={trackId} className="volumes" onScroll={scrolled}>
 {items.map(({id,title,desc,open},k)=>{
 const [deep,lite,base]=colors[k%4]
 return <button key={id??title} className="folder" title={title} onClick={open} onKeyDown={e=>move(e,k)} style={{'--deep':deep,'--lite':lite,'--base':base} as CSSProperties}>
 <div className="cover"><div className="tabback"/><div className="leaf"/><div className="leaf second"/><div className="face">{covers[k%4]}<b>{String(k+1).padStart(2,'0')}</b></div></div>
 <div className="caption spread"><span className="truncate">{id?title.replace(/ [AB]\d+$/,''):title}</span><small>{desc}</small></div></button>
 })}</div>
 {last>0&&<div className="volume-pager" role="group" aria-label="文件夹翻页">
   <button aria-label="上一组文件夹" aria-controls={trackId} disabled={!start} onClick={()=>slide(start-slots)}><Glyph name="arrow"/></button>
   <span aria-live="polite" aria-atomic="true">{start+1}–{start+slots} / {items.length}</span>
   <button aria-label="下一组文件夹" aria-controls={trackId} disabled={start===last} onClick={()=>slide(start+slots)}><Glyph name="arrow"/></button>
 </div>}
 </div>
}
