import {useRef,useState} from 'react'
import {timestamp,parseBeijingTime} from './lib/beijingTime'

const nums=(n:number)=>Array.from({length:n},(_,i)=>i)
const pad=(n:number)=>String(n).padStart(2,'0')
export function BeijingTimeInput({label,name,required,change,value}:{label:string;name:string;required?:boolean;change?:(v:string)=>void;value?:string}){
  const box=useRef<HTMLDialogElement>(null)
  const [own,set]=useState('')
  const v=value??own
  const [[y,m,d,h,min],pick]=useState<number[]>([2026,1,1,0,0])
  const days=(a:number,b:number)=>new Date(a,b,0).getDate()
  const offset=(new Date(y,m-1,1).getDay()+6)%7
  const move=(a:number,b:number)=>pick([a,b,Math.min(d,days(a,b)),h,min])
  const apply=(s:string)=>{set(s);change?.(s);box.current?.close()}
  const now=()=>timestamp(new Date().toISOString())
  const load=(s:string)=>pick(s.match(/[0-9]+/g)!.map(Number))
  const chosen=y+'年'+pad(m)+'月'+pad(d)+'日 '+pad(h)+'时'+pad(min)+'分'
  const future=['registrationAt','acceptedAt'].includes(name)&&Date.parse(parseBeijingTime(chosen,label))>Date.now()
  return <div className="dateField"><span>{label}</span><input type="hidden" name={name} value={v}/>
    <button type="button" aria-label={label} onClick={()=>{load(v||now());box.current?.showModal()}}>{v||'选择日期和时间'}　▾</button>
    <dialog className="calendarBox" ref={box} aria-label={label} onKeyDown={e=>e.stopPropagation()}>
      <strong>{label}</strong>
      <div className="calControls"><button type="button" disabled={y===1900&&m===1} onClick={()=>move(m===1?y-1:y,m===1?12:m-1)}>‹</button>
      <select aria-label="年" value={y} onChange={e=>move(+e.target.value,m)}>{nums(201).map(i=><option key={i} value={1900+i}>{1900+i}年</option>)}</select>
      <select aria-label="月" value={m} onChange={e=>move(y,+e.target.value)}>{nums(12).map(i=><option key={i} value={1+i}>{1+i}月</option>)}</select>
      <button type="button" disabled={y===2100&&m===12} onClick={()=>move(m===12?y+1:y,m===12?1:m+1)}>›</button></div>
      <div className="dayGrid">{Array.from('一二三四五六日',day=><small key={day}>{day}</small>)}
      {nums(offset).map(i=><i key={'s'+i}/>)}{nums(days(y,m)).map(i=><button type="button" key={i} aria-pressed={d===i+1} onClick={()=>pick([y,m,i+1,h,min])}>{i+1}</button>)}</div>
      <div className="calControls"><button type="button" onClick={()=>load(now())}>此刻</button>
      <select aria-label="时" value={h} onChange={e=>pick([y,m,d,+e.target.value,min])}>{nums(24).map(i=><option key={i} value={i}>{pad(i)} 时</option>)}</select>
      <select aria-label="分" value={min} onChange={e=>pick([y,m,d,h,+e.target.value])}>{nums(60).map(i=><option key={i} value={i}>{pad(i)} 分</option>)}</select></div>
      {future&&<p role="alert">业务发生时间不能晚于现在</p>}
      <div className="calControls">{!required&&<button type="button" onClick={()=>apply('')}>清空</button>}<button type="button" onClick={()=>box.current?.close()}>取消</button>
      <button className="primary" type="button" disabled={future} onClick={()=>apply(chosen)}>确定</button></div>
    </dialog></div>
}
