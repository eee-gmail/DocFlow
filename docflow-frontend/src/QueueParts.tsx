import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FileMark } from './Desk'
import './transferDesk.css'

const paths = {
  wave:'M2 12h5l3-8 4 16 3-8h5', pause:'M8 5v14M16 5v14', play:'M7 4v16l12-8Z',
  check:'m4 12 5 5L20 6', error:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v6m0 4v-.5',
  retry:'M3 11a9 9 0 1 1 2 7M3 4v7h7', arrow:'m9 6 6 6-6 6', clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  download:'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5', upload:'M12 15V3m-5 5 5-5 5 5M3 15v5h18v-5',
}
export function TxIcon({name}:{name:keyof typeof paths}) {
  return <svg className="tx-ico" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>
}

export function transferSize(bytes:number) {
  const index=Math.min(3,Math.floor(Math.log2(Math.max(1,bytes))/10))
  return Number((bytes/1024**index).toFixed(2))+' '+['B','KiB','MiB','GiB'][index]
}

// Collect in the background too. A file can finish before its queue is opened.
export function SpeedChart({amount,internal,visible,running}:{amount:number;internal:boolean;visible:boolean;running:boolean}) {
  const [open,show] = useState(true)
  const counter = useRef({total:amount,delta:0,time:Date.now()})
  const [samples,record] = useState(()=>[{time:Date.now(),value:0}])
  const [probe,inspect] = useState<number>()
  useEffect(()=>{
    counter.current.delta+=Math.max(0,amount-counter.current.total)
    counter.current.total=amount
  },[amount])
  useEffect(()=>{if(!visible)inspect(undefined)},[visible])
  useEffect(()=>{
    const timer=window.setInterval(()=>{
      const time=Date.now()
      const value=counter.current.delta*1000/Math.max(1,time-counter.current.time)
      counter.current.time=time
      counter.current.delta=0
      record(rows=>[...rows.filter(row=>time-row.time<60000),{time,value}])
    },1000)
    return ()=>window.clearInterval(timer)
  },[])
  if(!visible) return null
  const now=samples[samples.length-1].time
  const speed=running?samples[samples.length-1].value:0
  const peak=Math.max(...samples.map(row=>row.value))
  const mean=samples.reduce((total,row)=>total+row.value,0)/samples.length
  const unit=peak>0 && peak<104858 ? 1024 : 1048576
  const step=Math.max(1,Math.ceil(peak/unit/4))
  const points=samples.map(({value,time})=>({x:1000-(now-time)/60,y:194*(1-value/unit/(step*4)),value,time}))
  const target=probe===undefined?null:points.find(p=>Math.abs(p.x-probe)<9)
  const lines:string[]=[]
  const fills:string[]=[]
  let start=points[0].x
  points.forEach((p,i)=>{
    const prev=points[i-1]
    if(!prev || p.time-prev.time>2000) {
      start=p.x
      lines.push('M'+p.x+' '+p.y)
    } else {
      const mid=(prev.x+p.x)/2
      lines[lines.length-1]+=` C${mid} ${prev.y},${mid} ${p.y},${p.x} ${p.y}`
    }
    if(!points[i+1] || points[i+1].time-p.time>2000) fills.push(lines[lines.length-1]+' V194 H'+start+' Z')
  })
  const suffix=unit===1024?'KiB/s':'MiB/s'
  return <div className="tx-console">
    <div className="tx-title"><h1>{internal?'下载':'上传'}队列</h1>
      <button onClick={()=>show(!open)} aria-expanded={open}><TxIcon name="wave"/>{open?'收起':'展开'}曲线</button></div>
    {open&&<div className="tx-chartbox">
      <div className="tx-rate">
        <div title={internal?'每秒新接收的分段大小，浏览器接管的任务除外':'每秒新确认的上传分片大小'}><TxIcon name="wave"/> 实时{internal?'下载':'上传'}速度</div>
        <strong>{(speed/unit).toFixed(1)}</strong><span>{suffix}</span>
        <div className="tx-bits"><span>60 秒峰值</span><span>平均速度</span><b>{(peak/unit).toFixed(1)}</b><b>{(mean/unit).toFixed(1)}</b></div>
      </div>
      <div className="tx-chart" onPointerMove={e=>{const rect=e.currentTarget.getBoundingClientRect();inspect((e.clientX-rect.left)/rect.width*1000)}} onPointerLeave={()=>inspect(undefined)}>
        <svg aria-hidden="true" viewBox="0 0 1000 194" preserveAspectRatio="none">
          <defs><linearGradient id="tx-area" x1="0" x2="0" y1="0" y2="1"><stop stopColor="currentColor" stopOpacity=".4"/><stop offset="1" stopColor="currentColor" stopOpacity=".01"/></linearGradient>
            <pattern id="tx-hatch" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M3 0V6" stroke="currentColor" strokeOpacity=".22"/></pattern></defs>
          <path stroke="var(--line)" strokeDasharray="3 4" d="M0 0H1000M0 48.5H1000M0 97H1000M0 145.5H1000M0 194H1000M0 0V194M250 0V194M500 0V194M750 0V194M1000 0V194"/>
          {['tx-area','tx-hatch'].map(id=><path key={id} d={fills.join(' ')} fill={'url(#'+id+')'}/>)}
          <path stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke" fill="none" d={lines.join(' ')}/>
        </svg>
        <i className="tx-dot" style={{top:points[points.length-1].y/1.94+'%'}}/>
        {[0,1,2,3,4].map(i=><span key={i} className="tx-axis" style={{top:i*25+'%'}}>{(4-i)*step}</span>)}
        {[0,1,2,3].map(i=><span key={i} className="tx-time" style={{left:i*25+'%'}}>{60-i*15}s</span>)}
        {target&&<div className="tx-probe" style={{left:target.x/10+'%'}}><i className="tx-dot" style={{top:target.y/1.94+'%'}}/><span style={target.x>500?{right:9}:{left:9}}>{Math.round((now-target.time)/1000)} 秒前　{(target.value/unit).toFixed(1)} {suffix}</span></div>}
      </div>
    </div>}
  </div>
}

