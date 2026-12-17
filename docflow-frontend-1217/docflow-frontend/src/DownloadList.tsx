import { QueueRow, QueueTabs, TxIcon, transferSize } from './QueueParts'
import { useState } from 'react'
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

export function DownloadList({ manager,projects=[] }: { manager: DownloadManager;projects?:{id:string;name:string}[] }) {
  const [filter,setFilter] = useState('all')
  const [selected,setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const all=manager.tasks
  const active=all.filter(item=>['queued','preparing','downloading','verifying'].includes(item.status))
  const attention=all.filter(item=>['paused','error','ready'].includes(item.status))
  const finished=all.filter(item=>['done','handedOff'].includes(item.status))
  const items=filter==='active'?active:filter==='attention'?attention:filter==='finished'?finished:all
  const ids=items.map(item=>item.id)
  const chosen=items.filter(item=>selected.has(item.id))
  const pause=chosen.filter(streamCanPause)
  const resume=chosen.filter(item=>item.status==='paused'&&streamCanResume(item))
  const retry=chosen.filter(item=>item.status==='error'&&streamCanResume(item))
  const cancel=chosen.filter(streamCanResume)
  const waiting=items.filter(item=>item.status==='paused'&&streamCanResume(item))
  const running=items.filter(streamCanPause)
  return <div className="tx-queue">
    <QueueTabs value={filter} change={key=>{setFilter(key);setSelected(new Set())}}
      tabs={[['all','全部',all.length],['active','正在下载',active.length],['attention','需处理',attention.length],['finished',finished.some(item=>item.status==='handedOff')?'已完成或已转交':'已完成',finished.length]]}>
      <label><SelectAll label="全选下载任务" ids={ids} selected={selected}
        onChange={checked=>setSelected(new Set(checked?ids:[]))}/>{chosen.length?'已选 '+chosen.length+' 项':'全选'}</label>
      {pause.length>0&&<button onClick={()=>manager.pause(pause)}><TxIcon name="pause"/>暂停 {pause.length} 项</button>}
      {cancel.length>0&&<button className="danger" onClick={()=>void manager.cancel(cancel)}>取消 {cancel.length} 项</button>}
      {resume.length>0&&<button onClick={()=>manager.resume(resume)}><TxIcon name="play"/>继续 {resume.length} 项</button>}
      {retry.length>0&&<button onClick={()=>manager.resume(retry)}><TxIcon name="retry"/>重试 {retry.length} 项</button>}
      {!chosen.length&&(running.length?<button onClick={()=>manager.pause(running)}>全部暂停</button>
        :<button disabled={!waiting.length} onClick={()=>manager.resume(waiting)}>继续已暂停</button>)}
    </QueueTabs>
    {items.map(item=>{
      const project=projects.find(p=>p.id===item.projectId)?.name
      const method=item.mode==='zip'?'ZIP 打包':item.mode==='stream'?'流式写盘':'浏览器下载'
      const label=item.writing?'写入磁盘':item.mode==='zip'&&item.status==='preparing'?'生成 ZIP':
        item.status==='error'?(item.interrupted?'网络中断':item.restartRequired?'需重新下载':'下载中断'):statusText[item.status]
      const folder=item.path?.split('/').slice(0,-1).join(' / ')||item.folder
      const meta=[project,folder].filter(Boolean).join(' / ')+(item.revisionNo?'　V'+item.revisionNo:item.fileCount?'　'+item.fileCount+' 个文件':'')
      const actions=item.url?<a download={item.name} href={item.url} onClick={()=>manager.handOff(item)}><TxIcon name="download"/>{item.status==='handedOff'?'再次下载':'下载 ZIP'}</a>
        :streamCanPause(item)?<button onClick={()=>manager.pause([item])}><TxIcon name="pause"/>暂停</button>
        :streamCanResume(item)?<button onClick={()=>manager.resume([item])}><TxIcon name={item.status==='error'?'retry':'play'}/>{item.status==='error'?'重试':'继续'}</button>
        :item.status==='error'&&!item.restartRequired?<button onClick={()=>manager.retryRequest(item)}><TxIcon name="retry"/>重试</button>:null
      return <QueueRow key={item.id} {...item} label={label} meta={meta||method}
        external={item.mode==='stream'?undefined:item.status==='handedOff'?'进度请查看浏览器下载记录':method} actions={actions}
        checkbox={<input type="checkbox" aria-label={'选择下载 '+item.name} checked={selected.has(item.id)} onChange={event=>{
          const next=new Set(selected)
          if(event.currentTarget.checked) next.add(item.id)
          else next.delete(item.id)
          setSelected(next)
        }}/>}>
        {downloadDetails(item)}
        {!!item.resumedAt&&<>　上次续接位置 {transferSize(item.resumedAt)}，从字节 {item.resumedAt.toLocaleString('en-US')} 开始。</>}
        <div>{item.path||item.name}　{method}　任务编号　{item.id}</div>
        {streamCanResume(item)?<button className="danger" onClick={()=>void manager.cancel([item])}>取消下载</button>:
          item.status==='error'&&<button onClick={()=>manager.dismiss(item)}>移出队列</button>}
      </QueueRow>
    })}
    {!items.length&&<p className="empty">没有符合筛选条件的下载任务</p>}
    {!!all.length&&<p className="tx-note"><TxIcon name="clock"/>继续已暂停只恢复暂停的任务。网络中断请单独重试，点击文件名查看断点。</p>}
  </div>
}
