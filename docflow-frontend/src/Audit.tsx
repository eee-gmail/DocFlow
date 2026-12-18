import {useEffect, useState, useRef} from 'react'
import {account, organization} from './demoLabels'
import {AuditTrail} from './Instruments'
import {BeijingTimeInput} from './BeijingTimeInput'
import {Glyph} from './Desk'
import {api, ApiError} from './services/api'
import {parseBeijingTime, timestamp} from './lib/beijingTime'
import type {LogPage, Project} from './services/contract'

const explain=(e:unknown)=>e instanceof ApiError && e.requestId
  ? e.message+'（请求编号 '+e.requestId+'）'
  : e instanceof Error ? e.message : String(e)

// Keep only the applied query and view in this tab. Never cache log records.
function restore(key:string){
  try {
    const query=new URLSearchParams(key&&sessionStorage.getItem(key)||'')
    const timeline=query.get('view')!=='table'
    const page=Number(query.get('page'))
    const filter=new URLSearchParams()
    for(const k of ['projectId','userId','action','from','to']){
      const v=query.get(k)
      if(v)filter.set(k,v)
    }
    return {timeline,page:Number.isSafeInteger(page)&&page>0?page:1,filter}
  }catch{return {timeline:true,page:1,filter:new URLSearchParams()}}
}

export function Audit({projects,names,userId}: {projects:Project[];names:Record<string,string>;userId?:string}) {
  const key=userId?'docflow.audit.'+userId:''
  const [saved]=useState(()=>restore(key))
  const [filter,setFilter]=useState(saved.filter), [page,setPage]=useState(saved.page)
  const [data,setData]=useState<LogPage>(), [error,setError]=useState('')
  const [start,setStart]=useState(()=>filter.has('from')?timestamp(filter.get('from')!):'')
  const [end,setEnd]=useState(()=>filter.has('to')?timestamp(filter.get('to')!):'')
  const manuallySetEnd=useRef(filter.has('to'))
  const [timeline,setTimeline]=useState(saved.timeline), [filterError,setFilterError]=useState('')
  const [dirty,setDirty]=useState(false)
  const change=()=>{setDirty(true);setFilterError('')}
  useEffect(()=>{
    if(!key)return
    const saved=new URLSearchParams(filter)
    saved.set('page',String(page));saved.set('view',timeline?'timeline':'table')
    try{sessionStorage.setItem(key,saved.toString())}catch{/* storage disabled */}
  },[key,page,filter,timeline])
  useEffect(()=>{
    let current=true
    setError('');setData(undefined)
    const query=new URLSearchParams(filter);query.set('page',String(page))
    void api.logs(query).then(value=>{
      if(!current)return
      const last=Math.max(1,Math.ceil(value.total/value.pageSize))
      if(page>last)setPage(last)
      else setData(value)
    }).catch(e=>{if(current)setError(explain(e))})
    return ()=>{current=false}
  },[filter,page])
  const clear=(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault()
    for(const el of event.currentTarget.querySelectorAll<HTMLInputElement|HTMLSelectElement>('input[type=search],label select'))el.value=''
    manuallySetEnd.current=false;setDirty(false)
    setStart('');setEnd('');setFilterError('');setPage(1);setFilter(new URLSearchParams())
  }
  const go=(n:number)=>{setPage(n);window.scrollTo(0,0)}
  return <section className="panel audit-log">
    <form className="audit-filter" onChange={change} onReset={clear} onSubmit={e=>{
      e.preventDefault()
      const next=new URLSearchParams()
      try {
        for(const [k,v] of new FormData(e.currentTarget)) {
          const value=String(v).trim()
          if(value)next.set(k,k==='from'||k==='to'?parseBeijingTime(value,k==='from'?'开始时间':'结束时间'):value)
        }
        const from=next.get('from'), to=next.get('to')
        if(from&&to&&Date.parse(from)>=Date.parse(to))throw new Error('结束时间须晚于开始时间。要查这 1 分钟内的记录，请将结束时间增加 1 分钟。')
        setFilterError('');setDirty(false);setPage(1);setFilter(next)
      } catch(e){setFilterError(explain(e))}
    }}>
      <label>项目<select name="projectId" defaultValue={filter.get('projectId')||''}><option value="">全部项目</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>用户 ID 前缀<input name="userId" defaultValue={filter.get('userId')||''} type="search" placeholder="例如 u-a"/></label>
      <label>操作<select name="action" defaultValue={filter.get('action')||''}><option value="">全部操作</option>{Object.entries(names).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <BeijingTimeInput name="from" value={start} change={v=>{setStart(v);if(!manuallySetEnd.current)setEnd(v);change()}} label="开始（北京时间）" />
      <BeijingTimeInput name="to" value={end} change={v=>{setEnd(v);manuallySetEnd.current=true;change()}} label="结束（北京时间，不含）" />
      <div><button className="primary"><Glyph name="search"/>查询</button><button type="reset">重置</button></div>
    </form>
    {filterError && <p className="inline-error" role="alert">{filterError}</p>}
    {error && <p className="inline-error" role="alert">{error} <button onClick={()=>setFilter(new URLSearchParams(filter))}>重试</button></p>}
    <div className="audit-bar"><h2>{filter.size?'查询结果':'全部记录'}</h2><span aria-live="polite">{data&&data.total+' 条'}</span>
      {dirty&&!filterError&&<span role="status">筛选条件已修改，点击查询更新结果</span>}
      <div role="group" aria-label="日志视图">
        <button aria-pressed={timeline} onClick={()=>setTimeline(true)}><Glyph name="clock"/>时间线</button>
        <button aria-pressed={!timeline} onClick={()=>setTimeline(false)}><Glyph name="list"/>表格</button>
      </div>
    </div>
    {!data && !error && <p role="status" className="empty">正在加载日志…</p>}
    {data && <>{!data.items.length ? <p className="empty">没有符合条件的日志</p> : timeline ? <AuditTrail data={data} projects={projects} names={names}/> : <div className="table-scroll"><table><thead><tr><th>操作时间</th><th>用户 / 机构</th><th>操作</th><th>项目 / 文件</th><th>结果</th><th>来源 IP</th><th>追踪号</th></tr></thead>
      <tbody>{data.items.map(row=><tr key={row.id}>
        <td>{timestamp(row.time)}</td><td>{account(row.actor)}<small>{row.organizationId ? organization(row.organizationId) : row.role}</small></td><td>{names[row.action] || row.action}</td>
        <td>{projects.find(p=>p.id===row.projectId)?.name || row.projectId || '—'}{row.fileId && <small title={row.fileId}>{row.fileId.slice(0,8)}</small>}</td>
        <td data-result={row.result}>{row.result==='SUCCESS'?'成功':'失败'}</td><td>{row.ip || '—'}</td><td><code title={row.requestId}>{row.requestId.slice(0,8)}</code></td>
      </tr>)}</tbody></table></div>}
      <div className="paginate"><span>第 {page} 页 / 共 {Math.max(1,Math.ceil(data.total/data.pageSize))} 页</span><button disabled={page===1} onClick={()=>go(page-1)}>上一页</button><button disabled={page*data.pageSize>=data.total} onClick={()=>go(page+1)}>下一页</button></div>
    </>}
  </section>
}
