import type {FileRow,Project} from '../services/contract'
import type {Transfer} from '../hooks/useTransfers'

export function windowState(project:Project) {
  const now=Date.parse(project.serverNow)
  if(now>=Date.parse(project.effectiveClosesAt))return '已截止'
  if(now<Date.parse(project.opensAt))return '未开始'
  return project.remainingWorkdays<3?'即将截止':'开放'
}

export function staleSelection(project:Project|undefined,snapshot:Project|undefined,files:FileRow[],selection:FileRow[]) {
  if(!selection.length||!project?.canUpload||project.id!==snapshot?.id||project.phase!==snapshot.phase)return true
  const actual=new Map(files.map(file=>[file.id,file]))
  return selection.some(old=>{
    const file=actual.get(old.id)
    return !file||file.projectId!==project.id||file.phase!==project.phase||file.version!==old.version||file.state!=='SAVED'
  })
}

export function chunkSummary(task:Pick<Transfer,'uploaded'|'size'|'chunkSize'|'confirmed'|'sending'|'backoff'|'failed'|'status'>) {
  const total=Math.ceil(task.size/task.chunkSize)
  const received=new Set(task.confirmed)
  const block=Math.max(1,Math.ceil(total/100))
  const running=['uploading','retrying'].includes(task.status)
  const state=(n:number)=>received.has(n)?'已确认':task.failed?.includes(n)?'异常':
    running&&task.backoff?.includes(n)?'重试':running&&task.sending?.includes(n)?'发送':'待传'
  const range=(g:number)=>{
    const from=g*block,until=Math.min(from+block,total)
    const states:string[]=Array.from({length:until-from},(_,i)=>state(i+from))
    const tone=['异常','重试','发送'].find(s=>states.includes(s))||
      (states.every(s=>s==='已确认')?'已确认':states.includes('已确认')?'部分确认':'待传')
    return {from,until,tone}
  }
  return {total,received,block,state,range,count:Math.ceil(total/block)}
}
