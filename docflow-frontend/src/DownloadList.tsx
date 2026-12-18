import { QueueRow, QueueTabs, TxIcon, transferSize, useQueueView } from './QueueParts'
import { useEffect, useState } from 'react'
import { streamCanPause, streamCanResume, type DownloadItem, type DownloadManager } from './hooks/useDownload'
import { timestamp } from './lib/beijingTime'
import { partSize } from './lib/downloadWriter'
import { SelectAll } from './SelectAll'

const statusText = {
  queued:'排队', preparing:'准备下载', downloading:'下载中', verifying:'校验中', paused:'已暂停',
  done:'已校验', error:'下载中断', ready:'可下载', handedOff:'已转交',
}

function downloadDetails(item:DownloadItem) {
  if(item.mode!=='stream') return item.expiresAt?'下载链接有效至 '+timestamp(item.expiresAt)+'（北京时间）':''
  if(item.restartRequired)return '为避免覆盖现有文件，已停止写入。'
  if(item.writing)return '正在将分段写入本地磁盘。'
  if(item.status==='done')return '已校验，本地文件长度和 SHA-256 摘要与原件一致。'
  if(item.status==='verifying')return '正在读回本地文件计算 SHA-256。'
  if(streamCanResume(item))return item.bytes===item.total ? '已接收全部分段，继续后将重新核验。' :
    '已保留 '+transferSize(item.bytes)+'，下次从字节 '+item.bytes.toLocaleString('en-US')+' 开始。恢复时先核对文件版本与本地断点。'
  return '按 '+transferSize(partSize)+' 分段写入，完成后再读回校验。'
}

