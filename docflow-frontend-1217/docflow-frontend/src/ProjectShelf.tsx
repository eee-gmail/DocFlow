import {organization} from './demoLabels'
import { useState, type CSSProperties } from 'react'
import { Paper } from './ArchiveTools'
import { phaseName, timestamp, type Project } from './services/contract'

import { windowState } from './lib/workbench'

export function WorkDial({project}: {project:Project}) {
  const state = windowState(project)
  const total = project.totalWorkdays
  const left = state === '已截止' ? 0 : project.remainingWorkdays
  const ratio = total ? Math.min(1,Math.max(0,left/total)) : 0
  const description = total === undefined ? `剩余 ${left} 个工作日` : `剩余 ${left} 个工作日，共 ${total} 个工作日`
  return <div className="dial-housing" data-state={state} title={description}
    style={{'--sweep': `${ratio*360}deg`} as CSSProperties}>
    <div className="dial-face">
      <strong>{left}{total !== undefined && <small> / {total}</small>}</strong>
      <span>剩余工作日</span>
      {state !== '开放' && <em>{state}</em>}
    </div>
  </div>
}

export function ProjectShelf({projects,open}:{projects:Project[];open:(p:Project)=>void}) {
  const [focus,setFocus]=useState('')
  const [sort,setSort]=useState(false)
  const ordered=sort ? [...projects].sort((a,b)=>Date.parse(a.effectiveClosesAt)-Date.parse(b.effectiveClosesAt)) : [...projects].sort((a,b)=>a.code.localeCompare(b.code, "zh-CN",{numeric:true}))
  const current=ordered.find(p=>p.id===focus) ?? ordered[0]
  if (!current) return <p className="empty">没有找到项目，请调整搜索或窗口筛选</p>
  return <div className="shelf">
    <div className="index-rail" aria-label="项目索引">
      <div className="rail-control"><span>项目索引</span><button className="plain" onClick={()=>setSort(!sort)}>{sort?'按编号排列':'按截止时间排列'}</button></div>
      {ordered.map(project=><button key={project.id} aria-pressed={current.id===project.id}
        onClick={()=>setFocus(project.id)}>
        <Paper folder/>
        <span>{project.name}<small>{project.code}　{phaseName(project.phase)}</small></span>
        <em data-state={windowState(project)}>{windowState(project)}</em>
      </button>)}
    </div>
    <section className="open-folio" key={current.id}>
      <div className="folio-head"><span>{current.code}</span><span>{phaseName(current.phase)}阶段</span></div>
      <h2>{current.name}</h2>
      <p>{current.issuer}　·　{organization(current.organizationId)}</p>
      <div className="folio-core">
        <WorkDial project={current}/>
        <div className="date-rail">
          <small>阶段开始</small><time>{timestamp(current.opensAt)}</time>
          <small>有效截止（北京时间）</small><time>{timestamp(current.effectiveClosesAt)}</time>
        </div>
      </div>
      <div className="folio-footer"><button className="primary" onClick={()=>open(current)}>进入项目</button>
        <span>{ordered.indexOf(current)+1} / {ordered.length}</span>
        <button aria-label="上一个项目" disabled={current===ordered[0]} onClick={()=>setFocus(ordered[ordered.indexOf(current)-1].id)}>‹</button>
        <button aria-label="下一个项目" disabled={current===ordered[ordered.length-1]} onClick={()=>setFocus(ordered[ordered.indexOf(current)+1].id)}>›</button>
      </div>
    </section>
  </div>
}

export function ArchiveMark() {
  return <div className="archive-mark" aria-hidden="true"><div><i/><i/><i/></div></div>
}
