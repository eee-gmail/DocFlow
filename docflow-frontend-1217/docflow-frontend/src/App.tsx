import {Mode,Volumes,Glyph,FileMark,SearchBox,categories,directory,shortTime} from './Desk'
import {account,organization,present,editValues} from './demoLabels'
import { windowState,staleSelection } from './lib/workbench'
import { Slot, Checklist, Dock } from './ArchiveTools'
import {Review,matches,status,reviewPage} from './Review'
import { Reader } from './Reader'
import { AuditTrail, FileInspector, TransferConsole } from './Instruments'
import { useMemo, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { api, ApiError } from './services/api'
import { fileVersion, phaseName, timestamp, type FileRow, type LogPage, type Project, type User } from './services/contract'
import { defaultChunkMiB, uploadConcurrency, useTransfers } from './hooks/useTransfers'
import { supportsBatchSave, useDownload } from './hooks/useDownload'
import { formatBytes } from './lib/format'
import { parseBeijingTime } from './lib/beijingTime'
import { SelectAll } from './SelectAll'
import { TransferList } from './TransferList'
import { WorkDial, ProjectShelf, ArchiveMark } from './ProjectShelf'
import { DownloadList } from './DownloadList'
import { BeijingTimeInput } from './BeijingTimeInput'
import { FileTableRows } from './FileTableRows'

const errorText = (e: unknown) => e instanceof ApiError ? e.message + (e.requestId ? `（请求编号 ${e.requestId}）` : '') : e instanceof Error ? e.message : String(e)
const prepareReader=()=>{void import('pdfjs-dist').catch(()=>{})}
const previewable = (f: FileRow) => ['application/pdf','image/jpeg','image/png'].includes(f.contentType)
const auditNames: Record<string,string> = {ANNOTATE:'添加批注',ANNOTATION_REPLY:'回复批注',ANNOTATION_RESOLVE:'解决批注',ANNOTATION_REOPEN:'重新打开批注',LOGIN:'登录',LOGOUT:'退出',UPLOAD_START:'开始上传',UPLOAD_COMPLETE:'上传完成',
  UPLOAD_CANCEL:'取消上传',UPLOAD_PAUSE:'暂停上传',UPLOAD_RESUME:'继续上传',UPLOAD_RESELECT:'重选原文件',UPLOAD_RETRY:'重试上传',UPLOAD_RESTORED:'刷新恢复',UPLOAD_FAILED:'上传异常',UPLOAD_LOCAL_CANCEL:'本地取消上传',DOWNLOAD_PAUSE:'暂停下载',DOWNLOAD_RESUME:'继续下载',DOWNLOAD_CANCEL:'取消下载',DOWNLOAD_FAILED:'下载异常',DOWNLOAD_VERIFIED:'下载校验完成',FILE_DUPLICATE:'重复文件',FILE_CONFLICT:'操作冲突',RETURN:'打回',REPLACE:'替换',DELETE:'删除',SUBMIT:'提交',AUTO_SUBMIT:'自动提交',DOWNLOAD:'下载',
  CHECK_PASS:'核查通过',RECHECK_PASS:'复核通过',VERIFY:'文件复验',SELECT_VERSION:'指定到期版本',GRANT:'延长上传窗口',PROJECT_CREATE:'创建项目',PROJECT_EDIT:'编辑项目',PHASE_ADVANCE:'进入注册阶段'}
type Dialog = { kind:'create'|'edit'|'phase'|'grant'|'return'|'submit'|'delete'|'preview'|'review'; file?: FileRow; project?: Project; selection?: FileRow[] }

function BrandIcon(){return <span className="brand-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="4" y="3" width="12" height="15" rx="2.4"/><rect x="8" y="6" width="12" height="15" rx="2.4" fill="var(--paper)"/></svg></span>}

function Modal({title,onClose,children,drawer=false}: {title:string;onClose:()=>void;children:ReactNode;drawer?:boolean}) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{ const dialog=ref.current; dialog?.showModal(); return ()=>dialog?.close() },[])
  return <dialog aria-label={title} ref={ref} className={drawer?'df-drawer':undefined} onCancel={e=>{e.preventDefault();onClose()}}
    onClick={e=>{if(drawer&&e.target===e.currentTarget&&e.clientX<e.currentTarget.getBoundingClientRect().left)onClose()}}>
    {!drawer&&<header className="modal-title"><h2>{title}</h2><button aria-label="关闭弹窗" className="plain" onClick={onClose}>关闭</button></header>}
    {children}
  </dialog>
}
function Login({onLogin}: {onLogin:(u:User)=>void}) {
  const [busy,setBusy]=useState(false), [error,setError]=useState('')
  const login=async (e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault()
    const values=new FormData(e.currentTarget)
    setBusy(true);setError('')
    try { onLogin(await api.login(String(values.get('username')),String(values.get('password')))) }
    catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  return <main className="login">
    <Mode/><ArchiveMark /><section className="login-card">
      <div className="wordmark"><BrandIcon/> Docflow·底稿智传</div>
      <h1>登录工作台</h1>
      <form className="form-stack" onSubmit={login}>
        <label>账号<input name="username" autoComplete="username" required autoFocus /></label>
        <label>密码<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? '正在登录…' : '登录'}</button>
      </form>
    </section>
  </main>
}
function Audit({projects}: {projects:Project[]}) {
  const [filter,setFilter]=useState(new URLSearchParams()), [page,setPage]=useState(1), [data,setData]=useState<LogPage>(), [error,setError]=useState('')
  const [rangeEnd,endTime]=useState('')
  const [timeline,setTimeline]=useState(true)
  const [filterError,setFilterError]=useState('')
  useEffect(()=>{
    let current=true
    setError('');setData(undefined)
    const query=new URLSearchParams(filter);query.set('page',String(page))
    void api.logs(query).then(value=>{if(current)setData(value)}).catch(e=>{if(current)setError(errorText(e))})
    return ()=>{current=false}
  },[filter,page])
  return <section className="panel">
    <form className="audit-filter" onSubmit={e=>{
      e.preventDefault()
      const next=new URLSearchParams()
      try {
        for(const [k,v] of new FormData(e.currentTarget)) {
          const value = String(v).trim()
          if (value) next.set(k,k==='from' || k==='to' ? parseBeijingTime(value,k==='from' ? '开始时间' : '结束时间') : value)
        }
        const from=next.get('from'), to=next.get('to')
        if (from && to && Date.parse(from) >= Date.parse(to)) throw new Error('结束时间须晚于开始时间')
        setFilterError('');setPage(1);setFilter(next)
      } catch (error) { setFilterError(errorText(error)) }
    }}>
      <label>项目<select name="projectId"><option value="">全部</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>用户 ID 前缀<input name="userId" placeholder="例如 u-a"/></label>
      <label>操作<select name="action"><option value="">全部</option>{Object.entries(auditNames).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <BeijingTimeInput name="from" change={v=>endTime(v)} label="开始（北京时间）" />
      <BeijingTimeInput name="to" value={rangeEnd} change={endTime} label="结束（北京时间，不含）" />
      <button className="primary">查询</button><button type="button" onClick={()=>setTimeline(!timeline)}>{timeline?"查看表格":"查看时间线"}</button>
    </form>
    {filterError && <p className="inline-error" role="alert">{filterError}</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {!data && !error && <p role="status" className="empty">正在加载日志…</p>}
    {data && <>{!data.items.length ? <p className="empty">没有符合条件的日志</p> : timeline ? <AuditTrail data={data} projects={projects} names={auditNames}/> : <div className="table-scroll"><table><thead><tr><th>操作时间</th><th>用户 / 机构</th><th>操作</th><th>项目 / 文件</th><th>结果</th><th>来源 IP</th><th>追踪号</th></tr></thead>
      <tbody>{data.items.map(row=><tr key={row.id}>
        <td>{timestamp(row.time)}</td><td>{account(row.actor)}<small>{row.organizationId ? organization(row.organizationId) : row.role}</small></td><td>{auditNames[row.action] || row.action}</td>
        <td>{projects.find(p=>p.id===row.projectId)?.name || row.projectId || '—'}{row.fileId && <small title={row.fileId}>{row.fileId.slice(0,8)}</small>}</td>
        <td>{row.result==='SUCCESS'?'成功':'失败'}</td><td>{row.ip || '—'}</td><td><code title={row.requestId}>{row.requestId.slice(0,8)}</code></td>
      </tr>)}</tbody></table></div>}
      <div className="paginate"><span>共 {data.total} 条 · 第 {page} 页</span><button disabled={page===1} onClick={()=>setPage(page-1)}>上一页</button><button disabled={page*data.pageSize>=data.total} onClick={()=>setPage(page+1)}>下一页</button></div>
    </>}
  </section>
}

function Workspace({user,onLogout}: {user:User;onLogout:()=>void}) {
  const internal=user.role==='INTERNAL'
  const [page,setPage]=useState<'projects'|'detail'|'transfers'|'audit'>('projects')
  const [rawProjects,setProjects]=useState<Project[]>([])
  const [rawProject,setProject]=useState<Project>()
  const projects=useMemo(()=>rawProjects.map(present),[rawProjects])
  const project=useMemo(()=>rawProject && present(rawProject),[rawProject])
  const [inspect,setInspect]=useState('')
  const canDownload=internal && !!project?.canDownload
  const lastLibrary=useRef<'projects'|'detail'>('projects')
  const scrollPositions=useRef({projects:0,detail:0,transfers:0,audit:0})
  const navigation=useRef(0)
  const [files,setFiles]=useState<FileRow[]>([]), [selected,setSelected]=useState<string[]>([])
  const [dialog,setDialog]=useState<Dialog>(), [busy,setBusy]=useState(false), [loading,setLoading]=useState(true)
  const [dialogError,setDialogError]=useState(''), [error,setError]=useState(''), [toast,setToast]=useState('')
  const [shelf,setShelf]=useState(false)
  const [windowFilter,setWindowFilter] = useState('全部')
  const [query,setQuery]=useState(''), [fileQuery,setFileQuery]=useState('')
  const shownProjects = projects.filter(item => {
    const state=windowState(item)
    const status=state==='即将截止'?'开放':state
    return (windowFilter === '全部' || status === windowFilter) &&
      [item.name,item.code,item.issuer].some(value => value.toLowerCase().includes(query.trim().toLowerCase()))
  })

  const [fileStatus,setFileStatus]=useState('all'), [groupFolders,setGroupFolders]=useState(true)
  const [chunkMiB,setChunkMiB]=useState(defaultChunkMiB), [concurrency,setConcurrency]=useState(uploadConcurrency)
  const focusProject=useRef(''), requestSeq=useRef(0), toastTimer=useRef<number>(0), replacementInput=useRef<HTMLInputElement>(null)
  const replace=useRef<FileRow | undefined>(undefined)
  const viewKey = 'docflow.last-view.' + user.id
  const viewTouched = useRef(false)
  const saveView = (view: string) => {
    viewTouched.current = true
    try { sessionStorage.setItem(viewKey, view) } catch { /* browser storage may be unavailable */ }
  }
  const notify=(s:string)=>{window.clearTimeout(toastTimer.current);setToast(s);toastTimer.current=window.setTimeout(()=>setToast(''),5500)}
  const [notes,setNotes]=useState<Record<string,string>>({})
  const [news,setNews]=useState<import('./services/api').Notice[]>([])
  useEffect(()=>{
    const warn=()=>notify('部分客户端操作日志未送达')
    window.addEventListener('audit-missed',warn)
    let live=true
    const read=async()=>{if(internal)return
      try{const data=await api.notices()
        if(live)setNews(data.filter(n=>!localStorage.getItem('notice:'+user.id+':'+n.id)))
      }catch{if(live)setError('项目提醒暂不可用，请刷新或联系管理员')}}
    void read();const timer=setInterval(read,15000)
    return ()=>{live=false;clearInterval(timer);window.removeEventListener('audit-missed',warn)}
  },[internal,user.id])
  const refreshProjects=async()=>setProjects(await api.projects())
  const refreshDetail=async(id:string)=>{
    const seq=++requestSeq.current
    try {
      const [p,f]=await Promise.all([api.project(id),api.files(id)])
      if (focusProject.current===id && seq===requestSeq.current) {setProject(p);setFiles(f);setError('');setSelected(old=>old.filter(key=>f.some(file=>file.id===key&&(internal||p.canUpload&&file.phase===p.phase&&file.state==='SAVED'))))}
    } catch (e) {
      if(focusProject.current===id && seq===requestSeq.current){
        setError(errorText(e))
        if(e instanceof ApiError && [403,404].includes(e.status)){
          setFiles([]);setInspect('');setDialog(undefined);setSelected([]);setPanel('')
          setProject(undefined);setPage('projects');focusProject.current=''
          void refreshProjects().catch(()=>setProjects([]))
        }
      }
    }
  }
  const manager=useTransfers(user.id,(id,duplicate)=>{if (focusProject.current===id) void refreshDetail(id);notify(duplicate?'内容相同，已沿用原记录，未新增文件':'文件已保存')},chunkMiB,concurrency)
  const downloader=useDownload(notify,internal ? user.id : undefined)
  useEffect(() => {
    let active = true
    void api.projects().then(list => {
      if (!active) return
      setProjects(list)
      setLoading(false)
      if (viewTouched.current) return
      let view: string | null = null
      try { view = sessionStorage.getItem(viewKey) } catch { /* browser storage may be unavailable */ }
      let recent=''
      try{recent=sessionStorage.getItem(viewKey+'.project')||''}catch{/* optional */}
      const previous=list.find(p=>p.id===(view?.startsWith('project:')?view.slice(8):recent))
      if(view==='transfers'){
        if(previous){setProject(previous);lastLibrary.current='detail'}
        setPage('transfers')
      } else if(view!=='projects' && list.length) {
        const initial=previous || [...list].sort((a,b)=>a.code.localeCompare(b.code,'zh',{numeric:true}))[0]
        openProject(initial)
      }
    }).catch(error => {
      if (active) { setError(errorText(error)); setLoading(false) }
    })
    return () => { active = false; window.clearTimeout(toastTimer.current) }
  }, [])
  const detailId=page==='detail' ? project?.id : undefined
  useEffect(()=>{
    if (!detailId) return
    const timer=window.setInterval(()=>void refreshDetail(detailId),15000)
    return ()=>window.clearInterval(timer)
  },[detailId])
  const go=(next:typeof page)=>{
    const token=++navigation.current
    scrollPositions.current[page]=window.scrollY
    if(page==='projects'||page==='detail')lastLibrary.current=page
    const restore=next==='detail'&&project
    saveView(restore?'project:'+restore.id:next)
    focusProject.current=restore?restore.id:''
    if(restore)void refreshDetail(restore.id)
    setPage(next);setInspect('');setPanel('');setError('');setDialog(undefined)
    if(next==='projects') void refreshProjects().catch(e=>setError(errorText(e)))
    requestAnimationFrame(()=>{if(navigation.current===token)window.scrollTo(0,scrollPositions.current[next])})
  }
  const openProject=(p:Project)=>{
    ++navigation.current
    if(page==='projects')scrollPositions.current.projects=window.scrollY
    lastLibrary.current='detail'
    try{sessionStorage.setItem(viewKey+'.project',p.id)}catch{/* optional */}
    saveView('project:' + p.id)
    setFolder('');setInspect('');setPanel('');setCollapsed(false);setProject(p);setFiles([]);setSelected([]);setFileQuery('');setFileStatus('all');setGroupFolders(false);setError('')
    focusProject.current=p.id;setPage('detail');setLoading(true)
    void refreshDetail(p.id).finally(()=>{if(focusProject.current===p.id||!focusProject.current)setLoading(false)})
    window.scrollTo(0,0)
  }
  const show=(d:Dialog)=>{setDialogError('');setDialog({...d,project,selection:d.kind==='return'?(d.file?[d.file]:returnable):chosen})}
  const organizations=[...new Set(projects.map(p=>p.organizationId))]
  const available=(f:FileRow)=>!!project && project.canUpload && project.phase===f.phase
  const returned=(f:FileRow)=>f.state==='SAVED'&&!!f.returnOfFileId
  const [folder,setFolder]=useState('')

  const [panel,setPanel]=useState<'upload'|'window'|''>('')
  const [collapsed,setCollapsed]=useState(false), [grid,setGrid]=useState(false), [sort,setSort]=useState(0)
  const starKey='docflow.stars.'+user.id
  const [stars,setStars]=useState<Set<string>>(()=>{try{return new Set(JSON.parse(localStorage.getItem(starKey)||'[]'))}catch{return new Set()}})
  const toggleStar=(id:string)=>{
    const next=new Set(stars)
    if(!next.delete(id))next.add(id)
    setStars(next)
    try{localStorage.setItem(starKey,JSON.stringify([...next]))}catch{notify('当前浏览器无法保留星标')}
  }
  const dirs=new Map(categories.map(c=>[c,0]))
  files.forEach(f=>{const d=directory(f);dirs.set(d,(dirs.get(d)||0)+1)})
  const folderNow=dirs.has(folder)?folder:''
  const filter=(key:string,dir='')=>{setFileStatus(key);setFolder(dir);setFileQuery('');setSelected([]);setInspect('')}
  const views=internal?[['all','所有文件'],['pending','待我核对'],['star','我的星标']]:[['all','所有文件'],['SAVED','已保存'],['returned','已打回'],['SUBMITTED','已提交'],['star','我的星标']]
  const visible=files.filter(f=>(!folderNow||directory(f)===folderNow)&&(fileStatus==='star'?stars.has(f.id):matches(f,fileStatus))&&
    [f.name,f.relativePath,'V'+f.revisionNo].some(v=>v?.toLowerCase().includes(fileQuery.trim().toLowerCase())))
    .sort((a,b)=>sort===1?a.name.localeCompare(b.name,'zh'):sort===2?b.size-a.size:Date.parse(b.updatedAt)-Date.parse(a.updatedAt))
  const selectable = visible.filter(file => internal ? canDownload || file.state==='SUBMITTED' : available(file) && file.state === 'SAVED')
  const selection = new Set(selected)
  const selectableIds = selectable.map(file => file.id)
  const selectableSet = new Set(selectableIds)
  const chosen = selectable.filter(file => selection.has(file.id))
  const repeated=new Set(chosen.map(x=>x.logicalFileId||x.id)).size<chosen.length
  const counts=new Map<string,number>()
  for(const x of files)counts.set(x.logicalFileId,(counts.get(x.logicalFileId)||0)+1)
  const returnable=chosen.filter(f=>f.phase===project?.phase&&f.state==='SUBMITTED')
  const returnButton=(file?:FileRow)=>{
    if(!internal||!project||(file ? file.phase!==project.phase||file.state!=='SUBMITTED' : !returnable.length))return null
    const state=windowState(project)
    if(state==='未开始')return <span className="muted">开窗后可打回</span>
    if(state==='已截止')return <button onClick={()=>show({kind:'grant'})}>打回前请先延期</button>
    return <button className="danger" disabled={!file&&returnable.length>100} onClick={()=>show({kind:'return',file})}>
      {file?'打回':'打回（'+returnable.length+'）'}</button>
  }
  const select=(ids:string[],checked:boolean)=>setSelected(old=>checked ? [...new Set([...old,...ids])] : old.filter(id=>!ids.includes(id)))
  const addFiles=(list:FileList|File[], target?:FileRow)=>{if(project?.canUpload && list.length)manager.add(project.id,list,target&&fileVersion(target))}
  const stale=dialog?.kind==='return' ? (!project || project.id!==dialog.project?.id || project.phase!==dialog.project.phase ||
    ['已截止','未开始'].includes(windowState(project)) || !dialog.selection?.length ||
    dialog.selection.some(old=>!files.some(f=>f.id===old.id&&f.phase===project.phase&&f.version===old.version&&f.state==='SUBMITTED'))) :
    dialog?.kind==='submit'&&staleSelection(project,dialog.project,files,dialog.selection||[])
  const submitDialog=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault()
    if(busy || !dialog || stale) return
    setBusy(true);setDialogError('')
    const values=new FormData(e.currentTarget)
    const val=(name:string)=>String(values.get(name)||'').trim()
    const snapshot=dialog.project
    try {
      switch(dialog.kind) {
        case 'create': {
          const p=await api.create({code:val('code'),name:val('name'),issuer:val('issuer'),organizationId:val('organizationId'),acceptedAt:parseBeijingTime(val('acceptedAt'),'受理时间')})
          openProject(p); break
        }
        case 'edit': if(snapshot && rawProject?.id===snapshot.id) await api.edit(snapshot.id,editValues({...rawProject,version:snapshot.version},val('name'),val('issuer'))); break
        case 'phase': if(snapshot) await api.advance(snapshot.id,parseBeijingTime(val('registrationAt'),'注册批文时间'),snapshot.version); break
        case 'return':
          if (!snapshot || !val('reason')) throw new Error('请填写打回原因')
          await api.returnFiles(snapshot.id,snapshot.phase,(dialog.selection||[]).map(fileVersion),val('reason'))
          filter('returned');break
        case 'grant': if(snapshot) await api.grant(snapshot.id,parseBeijingTime(val('until'),'新截止时间'),val('reason')); break
        case 'submit': if(snapshot) await api.submit(snapshot.id,(dialog.selection || []).map(fileVersion)); setSelected([]); break
        case 'delete': {
          const targets = dialog.file ? [dialog.file] : dialog.selection || []
          const deleted: string[] = []
          const failures: string[] = []
          for (const file of targets) {
            try { await api.remove(fileVersion(file)); deleted.push(file.id) }
            catch (error) { failures.push(`${file.name}：${errorText(error)}`) }
          }
          select(deleted,false)
          if (snapshot) await refreshDetail(snapshot.id)
          setDialog(undefined)
          notify(failures.length ? `已删除 ${deleted.length} 份，${failures.length} 份未删除。${failures[0]}` : `已删除 ${deleted.length} 份`)
          return
        }
      }
      setDialog(undefined);notify('操作成功')
      void refreshProjects().catch(e=>setError(errorText(e)))
      if(project && dialog.kind!=='create') void refreshDetail(project.id)
    } catch (e) {
      setDialogError(errorText(e))
      if(project && e instanceof ApiError && [403,409,412].includes(e.status)) void refreshDetail(project.id)
    } finally {setBusy(false)}
  }
  const transferCount = internal ? downloader.tasks.filter(t=>['queued','preparing','downloading','verifying','paused','error','ready'].includes(t.status)).length
    : manager.queue.filter(t=>t.status!=='done').length
  const isLibrary=page==='projects'||page==='detail'
  const here=page==='detail'&&project
  const reviewing=(list:FileRow[])=>list.find(f=>status(f)==='待复核')||list.find(f=>status(f)==='待核查')
  const bookmarkKey=(id:string)=>viewKey+'.review.'+id
  const [bookmarks,setBookmarks]=useState<Record<string,string>>({})
  const [reviewPosition,setReviewPage]=useState<number>()
  const activeReview=dialog?.kind==='review'?dialog.file:undefined
  useEffect(()=>{
    if(!internal || !activeReview)return
    const {projectId,id,version}=activeReview
    const mark=id+'@'+version
    setBookmarks(prev=>({...prev,[projectId]:mark}))
    try{sessionStorage.setItem(bookmarkKey(projectId),mark)}catch{/* optional */}
    setReviewPage(reviewPage(user.id,activeReview))
  },[activeReview,internal])
  const lastReview=(id:string,list:FileRow[])=>{
    let mark=bookmarks[id]
    if(!mark)try{mark=sessionStorage.getItem(bookmarkKey(id))||''}catch{/* optional */}
    return list.find(f=>f.state==='SUBMITTED' && f.id+'@'+f.version===mark)
  }
  const target=here&&(lastReview(here.id,files)||reviewing(files))
  const targetPage=target && (target.id===activeReview?.id?reviewPosition:reviewPage(user.id,target))
  const [finding,setFinding]=useState(false)
  const jump=async()=>{
    if(finding)return
    const seq=++navigation.current
    setFinding(true)
    try{
      const ordered=project?[project,...projects.filter(p=>p.id!==project.id)]:projects
      for(const p of ordered){
        const list=await api.files(p.id)
        if(seq!==navigation.current)return
        const f=lastReview(p.id,list)||reviewing(list)
        if(!f)continue
        const fresh=await api.project(p.id)
        if(seq!==navigation.current)return
        if(project?.id!==p.id)openProject(fresh)
        else if(!here)go('detail')
        setProject(fresh);setFiles(list);setInspect('');setDialogError('')
        setDialog({kind:'review',file:f,project:fresh})
        return
      }
      notify('暂无待核对的已提交文件')
    }catch(e){if(seq===navigation.current)notify(errorText(e))}
    finally{setFinding(false)}
  }
  const stateText=(f:FileRow)=>returned(f)?'已打回':internal?(f.state==='SAVED'?'未提交':status(f)):f.reviewStatus==='APPROVED'?'审核通过':f.state==='SUBMITTED'?'已提交':'已保存'
  const current=visible.find(f=>f.id===inspect)
  const loggedOut=()=>void api.logout().then(onLogout).catch(e=>notify(errorText(e)))
  const dialogTitle=dialog && {create:'创建项目',edit:'编辑项目',phase:'进入注册阶段',grant:'延长上传窗口',return:'确认打回',submit:'底稿提交核对单',delete:'删除草稿',review:dialog.file?.name,preview:dialog.file?.name}[dialog.kind]
  const downloadFile = (file: FileRow) => {if(canDownload)downloader.start(file)}
  const zipFiles = () => { downloader.zip(chosen); go('transfers') }
  return <div className="workspace studio">
    <aside className="sidebar">
      <button className="df-logo" title="Docflow·底稿智传" onClick={()=>go('projects')}><svg viewBox="0 0 34 34" aria-hidden="true"><path d="M2 4h14C35 4 38 30 16 30H2L9 19h9a3 3 0 0 0 0-6H8Z" fill="currentColor"/><path d="M2 4l6 9h10c4 0 5 5 0 6H9L2 30l12-13L2 4" fill="white" opacity=".35"/></svg>Docflow</button>
      <nav aria-label="工作台导航">
        <button aria-current={isLibrary?'page':undefined} onClick={()=>go(isLibrary?'projects':project?lastLibrary.current:'projects')}><Glyph name="folder"/>项目文件</button>
        <button aria-current={page==='transfers'?'page':undefined} onClick={()=>go('transfers')}><Glyph name="swap"/>传输中心{transferCount>0&&<b>{transferCount}</b>}</button>
        {internal && <><button disabled={finding} onPointerEnter={prepareReader} onClick={()=>void jump()}><Glyph name="split"/>对比复核</button>
        <button aria-current={page==='audit'?'page':undefined} onClick={()=>go('audit')}><Glyph name="audit"/>操作日志</button></>}
      </nav>
      <div className="desk-end">
        {!internal&&<details className="desk-news"><summary>项目提醒 {news.length || ''}</summary>
        <div>{!news.length&&<p>暂无新提醒</p>}{!!news.length&&<section className="news"><strong>项目提醒 · {news.length}</strong>{news.map(n=><div key={n.id}>
          <span>{timestamp(n.time)} · {projects.find(p=>p.id===n.projectId)?.name||n.projectId} · {n.action==='CHECK_PASS'||n.action==='RECHECK_PASS'?auditNames[n.action]+'「'+n.name+'」':n.action==='RETURN'?'已打回「'+n.name+'」':'延期至 '+timestamp(n.effectiveClosesAt!)} · {n.reason}</span>
          <button onClick={()=>{localStorage.setItem('notice:'+user.id+':'+n.id,'1');setNews(rows=>rows.filter(r=>r.id!==n.id))}}>知道了</button>
        </div>)}</section>}
</div></details>}
        <Mode dark={page==='transfers'||!!activeReview&&internal}/><div className="df-user" title={internal?'内部审核':organization(user.organizationId)}><span><Glyph name="user"/></span>{account(user.displayName)}</div>
        <button onClick={loggedOut}>退出</button>
      </div>
    </aside>
    {page!=='transfers' && <Dock key={page} projects={projects} manager={manager} downloader={downloader} internal={internal} visit={()=>go('transfers')}/>}
    <div className={isLibrary?'df-library':''}><div className={isLibrary?'space':''}>
    {isLibrary&&<aside className="rail">
      <h3>项目视图</h3>
      {here?views.map(([key,label])=><button key={key} className={'railbtn '+(fileStatus===key?'on':'')} onClick={()=>filter(key)}>
        <Glyph name={key==='all'?'folder':key==='star'?'star':'audit'}/>{label}{!['star','all'].includes(key)&&<small>{files.filter(f=>matches(f,key)).length}</small>}</button>):
        ['全部','开放','未开始','已截止'].map((v,i)=><button key={v} className={'railbtn '+(windowFilter===v?'on':'')} onClick={()=>setWindowFilter(v)}>
          <Glyph name={i===0?'folder':i===1?'check':'clock'}/>{v==='全部'?'所有项目':v==='开放'?'上传开放':v}</button>)}
      <h3>切换项目</h3>
      <div className="desk-projects">{[...projects].sort((a,b)=>Number(b.id===project?.id)-Number(a.id===project?.id)||(a.name.match(/[AB]\d+$/)?.[0]||a.name).localeCompare(b.name.match(/[AB]\d+$/)?.[0]||b.name,'zh',{numeric:true})).map(p=>
        <button key={p.id} title={p.name} className={'railbtn '+(here&&p.id===here.id?'on':'')} onClick={()=>openProject(p)}>
          <span className="code">{p.name.match(/[AB]\d+$/)?.[0]||p.code.slice(-3)}</span><span className="truncate">{p.name.replace(/(上市申报|定向发行|挂牌申请) [AB]\d+$/,'')}</span></button>)}</div>
      <div className="foot">
        {here?<>{internal&&target&&<><button disabled={finding} onClick={()=>void jump()}><Glyph name="book"/>{target.returnOfFileId?'继续复核':'继续核查'}<Glyph name="arrow"/></button><small>{target.name}　V{target.revisionNo}{!!targetPage&&<><br/>第 {targetPage} 页</>}</small></>}
          <button onClick={()=>setPanel('window')}><Glyph name="clock"/>项目管理<Glyph name="arrow"/></button>
          <small>{windowState(here)} · {phaseName(here.phase)}阶段<br/>{shortTime(here.effectiveClosesAt)} 截止</small></>:
          <button onClick={()=>go('transfers')}><Glyph name="swap"/>传输中心<Glyph name="arrow"/></button>}
      </div>
    </aside>}
    <main className={'work '+(isLibrary?'files':'')} data-page={page}>
      {page==='audit'&&<header className="page-head"><h1>操作日志</h1></header>}
      {error && <div className="alert" role="alert">{error} <button onClick={()=>page==='detail' && project?void refreshDetail(project.id):void refreshProjects().then(()=>setError('')).catch(e=>setError(errorText(e)))}>重试</button></div>}
      {page==='projects' && <section className="panel project-desk">
        <div className="crumb row"><Glyph name="folder"/>项目空间<Glyph name="arrow"/>{internal?'内部审核':organization(user.organizationId)}</div>
        <div className="spread"><h1>项目文件</h1><SearchBox value={query} set={setQuery} project/></div>
        {!loading&&!shelf&&<Volumes items={shownProjects.slice(0,4).map(p=>({title:p.name,desc:phaseName(p.phase),open:()=>openProject(p)}))}/>}
        <div className="tools"><h2>{query?'搜索结果':windowFilter+'项目'}</h2><small>{shownProjects.length} 项</small><span className="end"/>
          {internal&&<button className="primary" onClick={()=>show({kind:'create'})}>＋ 创建项目</button>}
          <button aria-label="项目清单" className={'icon '+(!shelf?'on':'')} onClick={()=>setShelf(false)}><Glyph name="list"/></button>
          <button aria-label="项目档案" className={'icon view-switch '+(shelf?'on':'')} onClick={()=>setShelf(true)}><Glyph name="grid"/></button></div>
        {loading ? <p role="status" className="empty">正在加载项目…</p> : shelf ? <ProjectShelf projects={shownProjects} open={openProject}/> : <div className="table-scroll"><table>
          <thead><tr><th>项目</th><th>机构</th><th>阶段</th><th>有效截止</th><th>窗口</th></tr></thead>
          <tbody>{shownProjects.map(p=><tr key={p.id}>
            <td><button className="link" onClick={()=>openProject(p)}>{p.name}</button><small>{p.code} · {p.issuer}</small></td>
            <td>{organization(p.organizationId)}</td><td><span className="pill">{phaseName(p.phase)}</span></td><td>{timestamp(p.effectiveClosesAt)}</td>
            <td><span className={['已截止','即将截止'].includes(windowState(p))?'pill expired':'pill good'}>{windowState(p)}</span></td>
          </tr>)}</tbody></table>
          {!shownProjects.length && <p className="empty">没有符合条件的项目</p>}
        </div>}
      </section>}
      {page==='detail' && project && <>
        <div className="crumb row"><button onClick={()=>go('projects')}>项目空间</button><Glyph name="arrow"/>{organization(project.organizationId)}<Glyph name="arrow"/>
          <button title="项目管理与上传窗口" onClick={()=>setPanel('window')}>{phaseName(project.phase)}阶段</button></div>
        <div className="spread"><h1 title={project.code+' · '+project.issuer}>{project.name.replace(/ [AB]\d+$/,'')}</h1>
          <div className="row"><SearchBox value={fileQuery} set={q=>{setFileQuery(q);setSelected([]);setInspect('')}}/>
          {!internal&&<button className="primary" disabled={!project.canUpload} onClick={()=>setPanel('upload')}>＋ 上传</button>}</div></div>
        {panel==='window'&&<Modal title="项目管理" onClose={()=>setPanel('')}>
          <div className="desk-window"><h3>{project.name}</h3><p>{project.code} · {project.issuer}</p><section className="deadline"><div><span className="muted">当前阶段</span><strong>{phaseName(project.phase)}</strong></div>
          <div><span className="muted">有效截止（北京时间）</span><strong>{timestamp(project.effectiveClosesAt)}</strong>
            {project.closesAt!==project.effectiveClosesAt && <small>原截止 {timestamp(project.closesAt)}</small>}</div>
          <WorkDial project={project}/>
          <div className="window-dates"><span className="muted">阶段开始</span><strong>{timestamp(project.opensAt)}</strong></div>
          <button className="plain" onClick={()=>void refreshDetail(project.id)}>刷新</button>
        </section>
        {internal&&<div className="toolbar">{(['edit','phase','grant'] as const).map((kind,i)=>kind==='phase'&&project.phase!=='ACCEPTANCE'?null:<button key={kind} className={i===2?'primary':''} onClick={()=>{setPanel('');show({kind})}}>{['编辑','进入注册阶段','延长上传窗口'][i]}</button>)}</div>}</div>
        </Modal>}
        {!internal && !project.canUpload && <p className="alert">{Date.parse(project.opensAt)>Date.parse(project.serverNow)?'上传窗口尚未开始。':'上传窗口已关闭。可联系内部审核员延长截止时间。'}</p>}
        {!internal && project.canUpload && panel==='upload'&&<Modal title={'上传底稿 · '+project.name} onClose={()=>setPanel('')}><div className="desk-upload"><Slot key={project.id} enqueue={items=>{addFiles(items);setPanel('')}}/>
          <details className="upload-settings">
            <summary>上传设置</summary>
            <div className="toolbar">
              <label>分片大小 <select value={chunkMiB} onChange={e=>setChunkMiB(Number(e.target.value))}>
                {[5,6,7,8,9,10].map(size=><option key={size} value={size}>{size} MiB</option>)}
              </select></label>
              <label>并发分片数 <input aria-label="并发分片数" inputMode="numeric" defaultValue={concurrency}
                onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}
                onBlur={e=>{const v=e.target.value.trim(),valid=/^[0-9]+$/.test(v)&&Number(v)>=1&&Number(v)<=100
                  const n=valid?Number(v):3;e.target.value=String(n);setConcurrency(n)
                  if(!valid)notify('并发数须为 1–100 的整数，已恢复为 3')}}/></label>
            </div>
            <small>分片大小用于新任务，并发数 1–100，从下一次开始或继续上传时生效。</small>
          </details></div>
        </Modal>}
        {!collapsed&&!folderNow&&!fileQuery&&fileStatus==='all'&&<Volumes items={Array.from(dirs,([title,n])=>({title,desc:n+' 份',open:()=>filter('all',title)}))}/>}
        {!internal && manager.queue.some(t=>t.projectId===project.id&&t.status!=='done') && <section className="panel"><div className="panel-bar"><h2>正在上传</h2></div><TransferList key={project.id} manager={manager} projectId={project.id} report={notify}/></section>}
        <section className="panel">
          <div className="tools">
            {folderNow&&<button className="icon" title="返回所有文件" onClick={()=>filter('all')}><Glyph name="back"/></button>}
            <h2>{fileQuery?'搜索结果':folderNow||(fileStatus==='all'?'全部底稿':views.find(v=>v[0]===fileStatus)?.[1]||fileStatus)}</h2><small>{visible.length} 份</small>
            <span className="end"/>
            {files.some(f=>f.relativePath?.includes('/'))&&!folderNow&&<button className="dim" aria-pressed={groupFolders} onClick={()=>setGroupFolders(!groupFolders)}>{groupFolders?'平铺文件':'按文件夹分组'}</button>}
            {!fileQuery&&!folderNow&&fileStatus==='all'&&<button className={'icon '+(collapsed?'':'on')} title={collapsed?'展开目录':'收起目录'} onClick={()=>setCollapsed(!collapsed)}><Glyph name="folder"/></button>}
            <button className="dim" title="切换排序" onClick={()=>setSort((sort+1)%3)}><Glyph name="sort"/>{['更新时间','文件名称','文件大小'][sort]}</button>
            <span className="sep"/>
            <button className={'icon '+(grid?'':'on')} title="列表" onClick={()=>setGrid(false)}><Glyph name="list"/></button>
            <button className={'icon '+(grid?'on':'')} title="图标" onClick={()=>setGrid(true)}><Glyph name="grid"/></button>
          </div>
          {chosen.length>0 && <div className="selection-bar" role="region" aria-label="已选文件操作"><strong>已选 {chosen.length} 份</strong>
            <button className="plain" onClick={()=>setSelected([])}>取消选择</button>
            {returnButton()}
            {chosen.length>100 && <span className="muted">提交、打回或下载单次最多 100 份</span>}
            {canDownload && chosen.length===1 && <button className="primary" disabled={downloader.picking} onClick={()=>downloadFile(chosen[0])}>下载所选</button>}
            {canDownload && chosen.length>1 && <>
              <span className="muted">共 {formatBytes(chosen.reduce((sum,file)=>sum+file.size,0))}</span>
              {supportsBatchSave() && <button disabled={downloader.picking || chosen.length>100} onClick={()=>downloader.batch(chosen)}>逐个下载（{chosen.length}）</button>}
              <button className="primary" disabled={chosen.length>100} onClick={zipFiles}>下载 ZIP（{chosen.length}）</button>
            </>}
            {!internal && chosen.length>0 && <>
              <button className="danger" onClick={()=>show({kind:'delete'})}>删除（{chosen.length}）</button>
              <button className="primary" disabled={chosen.length>100||repeated} onClick={()=>show({kind:'submit'})}>提交（{chosen.length}）</button>{repeated&&<span role="alert">同一份底稿请选择一个版本提交</span>}
            </>}
          </div>}
          <div>
          {loading ? <p className="empty" role="status">正在加载文件…</p> : <div className={grid?'df-table gridfiles':'df-table'}><table>
            <thead><tr className="fileline cols"><th className="file-check">
              <SelectAll label="全选当前筛选下可操作的文件" ids={selectableIds} selected={selection} onChange={checked=>setSelected(checked?selectableIds:[])}/>
            </th><th>文件名</th><th>归属目录</th><th>大小</th><th>
              <select aria-label="筛选文件状态" title="筛选文件状态" value={fileStatus} onChange={e=>filter(e.target.value,folderNow)}>
                <option value="all">{internal?'核对状态':'文件状态'}</option>{internal&&<><option value="pending">待我核对</option><option>待核查</option><option>待复核</option><option value="passed">已通过</option><option>已核查</option><option>已复核</option></>}
                <option value="returned">已打回</option><option value="SAVED">已保存</option><option value="SUBMITTED">已提交</option><option value="star">我的星标</option>
              </select></th><th>更新时间</th><th/></tr></thead>
            <FileTableRows key={project.id} files={visible} groupFolders={groupFolders&&!folderNow&&!grid} selectable={selectableSet} selected={selection} select={select} renderFile={(f,name)=>
            <tr key={f.id} className={'fileline '+(selection.has(f.id)?'picked':'')} onClick={()=>setInspect(f.id)}>
              <td className="file-check" onClick={e=>e.stopPropagation()}>{selectableSet.has(f.id)&&<input type="checkbox" checked={selection.has(f.id)} aria-label={'选择 '+f.name} onChange={e=>select([f.id],e.currentTarget.checked)}/>}</td>
              <td><button className="row filename inspect-name" onKeyDown={event=>{
                if(event.key===' '&&canDownload&&previewable(f)){event.preventDefault();show({kind:'preview',file:f})}
              }} title={f.relativePath || f.name}><FileMark name={f.name}/><span className="truncate">{name.split('/').pop()}</span><small>V{f.revisionNo}</small></button></td>
              <td className="truncate dim aux" title={f.relativePath||directory(f)}>{directory(f)}</td><td className="dim">{formatBytes(f.size)}</td>
              <td><button className={'status '+(f.reviewStatus==='APPROVED'?'ok':returned(f)||f.returnOfFileId?'attention':f.state==='SUBMITTED'?'marked':'dim')}
                title={returned(f)?f.returnReason:internal&&f.state==='SUBMITTED'?(f.returnOfFileId?'对比复核':'核查文件'):'文件速览'}
                onClick={e=>{if(internal&&f.state==='SUBMITTED'){e.stopPropagation();show({kind:'review',file:f})}}}>
                <Glyph name={f.reviewStatus==='APPROVED'?'check':f.returnOfFileId?'retry':f.state==='SUBMITTED'?'clock':'folder'}/>{stateText(f)}</button>
                {internal&&f.returnOfFileId&&f.submissionMethod==='AUTO'&&f.bytesChanged===false&&<small className="risk">自动提交 · 字节未变</small>}</td>
              <td className="time dim" title={timestamp(f.updatedAt)}>{shortTime(f.updatedAt)}</td>
              <td className="star"><button className={'icon '+(stars.has(f.id)?'starred':'')} title={stars.has(f.id)?'取消星标':'添加星标'} onClick={e=>{e.stopPropagation();toggleStar(f.id)}}><Glyph name="star"/></button></td>
            </tr>}/></table>
            {!visible.length && <p className="blank">{fileQuery||fileStatus!=='all'||folderNow?'没有符合条件的文件':'暂无底稿文件'}　<button className="plain" onClick={()=>filter('all')}>显示全部</button></p>}
          </div>}
          {current&&<Modal drawer title="文件速览" onClose={()=>setInspect('')}>
          <FileInspector project={project} state={stateText(current)} reading={dialog?.kind==='preview'||dialog?.kind==='review'} files={visible} id={inspect} internal={internal} move={setInspect} close={()=>setInspect('')} download={downloadFile} picking={downloader.picking} read={file=>show({kind:'preview',file})} actions={((f:FileRow)=><div className="toolbar row-actions">
                {internal&&f.state==='SUBMITTED'&&<button className="primary" onPointerEnter={prepareReader} onFocus={prepareReader} onClick={()=>show({kind:'review',file:f})}>{f.reviewStatus==='APPROVED'?'审核记录':f.returnOfFileId?'对比复核':'核查'}</button>}
                {returnButton(f)}
                {!internal&&available(f)&&f.state==='SAVED'&&<button aria-pressed={f.autoSubmitSelected} disabled={busy} onClick={async()=>{
                    setBusy(true)
                    try{await api.choose(fileVersion(f));notify('已固定到期提交版本 V'+f.revisionNo);setSelected([])}
                    catch(e){notify(errorText(e))}finally{setBusy(false);await refreshDetail(f.projectId)}
                  }}>{f.autoSubmitSelected?'✓ 到期提交此版':'设为到期版本'}</button>}
                {!internal&&(f.returnOfFileId||f.state==='SUBMITTED'||(counts.get(f.logicalFileId)||0)>1||f.revisionNo>1)&&<button onClick={()=>show({kind:'review',file:f})}>{f.returnOfFileId?'批注与版本':'版本记录'}</button>}
                {!internal && available(f) && f.state==='SAVED' && <button onClick={()=>{replace.current=f;replacementInput.current?.click()}}>替换</button>}
                {!internal && available(f) && f.state==='SAVED' && <button className="danger" onClick={()=>show({kind:'delete',file:f})}>删除</button>}
          </div>)(current)}/>
          </Modal>}
          </div>
          <input hidden type="file" ref={replacementInput} onChange={e=>{if(e.target.files&&replace.current)addFiles(e.target.files,replace.current);e.target.value='';replace.current=undefined}}/>
        </section>
      </>}
      <TransferConsole visible={page==='transfers'} jobs={internal?downloader.tasks:manager.queue} internal={internal}/>
      {page==='transfers' && <section className="panel">
        {internal ? <DownloadList manager={downloader} projects={projects}/> : <TransferList manager={manager} report={notify} projects={projects}/>}
      </section>}
      {page==='audit' && internal && <Audit projects={projects}/>}
    </main></div></div>
    {toast && <div role="status" className="toast">{toast}<button className="plain" aria-label="关闭消息" onClick={()=>setToast('')}>关闭</button></div>}
    {dialog && <Modal title={dialogTitle || ''} onClose={()=>{if(!busy)setDialog(undefined)}}>
      {dialog.kind==='review'&&dialog.file&&project?<><Review key={dialog.file.id} projectName={project.name} onExit={()=>{if(!busy)setDialog(undefined)}} file={dialog.file} internal={internal}
        userId={user.id} onPosition={setReviewPage} onTransfers={()=>{if(!busy)go('transfers')}} canDownload={canDownload}
        stale={!files.some(f=>f.id===dialog.file!.id&&f.version===dialog.file!.version)}
        canReturn={dialog.file.phase===project.phase&&!['已截止','未开始'].includes(windowState(project))}
        note={notes[dialog.file.id]||''} setNote={s=>setNotes(old=>({...old,[dialog.file!.id]:s}))} busy={busy} download={downloadFile}
        decide={async(back,next)=>{
          const current=dialog.file!,reason=(notes[current.id]||'').trim()
          setBusy(true);setDialogError('')
          try{
            if(back)await api.returnFiles(project.id,current.phase,[fileVersion(current)],reason)
            else await api.approve(project.id,[fileVersion(current)],reason)
            setNotes(old=>({...old,[current.id]:''}));setSelected([])
            const queue=visible.filter(x=>x.id!==current.id&&matches(x,'pending'))
            const currentIndex=visible.findIndex(f=>f.id===current.id)
            const target=next&&(queue.find(x=>visible.indexOf(x)>currentIndex)||queue[0])
            if(target)show({kind:'review',file:target});else setDialog(undefined)
            notify(back?'已打回，保荐机构可修改草稿':'已通过')
          }catch(e){setDialogError(errorText(e))}
          finally{setBusy(false);await refreshDetail(project.id)}
        }}/>{dialogError&&<p role="alert">{dialogError}</p>}</>:
      dialog.kind==='preview' && dialog.file ? <Reader file={dialog.file} files={visible.filter(previewable)} move={file=>{setInspect(file.id);show({kind:'preview',file})}}/> :
        <form className="form-stack" onSubmit={submitDialog}>
          {dialog.kind==='create' && <label>项目编号<input required name="code" maxLength={64}/></label>}
          {['create','edit'].includes(dialog.kind) && <>
            <label>项目名称<input required name="name" maxLength={255} defaultValue={dialog.kind==='edit'?dialog.project?.name:''}/></label>
            <label>发行人<input required name="issuer" maxLength={255} defaultValue={dialog.kind==='edit'?dialog.project?.issuer:''}/></label>
          </>}
          {dialog.kind==='create' && <>
            <label>所属机构 ID<input name="organizationId" list="org-ids" required defaultValue={organizations[0]} placeholder="选择或输入保荐机构 ID" maxLength={64}/></label>
            <datalist id="org-ids">{organizations.map(org=><option key={org} value={org}>{organization(org)}</option>)}</datalist>
            <BeijingTimeInput required name="acceptedAt" label="受理时间（北京时间）" />
          </>}
          {dialog.kind==='phase' && <><p>当前阶段有 {files.filter(x=>x.phase===project?.phase&&matches(x,'pending')).length} 份待处理。推进后无法再打回受理阶段材料。请选择晚于受理时间、且不晚于当前时间的批文时间。确认后封存受理阶段并启动结算。</p><BeijingTimeInput required name="registrationAt" label="注册批文时间（北京时间）" /></>}
          {dialog.kind==='return' && <>
            {dialog.selection?.some(x=>x.reviewStatus==='APPROVED')&&<p role="alert">所选文件含已通过底稿，确认打回后将重新进入修改流程。</p>}
            <strong>将打回 {dialog.selection?.length} 份已提交底稿</strong>
            <ul className="return-list">{dialog.selection?.map(f=><li key={f.id}>{f.relativePath||f.name} · V{f.revisionNo} · {f.id.slice(0,8)}</li>)}</ul>
            <p>保荐机构可以替换、删除或重新提交草稿。原提交记录保留。截止时每份底稿仅自动提交选定版本，包括未修改的文件。</p>
            <label>打回原因（保荐机构可见）<input name="reason" required maxLength={200} placeholder="请写明需要补充或更正的内容" /></label>
            {stale&&<p role="alert">窗口或文件状态已变化，请重新核对。</p>}
          </>}
          {dialog.kind==='grant' && <><p>延期允许新增和续传，已提交文件仍锁定。如需修改，请延期后单独打回。</p><BeijingTimeInput required name="until" label="新截止时间（北京时间）" /><label>原因<textarea name="reason" required maxLength={200}/></label></>}
          {dialog.kind==='submit' && dialog.project && <Checklist project={dialog.project} selection={dialog.selection||[]} files={files}
            pending={manager.queue.filter(t=>t.projectId===dialog.project?.id&&t.status!=='done').length} stale={!!stale}/>}
          {dialog.kind==='delete' && <p>{dialog.file ? `确认删除「${dialog.file.name}」？` : `确认删除已选的 ${dialog.selection?.length} 份底稿？`}</p>}
          {dialogError && <p className="inline-error" role="alert">{dialogError}</p>}
          <div className="modal-actions"><button type="button" disabled={busy} onClick={()=>setDialog(undefined)}>取消</button><button className={dialog.kind==='delete'?'delete-confirm':'primary'} disabled={busy||stale}>{busy?'处理中…':dialog.kind==='submit'?'确认提交':dialogTitle}</button></div>
        </form>}
    </Modal>}
  </div>
}
export default function App() {
  const [user,setUser]=useState<User|null>(null),[ready,setReady]=useState(false)
  useEffect(()=>{
    let active=true
    const expire=()=>setUser(null)
    window.addEventListener('session-expired',expire)
    void api.me().then(u=>{if(active)setUser(u)}).catch(()=>{}).finally(()=>{if(active)setReady(true)})
    return ()=>{active=false;window.removeEventListener('session-expired',expire)}
  },[])
  if(!ready)return <p className="empty" role="status">正在恢复会话…</p>
  return user?<Workspace key={user.id} user={user} onLogout={()=>setUser(null)}/>:<Login onLogin={setUser}/>
}
