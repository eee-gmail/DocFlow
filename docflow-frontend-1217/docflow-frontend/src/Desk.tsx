import {useState,useEffect,useLayoutEffect,useRef,type CSSProperties} from 'react'
import type {FileRow} from './services/contract'
const icons={folder:'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20',book:'M12 6q-5-3-10-1v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',arrow:'m9 6 6 6-6 6',back:'M20 12H4m7-7-7 7 7 7',next:'M4 12h16m-7-7 7 7-7 7',down:'m6 9 6 6 6-6',download:'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',swap:'M6 20V4L2 8M6 4l4 4M18 4v16l4-4m-4 4-4-4',grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',list:'M4 5h1m4 0h12M4 12h1m4 0h12M4 19h1m4 0h12',audit:'M15 3H4v18h16V8zm0 0v5h5M8 14l3 3 5-6',star:'m12 2 3.2 6.6 7.2 1-5.2 5.1 1.2 7.1-6.4-3.4-6.4 3.4 1.2-7.1-5.2-5.1 7.2-1z',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0M16 16l5 5',split:'M3 4h18v16H3zM12 4v16',palette:'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0M12 3v18m3-17v16m3-13v10',check:'m4 12 5 5L20 6',pause:'M8 5v14M16 5v14',play:'M7 4v16l12-8Z',retry:'M3 11a9 9 0 1 1 2 7M3 4v7h7',error:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v6m0 4v-.5',close:'M5 5l14 14M5 19 19 5',wave:'M2 12h5l3-8 4 16 3-8h5',sort:'M4 6h10m-10 5h7m-7 5h4M18 4v16m-4-4 4 4 4-4',user:'M4 21a8 7 0 0 1 16 0M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0',eye:'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',move:'M2 12h20M8 6l-6 6 6 6m8-12 6 6-6 6',pin:'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0m-5 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0'}
export function Glyph({name}:{name:keyof typeof icons}){
 return <svg className="ico" aria-hidden="true" viewBox="0 0 24 24"><path d={icons[name]}/></svg>
}
export function Mode({dark=false}:{dark?:boolean}){
 const [mode,setMode]=useState(()=>{
   try { return localStorage.getItem('docflow-mode') || 'auto' } catch { return 'auto' }
 })
 useLayoutEffect(()=>{
   const html=document.documentElement
   html.dataset.mode=mode
   html.dataset.theme=mode==='auto'?(dark?'dark':'light'):mode
 },[mode,dark])
 return <label className="mode"><Glyph name="palette"/>
   <select aria-label="界面配色" value={mode} onChange={event=>{
     const next=event.target.value
     setMode(next)
     try{localStorage.setItem('docflow-mode',next)}catch{/* still apply for this session */}
   }}>
     <option value="auto">随场景</option><option value="light">日间模式</option><option value="dark">夜间模式</option>
   </select><Glyph name="down"/>
 </label>
}
export function SearchBox({value,set,project=false}:{value:string;set:(v:string)=>void;project?:boolean}){
 const input=useRef<HTMLInputElement>(null)
 useEffect(()=>{
  function key(e:KeyboardEvent){
    if(e.key!=='/'||e.metaKey||e.ctrlKey||e.altKey||document.querySelector('dialog[open]')||(e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]'))return
    e.preventDefault(); input.current?.focus()
  }
  document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key)
 },[])
 const label=project?'搜索项目、发行人或编号':'搜索文件名、格式或版次'
 return <label className="find"><Glyph name="search"/><input type="search" ref={input} className={project?'project-search':''} placeholder={label} aria-label={label} value={value} onChange={e=>set(e.target.value)}/><kbd>/</kbd></label>
}
export const categories=['财务与会计','法律与合规','发行与保荐','业务与技术']
export function directory(file:FileRow){
 if(file.relativePath?.includes('/'))return file.relativePath.split('/')[0]
 const ix=[/审计|财务|会计|收入|账|回函|税|银行|资金|报表|资产|成本|利润/,/法律|合规|诉讼|协议|律师|章程|合同/,/发行|保荐|招股|签字|承诺|股东|申请|注册|批文|尽调/,/业务|技术|专利|采购|销售|产品|研发|客户/].findIndex(r=>r.test(file.name))
 return categories[ix]||'其他底稿'
}
export function FileMark({name}:{name:string}){
 const ext=name.includes('.')?name.split('.').pop()!.slice(0,3).toUpperCase():'FILE'
 const color=ext==='PDF'?'#e45250':['XLS','CSV'].includes(ext)?'#23966a':['ZIP','RAR','7Z'].includes(ext)?'#cf833d':['JPG','PNG','JPE'].includes(ext)?'#8562cb':'#347add'
 return <span className="ft" style={{'--ft':color} as CSSProperties}><b>{ext}</b></span>
}
export const shortTime=(iso:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(iso))
const colors=[['#2060de','#77baff','#3374ee'],['#7356c7','#b8acff','#8264d7'],['#147d7e','#66cec1','#218f94'],['#cc7434','#ffc279','#e48941']]
export function Volumes({items}:{items:{title:string;desc:string;open:()=>void}[]}){

 return items.length?<div className="volumes">{items.map(({title,desc,open},k)=>{
 const [deep,lite,base]=colors[k%4]
 return <button key={title+k} className="folder" title={title} onClick={open} style={{'--deep':deep,'--lite':lite,'--base':base} as CSSProperties}>
 <div className="cover"><div className="tabback"/><div className="leaf"/><div className="leaf second"/><div className="face"><svg viewBox="0 0 250 100" preserveAspectRatio="none" fill="none" stroke="#fff" strokeWidth=".95" strokeOpacity=".48">
 {Array.from({length:27},(_,i)=>{const z=i*3.7;return k%4===0?<path key={i} d={`M${51+z} 110 L${141+z} ${39-z*.7} l72 30 v96`}/>:k%4===1?<ellipse key={i} cx={181+i*2} cy={54+i*.8} rx={32+i*2.8} ry={59+i*1.6} transform={`rotate(${i*3.5} 184 65)`}/>:k%4===2?<path key={i} d={`M${14+z} 115 C128 ${75-z},146 ${160-z*1.3},273 ${15-z}`}/>:<rect key={i} x={100+i*2} y={18-i*1.7} width="120" height="100" rx="10" transform={`rotate(${i*2.2} 185 70)`}/>})}</svg><b>{String(k+1).padStart(2,'0')}</b></div></div>
 <div className="caption spread"><span className="truncate">{title}</span><small>{desc}</small></div></button>
 })}</div>:null
}
