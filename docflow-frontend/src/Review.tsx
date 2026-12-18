import {account} from './demoLabels'
import {useState,useEffect,useRef} from 'react'
import {api} from './services/api'
import {type FileRow,timestamp} from './services/contract'
import {Preview,type PageControl,type PagePosition} from './Preview'
import {loadPlace,savePlace,type Layout} from './reviewPlace'
import {ReviewNotes,textBoxes,type Box,type Draft} from './ReviewNotes'
export {reviewPage} from './reviewPlace'
import {annotations,type Annotation,type Message,type EditAnnotation} from './services/annotations'
import './reviewDesk.css'

export function status(f:FileRow){
  if(f.state==='SAVED')return '已保存'
  if(f.reviewStatus==='RETURNED')return '已打回'
  if(f.reviewStatus==='APPROVED')return f.returnOfFileId?'已复核':'已核查'
  return f.returnOfFileId?'待复核':'待核查'
}
export function matches(f:FileRow,s:string){
  return s==='all'||s===f.state||s===status(f)||s==='returned'&&f.state==='SAVED'&&!!f.returnOfFileId||
    s==='pending'&&status(f).startsWith('待')||s==='passed'&&f.reviewStatus==='APPROVED'
}
const label=(f:FileRow)=>'V'+f.revisionNo+' · '+(f.submissionMethod==='AUTO'?'自动提交':f.submissionMethod==='MANUAL'?'手动提交':status(f))+' · '+timestamp(f.submittedAt||f.updatedAt)
const viewable=(f:FileRow)=>['application/pdf','image/jpeg','image/png'].includes(f.contentType)
type Props={
  file:FileRow;projectName:string;userId:string;internal:boolean;canDownload:boolean;canReturn:boolean
  stale:boolean;busy:boolean;hasFollowing:boolean;drafts:Map<string,string>
  decide:(back:boolean,next:boolean,reason:string)=>Promise<boolean|void>
  download:(f:FileRow)=>void;onExit:()=>void;onTransfers?:()=>void;onPosition?:(page:number)=>void
}
const paths={
  rail:'M3 4h18v16H3z M10 4v16',up:'M6 15l6-6 6 6',down:'M6 9l6 6 6-6',minus:'M5 12h14',plus:'M5 12h14M12 5v14',
  fit:'M3 4v16M21 4v16M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3',close:'M5 5l14 14M19 5L5 19',
  locate:'M4 6h16M4 12h12M4 18h7',talk:'M3 4h18v13H9l-6 4z M7 9h9M7 12h5',
  link:'M10 14l4-4M9 11l-3-3a3.54 3.54 0 0 1 5-5l5 5a3.54 3.54 0 0 1 0 5M15 13l3 3a3.54 3.54 0 0 1-5 5l-5-5a3.54 3.54 0 0 1 0-5',
  mark:'M3 20h18M4 14l5 5 11-11-5-5zM12 6l5 5',
  transfer:'M7 3v16m-5-5 5 5 5-5M17 21V5m-5 5 5-5 5 5',
}
function Icon({name}:{name:keyof typeof paths}){
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d={paths[name]}/></svg>
}
// Compare extracted text runs in reading order, never the file hash or the thumbnail.
// Keep memory bounded on pages with thousands of individual glyphs.
function changes(a:Box[],b:Box[]){
  if(a.length*b.length>1500000||a.length+b.length>10000)throw new Error('本页文字过多，请人工对照')
  const matrix=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1))
  for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
    matrix[i][j]=a[i].text===b[j].text?1+matrix[i+1][j+1]:Math.max(matrix[i+1][j],matrix[i][j+1])
  let i=0,j=0
  const left:Box[]=[],right:Box[]=[]
  while(i<a.length||j<b.length){
    if(i<a.length&&j<b.length&&a[i].text===b[j].text){i++;j++}
    else if(j===b.length||i<a.length&&matrix[i+1][j]>=matrix[i][j+1])left.push(a[i++])
    else right.push(b[j++])
  }
  return {left,right}
}
function author(m:Message,tag:string){
  const reviewer=m.role==='INTERNAL'
  return <div className="rv-author" title={m.userId+' · '+timestamp(m.time)}><b className={reviewer?'':'rv-external'}>{reviewer?'审':'保'}</b>
    <strong>{reviewer?'审核员':'保荐机构'}</strong><span>{tag}</span></div>
}