const actionable=(item:DownloadItem)=>streamCanPause(item)||streamCanResume(item)
const expires=(item:DownloadItem)=>item.url&&item.expiresAt?Date.parse(item.expiresAt):Infinity
export function DownloadList({ manager,projects=[],owner }: { manager: DownloadManager;projects?:{id:string;name:string}[];owner?:string }) {
  const all=manager.tasks
  // Browser/ZIP links have a fixed lifetime. A stale anchor could navigate away to a JSON error.
  const [now,updateTime]=useState(Date.now)
  const nextExpiry=all.reduce((time,item)=>{
    const at=expires(item)
    return at>now&&at<time?at:time
  },Infinity)
  useEffect(()=>{
    if(!Number.isFinite(nextExpiry))return
    const timer=setTimeout(()=>updateTime(Date.now()),Math.min(2147483647,Math.max(0,nextExpiry-Date.now())))
    return ()=>clearTimeout(timer)
  },[nextExpiry,now])
  const {filter,hidden,change,selected,setSelected}=useQueueView(owner,'downloads',all.at(-1)?.id)
  const active=all.filter(item=>['queued','preparing','downloading','verifying'].includes(item.status))
  const attention=all.filter(item=>['paused','error','ready'].includes(item.status))
  const finished=all.filter(item=>['done','handedOff'].includes(item.status))
  const completeLabel=finished.some(item=>item.status==='handedOff')?'已完成或已转交':'已完成'
  const items=filter==='active'?active:filter==='attention'?attention:filter==='finished'?finished:
    hidden?all.filter(item=>item.status!=='done'&&item.status!=='handedOff'):all
  const selectable=items.filter(actionable)
  const ids=selectable.map(item=>item.id)
  const chosen=selectable.filter(item=>selected.has(item.id))
  const pause=chosen.filter(streamCanPause)
  const resume=chosen.filter(item=>item.status==='paused'&&streamCanResume(item))
  const retry=chosen.filter(item=>item.status==='error'&&streamCanResume(item))
  const cancel=chosen.filter(streamCanResume)
  const waiting=items.filter(item=>item.status==='paused'&&streamCanResume(item))
  const running=items.filter(streamCanPause)
  return <div className="tx-queue">
    <QueueTabs value={filter} change={change}
      tabs={[['all',hidden?'未完成':'全部',all.length-(hidden?finished.length:0)],['active','正在下载',active.length],['attention','需处理',attention.length],['finished',completeLabel,finished.length]]}>
      {!!ids.length&&<label><SelectAll label="全选当前可操作的下载任务" ids={ids} selected={selected}
        onChange={checked=>setSelected(new Set(checked?ids:[]))}/>{chosen.length?'已选 '+chosen.length+' 项':'全选'}</label>}
      {filter==='all'&&!chosen.length&&(finished.length>0||hidden)&&<button aria-pressed={hidden} onClick={()=>change('all',!hidden)}>{hidden?'显示':'隐藏'}{completeLabel}</button>}
      {pause.length>0&&<button onClick={()=>manager.pause(pause)}><TxIcon name="pause"/>暂停 {pause.length} 项</button>}
      {resume.length>0&&<button onClick={()=>manager.resume(resume)}><TxIcon name="play"/>继续 {resume.length} 项</button>}
      {retry.length>0&&<button onClick={()=>manager.resume(retry)}><TxIcon name="retry"/>重试 {retry.length} 项</button>}
      {cancel.length>0&&<button className="danger" onClick={()=>void manager.cancel(cancel)}>取消下载 {cancel.length} 项</button>}
      {!chosen.length&&running.length>0&&<button onClick={()=>manager.pause(running)}>全部暂停</button>}
      {!chosen.length&&waiting.length>0&&<button onClick={()=>manager.resume(waiting)}>继续已暂停</button>}
    </QueueTabs>
    {items.map(item=>{
      const project=projects.find(p=>p.id===item.projectId)?.name
      const method=item.mode==='zip'?'ZIP 打包':item.mode==='stream'?'流式写盘':'浏览器下载'
      const expired=expires(item)<=now
      const label=expired&&item.status==='ready'?'链接已过期':item.writing?'写入磁盘':item.mode==='zip'&&item.status==='preparing'?'生成 ZIP':
        item.status==='error'?(item.interrupted?'网络中断':item.restartRequired?'需重新下载':'下载中断'):statusText[item.status]
      const folder=item.path?.split('/').slice(0,-1).join(' / ')||item.folder
      const meta=[project,folder].filter(Boolean).join(' / ')+(item.revisionNo?'　V'+item.revisionNo:item.fileCount?'　'+item.fileCount+' 个文件':'')
      const actions=item.url&&!expired?<a download={item.name} href={item.url} onClick={event=>{
          if(expires(item)<=Date.now()){event.preventDefault();updateTime(Date.now());return}
          manager.handOff(item)
        }}><TxIcon name="download"/>{item.status==='handedOff'?'再次下载':'下载 ZIP'}</a>
        :streamCanPause(item)?<button onClick={()=>manager.pause([item])}><TxIcon name="pause"/>暂停</button>
        :streamCanResume(item)?<button onClick={()=>manager.resume([item])}><TxIcon name={item.status==='error'?'retry':'play'}/>{item.status==='error'?'重试':'继续'}</button>
        :item.status==='error'&&!item.restartRequired?<button onClick={()=>manager.retryRequest(item)}><TxIcon name="retry"/>重试</button>:null
      return <QueueRow key={item.id} {...item} label={label} meta={meta||method}
        external={item.mode==='stream'?undefined:item.status==='handedOff'?'进度请查看浏览器下载记录':method} actions={actions}
        checkbox={actionable(item)&&<input type="checkbox" aria-label={'选择下载 '+item.name} checked={selected.has(item.id)} onChange={event=>{
          const next=new Set(ids.filter(id=>selected.has(id)))
          if(event.currentTarget.checked) next.add(item.id)
          else next.delete(item.id)
          setSelected(next)
        }}/>}>
        {expired?'下载链接已过期。如需重新下载，请在项目中再次选择文件。':downloadDetails(item)}
        {!!item.resumedAt&&<>　上次续接位置 {transferSize(item.resumedAt)}，从字节 {item.resumedAt.toLocaleString('en-US')} 开始。</>}
        <div>{item.path||item.name}　{method}　任务编号　{item.id}</div>
        {streamCanResume(item)?<button className="danger" onClick={()=>void manager.cancel([item])}>取消下载</button>:
          item.status==='error'&&<button onClick={()=>manager.dismiss(item)}>移出队列</button>}
      </QueueRow>
    })}
    {!items.length&&<p className="empty" role="status">{!all.length?'暂无下载任务，在项目中选择文件下载后可在这里查看进度。':<>
      {filter==='all'?'当前没有未完成的下载任务。':filter==='active'?'暂无正在下载的文件。':filter==='attention'?'暂无需要处理的下载任务。':'暂无已完成或已转交的下载记录。'}
      <button className="plain" onClick={()=>change('all',false)}>查看全部 {all.length} 项</button></>}</p>}
    {!!selectable.length&&<p className="tx-note"><TxIcon name="clock"/>点击文件名查看断点。流式下载暂停后可继续或取消，网络中断的任务可勾选后批量重试。</p>}
  </div>
}