// Keep the view when returning from a project, but never restore a destructive selection.
// A new upload / ZIP request should land in view even if the previous tab was "已完成".
export function useQueueView(owner:string|undefined, scope:string, lastId?:string, hideDefault=false){
  const key=owner && 'docflow.queue-view.'+JSON.stringify([owner,scope])
  const [view,setView]=useState(()=>{
    const initial={filter:'all',hidden:hideDefault}
    if(!key||!lastId)return initial
    try{
      const saved=JSON.parse(sessionStorage.getItem(key)||'null')
      if(saved?.lastId===lastId&&['all','active','attention','finished'].includes(saved.filter))
        return {filter:String(saved.filter),hidden:saved.hidden===true}
    }catch{/* Tab storage is optional. */}
    return initial
  })
  const [selected,setSelected]=useState<ReadonlySet<string>>(()=>new Set())
  useEffect(()=>{
    if(!key)return
    try{sessionStorage.setItem(key,JSON.stringify({...view,lastId}))}catch{/* In-memory only. */}
  },[view,key,lastId])
  const change=(filter:string,hidden=view.hidden)=>{
    setSelected(new Set())
    setView({filter,hidden})
  }
  return {...view,change,selected,setSelected}
}

export function QueueTabs({tabs,value,change,children}:{tabs:[string,string,number][];value:string;change:(key:string)=>void;children:ReactNode}){
  return <div className="tx-head">
    <div className="tx-tabs">{tabs.map(([key,label,count])=><button key={key} aria-pressed={key===value} onClick={()=>{if(key!==value)change(key)}}>{label} <b>{count}</b></button>)}</div>
    <div className="tx-tools">{children}</div>
  </div>
}

export function QueueRow({checkbox,name,meta,status,label,bytes,total,actions,children,speed,compact,hash,error,external}:{
  checkbox:ReactNode;name:string;meta:string;status:string;label:string;bytes:number;total:number;
  actions:ReactNode;children:ReactNode;speed:number;compact?:boolean;hash?:number;error?:string;external?:string
}) {
  const [open,show] = useState(false)
  const percent=hash??(status==='done'||bytes===total&&total>0?100:Math.min(99.9,Math.round(bytes/Math.max(total,1)*1000)/10))
  const icon=status==='paused'?'play':status==='error'?'error':status==='done'?'check':status==='downloading'?'download':status==='uploading'?'upload':'clock'
  return <article className={'tx-job'+(compact?' tx-compact':'')} data-status={status}>
    <div className="tx-name">{checkbox||<span aria-hidden="true" className="tx-check-gap"/>}
      <button className="tx-more" aria-expanded={open} onClick={()=>show(!open)} title={name}>
        <FileMark name={name}/>
        <span className="tx-label"><span>{name}</span>{meta&&<small title={meta}>{meta}</small>}</span>
        <TxIcon name="arrow"/>
      </button>
    </div>
    {external?<div className="tx-meta">{external}</div>:<div>
      <div className="tx-progress" role="progressbar" aria-label={name+' '+(hash!==undefined?'哈希进度':'传输进度')} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><i style={{width:percent+'%'}}/></div>
      <div className="tx-meta"><span>{hash!==undefined?'校验原文件':status==='done'?transferSize(total):transferSize(bytes)+' / '+transferSize(total)}</span><span>{percent===100?'100':percent.toFixed(1)}%</span></div>
    </div>}
    <div className="tx-status" title={error}><TxIcon name={icon}/>{label}</div>
    <div className="tx-actions">{actions??<button onClick={()=>show(!open)} aria-expanded={open}>{open?'收起':'详情'}</button>}</div>
    {open&&<div className="tx-info">
      {error&&<div className="tx-error">{error}</div>}
      {children}
      {speed>0&&<div>本轮平均速度　{transferSize(speed)}/s</div>}
    </div>}
  </article>
}