export function Review({file,internal,canReturn,canDownload,stale,busy,hasFollowing,drafts,decide,download,projectName,onExit,userId,onPosition,onTransfers}:Props){
  const [saved]=useState(()=>internal?loadPlace(userId,file):undefined)
  const positions=useRef<{current:PagePosition;previous?:PagePosition}>({
    current:saved?.current||{page:1,offset:0,pan:0},previous:saved?.previous,
  })
  const saveTimer=useRef<number>(undefined)
  const [events,setEvents]=useState<Awaited<ReturnType<typeof api.decisions>>>([])
  const [rows,setRows]=useState<FileRow[]>([]),[error,setError]=useState(''),[check,setCheck]=useState('')
  const [loading,setLoading]=useState(true)
  const [oldPages,setOldPages]=useState(0),[pages,setPages]=useState(0)
  const [page,setPage]=useState(saved?.current.page||1),[oldPage,setOldPage]=useState(saved?.previous?.page||1)
  const [offset,setOffset]=useState(saved?.delta??0)
  const [layout,setLayout]=useState<Layout>(saved?.layout??(file.returnOfFileId?'split':'after'))
  const [splitAt,setSplitAt]=useState(50),[hold,setHold]=useState(false)
  const [sync,setSync]=useState(saved?.sync??true),[link,setLink]=useState(saved?.link??true),[next,setNext]=useState(false)
  const [left,setLeft]=useState(saved?.left??100),[right,setRight]=useState(saved?.right??100)
  const [comments,setComments]=useState(saved?.comments??!file.returnOfFileId),[film,setFilm]=useState(saved?.film??!!file.returnOfFileId)
  const [decision,setDecision]=useState<'pass'|'back'>()
  // A return reason can never become the approval comment, even after reopening.
  const draftKey=file.projectId+':'+file.id+'@'+file.version+':'
  const [note,setNote]=useState('')
  function beginDecision(action:'pass'|'back'){
    setNote(drafts.get(draftKey+action)||'')
    setDecision(action)
    showSide()
  }
  async function confirmDecision(){
    if(!decision||busy||posting||stale)return
    if(await decide(decision==='back',hasFollowing&&next,note.trim())){
      drafts.delete(draftKey+'pass')
      drafts.delete(draftKey+'back')
    }
  }
  const [threads,setThreads]=useState<Annotation[]>([]),[posting,setPosting]=useState(false),[problem,setProblem]=useState('')
  const [selected,select]=useState(saved?.selected||''),[replies,setReplies]=useState<Record<string,string>>({})
  const [read,setRead]=useState(saved?.read||[])
  const [draft,setDraft]=useState<Draft>(),[text,setText]=useState(''),[quote,setQuote]=useState('')
  const pickedQuote=useRef('')
  const [mark,setMark]=useState(saved?.mark??true),[message,setMessage]=useState('')
  const [diff,setDiff]=useState<{left:Box[];right:Box[]}>({left:[],right:[]})
  const [focus,setFocus]=useState(-1)
  const oldView=useRef<PageControl>(null),view=useRef<PageControl>(null)
  const area=useRef<HTMLDivElement>(null),side=useRef<HTMLElement>(null)
  const ignore=useRef(new WeakMap<Element,number[]>())
  const attempt=useRef({payload:'',key:''})
  const valid=!stale&&rows.some(x=>x.id===file.id&&x.version===file.version&&x.projectId===file.projectId&&
    x.sha256===file.sha256&&x.reviewStatus!=='RETURNED'&&(!internal||x.state==='SUBMITTED'))
  const old=rows.find(x=>x.id===file.returnOfFileId&&x.projectId===file.projectId&&x.state==='SUBMITTED'&&x.reviewStatus==='RETURNED')
  const split=(layout==='split'||layout==='swipe')&&!!old
  const before=layout==='before'&&!!old
  const pdf=file.contentType==='application/pdf'
  const paired=canDownload&&split&&pdf&&old.contentType==='application/pdf'
  const swipe=paired&&layout==='swipe'
  const visible=before?old:file
  const activePage=before?oldPage:page,total=before?oldPages:pages
  const zoomLevel=before?left:right
  const hasPdf=canDownload&&visible.contentType==='application/pdf'
  const thumbs=film&&hasPdf
  const title=file.returnOfFileId?'复核':'核查'
  const approved=file.reviewStatus==='APPROVED'
  const pending=threads.filter(t=>!t.resolved).length
  useEffect(()=>{
    let live=true
    if(internal)void api.decisions(file.id).then(items=>{if(live)setEvents(items)}).catch(e=>{if(live)setError(e.message)})
    void api.revisions(file.id).then(data=>{if(live)setRows(data)}).catch(e=>{if(live)setError(e.message)})
      .finally(()=>{if(live)setLoading(false)})
    void annotations.list(file.id).then(data=>{
      if(!live)return
      setThreads(data)
      select(data.find(t=>t.id===saved?.selected)?.id||data.find(t=>!t.resolved)?.id||data[0]?.id||'')
      if(data.length&&!saved)setComments(true)
    }).catch(e=>{if(live){setProblem(e.message);setComments(true)}})
    return ()=>{live=false}
  },[file.id,internal,saved])

  function remember(){
    if(!valid||!internal||!canDownload)return
    savePlace(userId,file,{...positions.current,layout,delta:offset,right,left,film,comments,selected,read,sync,link,mark})
  }
  useEffect(()=>{
    if(!valid||!internal||!canDownload)return
    remember()
    window.addEventListener('pagehide',remember)
    return ()=>{
      window.removeEventListener('pagehide',remember)
      window.clearTimeout(saveTimer.current)
      remember()
    }
  },[valid,internal,canDownload,userId,file,layout,offset,right,left,film,comments,selected,read,sync,link,mark,page,oldPage])
  useEffect(()=>{
    if(valid&&internal&&canDownload)onPosition?.(page)
  },[valid,internal,canDownload,onPosition,page])

  useEffect(()=>{
    setDiff({left:[],right:[]});setFocus(-1);setMessage('')
    if(!paired||!mark||!pages||!oldPages)return
    let live=true
    const timer=setTimeout(async()=>{
      const a=oldView.current,b=view.current
      if(!a||!b)return
      try{
        const [l,r]=await Promise.all([textBoxes(a.doc,oldPage),textBoxes(b.doc,page)])
        if(!live)return
        if(!l.length||!r.length){setMessage('缺少文字层，请人工对照');return}
        const result=changes(l,r)
        setDiff(result)
        setMessage(result.left.length+result.right.length?'本页文字：旧版 '+result.left.length+' 处 · 新版 '+result.right.length+' 处':'本页文字未见变动')
      }catch(e){if(live)setMessage((e as Error).message.includes('过多')?(e as Error).message:'无法读取本页文字，请人工对照')}
    },280)
    return ()=>{live=false;clearTimeout(timer)}
  },[page,oldPage,paired,mark,pages,oldPages])
  function scroll(e:React.UIEvent){
    const src=e.target as HTMLElement
    if(!src.classList.contains('pdfPages'))return
    const fromOld=!!src.closest('.rv-previous')
    const from=fromOld?oldView.current:view.current,to=fromOld?view.current:oldView.current
    if(!from)return
    const p=from.position()
    positions.current[fromOld?'previous':'current']=p
    window.clearTimeout(saveTimer.current)
    saveTimer.current=window.setTimeout(remember,160)
    if(!sync||!paired)return
    const skip=ignore.current.get(src)
    if(skip&&skip[0]===src.scrollTop&&skip[1]===src.scrollLeft)return
    const dst=area.current?.querySelector<HTMLElement>(fromOld?'.rv-current .pdfPages':'.rv-previous .pdfPages')
    if(!dst||!to)return
    to.go(p.page+(fromOld?offset:-offset),p.offset,p.pan)
    ignore.current.set(dst,[dst.scrollTop,dst.scrollLeft])
  }
  function switchLayout(mode:Layout){
    const source=(before?oldView:view).current?.position()
    if(source&&(sync||mode==='swipe'||!split)){
      const target={...source,page:Math.max(1,source.page+(before?offset:-offset))}
      positions.current[before?'current':'previous']=target
      ;(before?view:oldView).current?.go(target.page,target.offset,target.pan)
    }
    if(mode==='swipe'){setSync(true);setLink(true);setLeft(right);setHold(false)}
    if(mode==='before')setDecision(undefined)
    if(mode==='before'||mode==='after'){setComments(true);setFilm(false)}
    if(mode==='split'&&!split)setFilm(true)
    if(mode==='after')setOldPages(0)
    if(mode==='before')setPages(0)
    setLayout(mode)
  }
  function jump(n:number){
    if(!Number.isInteger(n)||n<1||n>total)return
    if(before)oldView.current?.go(n)
    else{
      view.current?.go(n)
      if(sync)oldView.current?.go(n-offset)
    }
  }
  function locate(){
    const points=[...diff.right,...diff.left]
    if(!points.length)return
    const n=(focus+1)%points.length,old=n>=diff.right.length
    setFocus(n)
    ;(old?oldView:view).current?.go(old?oldPage:page,points[n].y,points[n].x)
    if(swipe)setSplitAt(old?95:5)
  }
  function showSide(){
    setComments(true)
    requestAnimationFrame(()=>side.current?.scrollTo(0,0))
  }
  async function post(fileId:string,body:EditAnnotation){
    if(posting||busy||!valid)return
    setPosting(true);setProblem('')
    const payload=JSON.stringify([fileId,body])
    if(attempt.current.payload!==payload)attempt.current={payload,key:crypto.randomUUID()}
    try{
      const saved=await annotations.edit(fileId,body,attempt.current.key)
      attempt.current.payload=''
      setThreads(list=>list.some(t=>t.id===saved.id)?list.map(t=>t.id===saved.id?saved:t):[saved,...list])
      if('parentId'in body){if('text'in body)setReplies(r=>({...r,[saved.id]:''}))}
      else{setDraft(undefined);setText('');setQuote('')}
      select(saved.id)
    }catch(e){
      setProblem((e as Error).message)
      requestAnimationFrame(()=>document.querySelector('.rv-list [role="alert"]')?.scrollIntoView({block:'nearest'}))
    }
    finally{setPosting(false)}
  }
  const history=<details className="version-log" open={!internal}>
    <summary>{internal?'提交与审核记录':'版本记录'} · {rows.length}</summary>
    {events.map((e,i)=>{
      const version=rows.find(x=>x.id===e.fileId)?.revisionNo
      return <p key={i}>{version?'V'+version+' · ':''}{e.action==='RETURN'?'打回':e.action==='CHECK_PASS'?'核查通过':'复核通过'} · {account(e.userId)}
        <small>{timestamp(e.time)}</small>{e.reason&&<span>{e.reason}</span>}</p>
    })}
    {rows.map(x=><p key={x.id}><b>V{x.revisionNo}</b>　{x.name} · {status(x)}
      <small>{x.submissionMethod==='AUTO'?'自动提交':x.submissionMethod==='MANUAL'?'手动提交':'更新'}于 {timestamp(x.submittedAt||x.updatedAt)}{x.autoSubmitSelected&&x.state==='SAVED'?' · 到期提交此版':''}</small>
      {!internal&&x.reviewedAt&&<small>{account(x.reviewedBy||'审核员')} · {x.reviewStatus==='RETURNED'?'打回':'审核'}于 {timestamp(x.reviewedAt)}</small>}
      {!internal&&x.reviewComment&&<span>{x.reviewComment}</span>}</p>)}
  </details>
  function choose(t:Annotation){
    select(t.id)
    requestAnimationFrame(()=>document.getElementById('thread-'+t.id)?.scrollIntoView({block:'nearest'}))
    if(!internal||!canDownload)return
    const previous=t.fileId===old?.id
    if(!previous&&t.fileId!==file.id)return
    if(!split&&previous!==before)switchLayout(previous?'before':'after')
    const anchor={page:t.page,offset:t.y??0,pan:t.x??0}
    positions.current[previous?'previous':'current']=anchor
    ;(previous?oldView:view).current?.go(anchor.page,anchor.offset,anchor.pan)
    if(sync&&split){
      const target=anchor.page+(previous?offset:-offset)
      ;(previous?view:oldView).current?.go(target,anchor.offset,anchor.pan)
    }
    if(swipe)setSplitAt(previous?95:5)
    requestAnimationFrame(()=>area.current?.querySelector<HTMLElement>('.rv-pin.rv-chosen')?.scrollIntoView({block:'nearest',inline:'nearest'}))
  }
  const currentThread=threads.find(t=>t.id===selected)
  const readCount=threads.filter(t=>read.includes(t.id)).length
  const threadList=<div className="rv-list">
    {problem&&<p role="alert">{problem}</p>}
    {currentThread&&internal&&<div className="rv-thread-controls">
      <span>{readCount} / {threads.length} 已读</span>
      <button title="仅记录阅读进度" aria-pressed={read.includes(selected)}
        onClick={()=>setRead(read.includes(selected)?read.filter(id=>id!==selected):[...read,selected])}>
        {read.includes(selected)?'已读此条':'标为已读'}
      </button>
      {threads.length>1&&<button onClick={()=>choose(threads[(threads.indexOf(currentThread)+1)%threads.length])}>下一条 ›</button>}
    </div>}
    {threads.map((t,i)=>{
      const active=t.id===selected
      const value=replies[t.id]||''
      return <article id={'thread-'+t.id} key={t.id} className={'rv-card'+(active?' rv-selected':'')}
        onClick={e=>{if(!(e.target as HTMLElement).closest('button,textarea'))choose(t)}}>
        {author(t,t.fileId===file.id?'本轮批注':t.fileId===file.returnOfFileId?'上轮打回意见':'历史批注')}
        <button className="rv-quote" title={timestamp(t.time)} onClick={()=>choose(t)}>
          {String(i+1).padStart(2,'0')}　V{t.revisionNo} · 第 {t.page} 页 {t.quote&&' · '+t.quote}</button>
        <p>{t.text}</p>
        {t.replies.map(r=><div key={r.id}>{author(r,timestamp(r.time))}<p>{r.text}</p></div>)}
        {active&&!t.resolved&&<textarea aria-label="回复批注" rows={2} placeholder="回复这条意见…" maxLength={1000}
          value={value} onChange={e=>setReplies({...replies,[t.id]:e.target.value})}/>}
        <div className="rv-actions">
          {t.resolved&&<span>已处理</span>}
          {internal&&<button disabled={posting||busy||!valid} onClick={()=>post(t.fileId,{parentId:t.id,resolved:!t.resolved})}>{t.resolved?'撤销处理':'标为已处理'}</button>}
          {!t.resolved&&(active?<button className="rv-primary" disabled={posting||busy||!valid||!value.trim()} onClick={()=>post(t.fileId,{parentId:t.id,text:value.trim()})}>回复</button>:<button onClick={()=>choose(t)}>回复</button>)}
        </div>
      </article>
    })}
  </div>
  if(!valid)return <div className="rv-external-log">
    {loading?<p role="status">正在核对文件版本…</p>:<p role="alert">{error||(stale?'这份文件已更新，请关闭后重新打开最新版本。':'当前版本已不在待审核清单中，请返回项目查看。')}</p>}
  </div>
  if(!internal)return <div className="rv-external-log">{history}{error&&<p role="alert">{error}</p>}
    {threads.length>0&&<h3>打回批注 · {threads.length}</h3>}{threadList}</div>

  function zoom(n:number,isOld=false){
    const value=Math.min(250,Math.max(50,n))
    if(link||isOld)setLeft(value)
    if(link||!isOld)setRight(value)
  }
  function fitWidth(){
    const lane=area.current?.querySelector<HTMLElement>('.pdfPages')
    const value=!split&&hasPdf&&lane?Math.min(250,Math.max(100,Math.floor(100*(lane.clientWidth-32)/810))):100
    setLeft(value);setRight(value)
  }
  function align(n:number){
    if(n<1||n>oldPages)return
    const p=view.current?.position()
    setOffset(page-n)
    oldView.current?.go(n,p?.offset,p?.pan)
    const dst=area.current?.querySelector<HTMLElement>('.rv-previous .pdfPages')
    if(dst)ignore.current.set(dst,[dst.scrollTop,dst.scrollLeft])
  }
  function overlay(x:FileRow,isOld:boolean,n:number,doc?:PageControl['doc']){
    const highlights=isOld?diff.left:diff.right
    return <>
      {mark&&paired&&n===(isOld?oldPage:page)&&highlights.map((box,i)=><i key={i} title={box.text}
        className={'rv-change '+(isOld?'rv-before':'')+(focus===i+(isOld?diff.right.length:0)?' rv-hit':'')}
        style={{left:box.x*100+'%',top:box.y*100+'%',width:box.width*100+'%',height:box.height*100+'%'}}/>)}
      {comments&&<ReviewNotes page={n} fileId={x.id} doc={doc} threads={threads} selected={selected}
        draft={isOld?undefined:draft} pick={(point,excerpt)=>{
          setDraft(point)
          if(!quote||quote===pickedQuote.current)setQuote(excerpt||'')
          pickedQuote.current=excerpt||''
        }} choose={t=>{
          select(t.id)
          requestAnimationFrame(()=>document.getElementById('thread-'+t.id)?.scrollIntoView({block:'nearest'}))
        }}/>}
    </>
  }
  const pane=(x:FileRow,isOld:boolean)=>{
    const z=isOld?left:right
    return <div key={x.id} className={'review-pane '+(isOld?'rv-previous':'rv-current')}>
      {split&&<div className="rv-pane-header">
        <strong>V{x.revisionNo}</strong><span title={label(x)}>{isOld?'上次打回':'本次提交'}</span>
        <div className="rv-flex"/>
        {isOld&&!link&&<><button aria-label="缩小旧版" onClick={()=>zoom(z-10,true)}>−</button>{z}%<button aria-label="放大旧版" onClick={()=>zoom(z+10,true)}>＋</button></>}
        {x.contentType==='application/pdf'&&(isOld&&paired?<><button title="旧版向前对齐一页" disabled={oldPage<=1} onClick={()=>align(oldPage-1)}>‹</button>
          <span>第 {oldPage} 页</span><button title="旧版向后对齐一页" disabled={oldPage>=oldPages} onClick={()=>align(oldPage+1)}>›</button></>:<span>第 {isOld?oldPage:page} 页</span>)}
      </div>}
      <div className="reading-paper">{!canDownload?<p>当前账号没有预览权限。</p>:viewable(x)?<Preview film={isOld===before&&thumbs} file={x} zoom={z} onZoom={n=>zoom(n,isOld)} onPages={isOld?setOldPages:setPages}
        desk={{control:isOld?oldView:view,onPage:isOld?setOldPage:setPage,overlay:(n,doc)=>overlay(x,isOld,n,doc),
          initial:isOld?positions.current.previous:positions.current.current,maxWidth:split?undefined:810,
          filmLabel:isOld?'上次打回':'本次提交'}}/>:
          <p>此格式不支持在线预览。{!isOld&&<button onClick={()=>download(file)}>下载核查</button>}</p>}</div>
    </div>
  }
  const folder=visible.relativePath?.split('/').slice(0,-1).join(' / ')
  const back=decision==='back'
  return <section className={'reader review rv-desk'+(split?' rv-split':' rv-single')}>
    <header className="rv-head">
      <strong>Docflow</strong><i/><span title={projectName}>{projectName}</span> /
      {folder&&<><span title={folder}>{folder}</span> /</>}
      <b>{visible.name.split('.').pop()?.toUpperCase()}</b>
      <strong title={visible.name}>{visible.name}</strong>
      <div className="rv-flex"/><span>{before?'上次打回原件':status(file)}</span><i/>
      {paired&&<button aria-pressed={mark} title="只比较当前两页的可提取文字，不识别扫描图片及版式变动" onClick={()=>setMark(!mark)}><Icon name="mark"/>标记变动</button>}
      {before?<button className="rv-primary" onClick={()=>switchLayout('after')}>返回本次提交</button>:<>
        <button disabled={!canReturn||busy||stale||posting} title={canReturn?'打回修改':'仅当前阶段开窗可打回'} onClick={()=>beginDecision('back')}>打回</button>
        {!approved&&<button className="rv-primary" disabled={busy||stale||posting} onClick={()=>beginDecision('pass')}>{title}通过</button>}
      </>}
      {onTransfers&&<button disabled={busy||posting} title="转到传输中心，保留阅读位置" aria-label="转到传输中心" onClick={onTransfers}><Icon name="transfer"/></button>}
      <button disabled={busy||posting} aria-label="关闭审核" onClick={onExit}><Icon name="close"/></button>
    </header>
    <div className="rv-tools">
      {!split&&<>
        {old&&<><button aria-pressed={before} onClick={()=>switchLayout('before')}>V{old.revisionNo}　上轮打回</button><span>→</span></>}
        <button aria-pressed={!before} title={label(file)} onClick={()=>switchLayout('after')}>V{file.revisionNo}　本次提交</button>
        {old&&<button onClick={()=>switchLayout('split')}>双页对照</button>}
        <div className="rv-flex"/>
      </>}
      {hasPdf&&<>
        <button aria-label="缩略图" title="缩略图" aria-pressed={film} onClick={()=>setFilm(!film)}><Icon name="rail"/></button><i/>
        <button aria-label="上一页" disabled={activePage<=1} onClick={()=>jump(activePage-1)}><Icon name="up"/></button>
        <form onSubmit={e=>{e.preventDefault();jump(Number(new FormData(e.currentTarget).get('page')))}}><input key={activePage} type="number" aria-label="跳到页码" defaultValue={activePage} name="page" min={1} max={total} required disabled={!total} onBlur={e=>{e.currentTarget.value=String(activePage)}}/> / {total||'…'}</form>
        <button aria-label="下一页" disabled={activePage>=total} onClick={()=>jump(activePage+1)}><Icon name="down"/></button>
      </>}
      {split&&<>
        <button onClick={()=>switchLayout('after')}>批注审阅</button>
        {paired&&<button aria-pressed={swipe} onClick={()=>switchLayout(swipe?'split':'swipe')}>{swipe?'并排':'叠看'}</button>}
        <div className="rv-flex"/>
      </>}
      {canDownload&&viewable(visible)&&<>
        <button aria-label="缩小" disabled={zoomLevel<=50} onClick={()=>zoom(zoomLevel-10,before)}><Icon name="minus"/></button>
        <button className="rv-percent" title="重置缩放" onClick={()=>zoom(100,before)}>{zoomLevel}%</button>
        <button aria-label="放大" disabled={zoomLevel>=250} onClick={()=>zoom(zoomLevel+10,before)}><Icon name="plus"/></button>
        <button aria-label="适应宽度" title="适应宽度" onClick={fitWidth}><Icon name="fit"/></button>
      </>}
      {paired&&!swipe&&<><i/><button aria-pressed={sync} onClick={()=>{setSync(!sync);if(!sync)align(page-offset)}}><Icon name="link"/>同步滚动</button>
        <button aria-pressed={link} onClick={()=>{setLink(!link);if(!link)setLeft(right)}}>同步缩放</button></>}
      <div className="rv-flex"/>
      {paired&&<button title="依次定位当前两页的文字差异" disabled={!diff.left.length&&!diff.right.length} onClick={locate}><Icon name="locate"/>定位变动</button>}
      <button aria-pressed={comments} onClick={()=>setComments(!comments)}><Icon name="talk"/>批注 {threads.length}</button>
    </div>
    {error&&<p role="alert">{error}</p>}
    {file.returnOfFileId&&!old&&<p role="alert">未找到上次打回的提交件，仅展示本次提交。</p>}
    <div className={'reading-area'+(thumbs?' with-film':'')} ref={area} onScrollCapture={scroll}>
      <div className={'rv-sheets'+(swipe?' rv-swipe':'')} style={{'--divider':(hold?100:splitAt)+'%'} as React.CSSProperties}>
        {(split||before)&&pane(old,true)}{!before&&pane(file,false)}
        {swipe&&<div className="rv-divider">
          <input type="range" aria-label="拖动比较两版，向右显示上次打回原件" min={0} max={100} value={hold?100:splitAt} onChange={e=>setSplitAt(+e.target.value)}/>
          <span aria-hidden="true">↔</span>
        </div>}
      </div>
      <aside hidden={!comments} className="rv-side" ref={side}>
        <div className="rv-row"><h3>{title}批注</h3><span>{pending} 条待处理</span></div>
        {decision&&<div key={decision} className="rv-card rv-decision">
          <strong>{back?'打回修改':'确认'+title+'通过'} · V{file.revisionNo}</strong>
          {file.bytesChanged===false&&<p className="rv-warning">与上次打回版本字节一致，请核对打回意见。</p>}
          {!back&&!!pending&&<p>还有 {pending} 条待处理批注。</p>}
          {back&&approved&&<p>打回后这份已通过底稿将重新进入修改流程。</p>}
          {(text.trim()||Object.values(replies).some(r=>r.trim()))&&<p className="rv-warning">有未发送的批注或回复，确认后将不会保存。</p>}
          <textarea autoFocus rows={3} disabled={busy} aria-label="审核意见" placeholder={back?'打回原因必填':'通过意见选填'} maxLength={200} value={note} onChange={e=>{
            const value=e.target.value
            setNote(value)
            if(value)drafts.set(draftKey+decision,value)
            else drafts.delete(draftKey+decision)
          }}/>
          {hasFollowing?<label><input type="checkbox" checked={next} onChange={e=>setNext(e.target.checked)}/>处理后打开下一份</label>:<small>当前列表没有其他待核对文件，处理后将返回列表。</small>}
          <div className="rv-actions"><button disabled={busy} onClick={()=>{drafts.delete(draftKey+decision);setDecision(undefined)}}>取消</button>
            <button className="rv-primary" disabled={busy||posting||stale||(back&&(!canReturn||!note.trim()))} onClick={()=>void confirmDecision()}>{back?'确认打回并生成草稿':'确认通过'}</button></div>
        </div>}
        {file.returnReason&&<blockquote>上次打回 · {file.returnReason}</blockquote>}
        {file.reviewComment&&<p>{file.reviewComment}</p>}
        {draft?<div className="rv-card">
          <strong>V{file.revisionNo} · 第 {draft.page} 页</strong>
          {canDownload&&viewable(file)&&<span>　{draft.x!=null?'已定位':'点击页面定位'}</span>}
          <input aria-label="引用原文" placeholder="引用原文或小节名称（选填）" maxLength={500} value={quote} onChange={e=>setQuote(e.target.value)}/>
          <textarea autoFocus rows={3} aria-label="批注内容" placeholder="填写批注意见…" maxLength={1000} value={text} onChange={e=>setText(e.target.value)}/>
          <div className="rv-actions"><button disabled={posting} onClick={()=>{setDraft(undefined);setText('');setQuote('')}}>取消</button>
            <button className="rv-primary" disabled={!text.trim()||posting||stale} onClick={()=>post(file.id,{...draft,text:text.trim(),quote:quote.trim()||undefined})}>保存批注</button></div>
        </div>:<button className="rv-add" disabled={stale||busy||posting} onClick={()=>{
          if(before||swipe)switchLayout('after')
          setDraft({page:before?Math.max(1,oldPage+offset):page})
        }}><Icon name="plus"/>添加批注</button>}
        {threadList}{history}
      </aside>
    </div>
    <footer className="rv-foot">
      {swipe?<button onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);setHold(true)}}
        onLostPointerCapture={()=>setHold(false)} onBlur={()=>setHold(false)}
        onKeyDown={e=>{if(e.key===' '||e.key==='Enter')setHold(true)}} onKeyUp={()=>setHold(false)}>按住看 V{old.revisionNo}</button>:
        split?'双页对照':before?'上次打回原件':'本次提交'}
      {paired&&<><span>·</span><button title="重置页码偏移" onClick={()=>align(page)}>页码偏移 {offset>0?'+':''}{offset}</button>
        {oldPages!==pages&&<span>页数 {oldPages} → {pages}</span>}<span>{message}</span></>}
      <div className="rv-flex"/>
      {old&&<>上次打回 V{old.revisionNo}　→　</>}本次提交 V{file.revisionNo}
      {file.bytesChanged!=null&&<><i/><span className={file.bytesChanged?'':'rv-warning'}>{file.bytesChanged?'文件字节已变':'文件字节未变'}</span></>}
      {!before&&<button disabled={check==='复验中…'} title={check||'复验 SHA-256'} onClick={async()=>{setCheck('复验中…');try{const r=await api.verify(file.id);setCheck(r.sha256===file.sha256?'摘要一致':'摘要不一致')}catch(e){setCheck((e as Error).message)}}}>{check||'复验 SHA-256'}</button>}
    </footer>
  </section>
}
