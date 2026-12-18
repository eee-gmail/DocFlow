import {useRef,useState} from 'react'
import {timestamp,parseBeijingTime} from './lib/beijingTime'
import {Glyph} from './Desk'

const nums=(n:number)=>Array.from({length:n},(_,i)=>i)
const pad=(n:number)=>String(n).padStart(2,'0')
export function BeijingTimeInput({label,name,required,change,value}:{label:string;name:string;required?:boolean;change?:(v:string)=>void;value?:string}){
  const box=useRef<HTMLDialogElement>(null)
  const [own,set]=useState('')
  const v=value??own
  const [[y,m,d,h,min],pick]=useState<number[]>([2026,1,1,0,0])
  const days=(a:number,b:number)=>new Date(Date.UTC(a,b,0)).getUTCDate()
  const offset=(new Date(Date.UTC(y,m-1,1)).getUTCDay()+6)%7
  const move=(a:number,b:number)=>pick([a,b,Math.min(d,days(a,b)),h,min])
  const apply=(s:string)=>{set(s);change?.(s);box.current?.close()}
  const now=()=>timestamp(new Date().toISOString())
  const load=(s:string)=>pick(s.match(/[0-9]+/g)!.map(Number))
  function focusDay(){
    requestAnimationFrame(()=>box.current?.querySelector<HTMLButtonElement>('.dayGrid [aria-pressed=true]')?.focus())
  }
  function moveDay(e:React.KeyboardEvent<HTMLButtonElement>){
    const offset=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7} as Record<string,number>)[e.key]
    if(!offset)return
    e.preventDefault()
    const date=new Date(Date.UTC(y,m-1,d+offset))
    const year=date.getUTCFullYear()
    if(year<1900||year>2100)return
    pick([year,date.getUTCMonth()+1,date.getUTCDate(),h,min])
    focusDay()
  }
  const chosen=y+'年'+pad(m)+'月'+pad(d)+'日 '+pad(h)+'时'+pad(min)+'分'
  const today=now().split(' ')[0]
  const future=['registrationAt','acceptedAt'].includes(name)&&Date.parse(parseBeijingTime(chosen,label))>Date.now()
  return <div className="dateField"><span>{label}</span><input type="hidden" name={name} value={v}/>
    <button type="button" aria-haspopup="dialog" data-empty={!v} aria-label={label} title={v||label} onClick={()=>{load(v||now());box.current?.showModal();focusDay()}}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" aria-hidden="true">
        <rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18M8 15h3"/>
      </svg>{v||'选择日期和时间'}
    </button>
    <dialog className="calendarBox" ref={box} aria-label={label} onChange={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()} onCancel={e=>e.stopPropagation()}>
      <header><strong>{label}</strong><button type="button" aria-label="关闭日历" onClick={()=>box.current?.close()}><Glyph name="close"/></button></header>
      <div className="calControls calMonth"><button type="button" aria-label="上个月" disabled={y===1900&&m===1} onClick={()=>move(m===1?y-1:y,m===1?12:m-1)}><Glyph name="arrow"/></button>
      <select aria-label="年" value={y} onChange={e=>move(+e.target.value,m)}>{nums(201).map(i=><option key={i} value={1900+i}>{1900+i}年</option>)}</select>
      <select aria-label="月" value={m} onChange={e=>move(y,+e.target.value)}>{nums(12).map(i=><option key={i} value={1+i}>{1+i}月</option>)}</select>
      <button type="button" aria-label="下个月" disabled={y===2100&&m===12} onClick={()=>move(m===12?y+1:y,m===12?1:m+1)}><Glyph name="arrow"/></button></div>
      <div className="dayGrid">{Array.from('一二三四五六日',day=><small key={day}>{day}</small>)}
      {nums(offset).map(i=><i key={'s'+i}/>)}{nums(days(y,m)).map(i=><button type="button" key={i} tabIndex={d===i+1?0:-1} onKeyDown={moveDay} aria-current={today===y+'年'+pad(m)+'月'+pad(i+1)+'日'?'date':undefined} aria-pressed={d===i+1} onClick={()=>pick([y,m,i+1,h,min])}>{i+1}</button>)}</div>
      <div className="calControls calTime"><button type="button" onClick={()=>load(now())}><Glyph name="clock"/>此刻</button>
      <select aria-label="时" value={h} onChange={e=>pick([y,m,d,+e.target.value,min])}>{nums(24).map(i=><option key={i} value={i}>{pad(i)} 时</option>)}</select>
      <select aria-label="分" value={min} onChange={e=>pick([y,m,d,h,+e.target.value])}>{nums(60).map(i=><option key={i} value={i}>{pad(i)} 分</option>)}</select></div>
      {future&&<p role="alert">业务发生时间不能晚于现在</p>}
      <div className="calControls calActions">{!required&&<button type="button" className="clearDate" onClick={()=>apply('')}>清空</button>}<button type="button" onClick={()=>box.current?.close()}>取消</button>
      <button className="primary" type="button" disabled={future} onClick={()=>apply(chosen)}>确定</button></div>
    </dialog></div>
}
