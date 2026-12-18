import {memo,useEffect,useImperativeHandle,useLayoutEffect,useMemo,useRef,useState} from 'react'
import type {PDFDocumentProxy} from 'pdfjs-dist'
import {api} from './services/api'
import type {FileRow} from './services/contract'

const noop=()=>{}
export type PagePosition={page:number;offset:number;pan:number}
export type PageControl={
  doc:PDFDocumentProxy
  position:()=>PagePosition
  go:(page:number,offset?:number,pan?:number)=>void
}
type Desk={
  control:React.Ref<PageControl>
  onPage:(page:number)=>void
  overlay:(page:number,doc?:PDFDocumentProxy)=>React.ReactNode
  initial?:PagePosition
  filmLabel?:string
  maxWidth?:number
}
type Props={film?:boolean;file:FileRow;zoom?:number;onZoom?:(value:number)=>void;onPages?:(count:number)=>void;desk?:Desk}
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max))
function pdfError(reason:unknown){
  if(reason&&typeof reason==='object'&&'status' in reason){
    if(reason.status===401)return '登录已过期，请重新登录。'
    if(reason.status===403)return '当前账号无法预览此文件。'
    if(reason.status===404)return '文件已移除或不可访问，请刷新文件列表。'
  }
  if(reason instanceof Error&&reason.name==='PasswordException')return '此 PDF 已加密，暂不支持在线预览。'
  return navigator.onLine?'PDF 加载失败，请检查文件格式或重试。':'网络已断开，请恢复连接后重试。'
}
// Share one loading task during the inspector → reader handoff and StrictMode remounts.
// Release bytes promptly on close; only the current in-memory session can reuse them.
const openDocuments=new Map<string,{promise:Promise<PDFDocumentProxy>;release:()=>void;users:number;timer?:number}>()
function acquire(file:FileRow){
  const key=file.id+'|'+file.sha256
  let entry=openDocuments.get(key)
  if(!entry){
    let loading:ReturnType<typeof import('pdfjs-dist')['getDocument']>|undefined
    let closed=false
    const promise=Promise.all([import('pdfjs-dist'),import('pdfjs-dist/build/pdf.worker.min.mjs?url'),import('./reviewAssets')]).then(([lib,worker,{PdfAssets}])=>{
      if(closed)throw new Error('已关闭')
      lib.GlobalWorkerOptions.workerSrc=worker.default
      loading=lib.getDocument({url:api.content(file.id),BinaryDataFactory:PdfAssets,disableAutoFetch:true,disableStream:true,rangeChunkSize:file.size>64*1024*1024&&file.size<3*1024**3?128*1024:256*1024})
      return loading.promise
    })
    entry={promise,users:0,release:()=>{closed=true;void loading?.destroy().catch(()=>{})}}
    openDocuments.set(key,entry)
    // A retry must not inherit a rejected promise while the previous viewer is closing.
    void promise.catch(()=>{if(openDocuments.get(key)===entry)openDocuments.delete(key)})
  }
  const doc=entry
  clearTimeout(doc.timer);doc.users++
  return {promise:doc.promise,close:()=>{
    if(--doc.users===0)doc.timer=window.setTimeout(()=>{
      if(openDocuments.get(key)===doc)openDocuments.delete(key)
      doc.release()
    },300)
  }}
}
export function Preview({film,file,zoom,onZoom,onPages,desk}:Props){
  const [doc,setDoc]=useState<PDFDocumentProxy>()
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [local,setLocal]=useState(100)
  const pdf=file.contentType==='application/pdf'
  useEffect(()=>{
    if(!pdf)return
    let disposed=false
    const source=acquire(file)
    void source.promise.then(result=>{
      if(!disposed){setDoc(result);onPages?.(result.numPages)}
    }).catch(reason=>{if(!disposed)setError(pdfError(reason))})
    return ()=>{disposed=true;source.close()}
  },[file.id,file.sha256,pdf,onPages,attempt])
  if(error)return <p role="alert">{error} <button className="plain" type="button" onClick={()=>{setError('');setAttempt(n=>n+1)}}>重新加载</button></p>
  if(!pdf){
    const img=<img style={{width:(desk?100:zoom||100)+'%'}} src={api.content(file.id)} alt={file.name} onError={()=>setError('图片预览加载失败')}/>
    return desk?<div className="rv-image-sheet" style={{width:(zoom||100)+'%'}}>{img}{desk.overlay(1)}</div>:img
  }
  return doc?<Pages film={film} doc={doc} zoom={zoom??local} onZoom={onZoom??setLocal} desk={desk}/>:<p role="status">正在读取首页…</p>
}

function locate(tops:number[],offset:number){
  let a=0,b=tops.length-1
  while(a+1<b){const m=(a+b)>>1;if(tops[m]<=offset)a=m;else b=m}
  return a
}
function Pages({doc,zoom,onZoom,film,desk}:{film?:boolean;doc:PDFDocumentProxy;zoom:number;onZoom:(n:number)=>void;desk?:Desk}){
  const area=useRef<HTMLDivElement>(null)
  const [size,setSize]=useState([0,0])
  const [pos,setPos]=useState({page:0,first:0,last:0,forward:true})
  const initial=useRef(desk?.initial)
  const [ready,setReady]=useState(false)
  const [quality,setQuality]=useState(zoom)
  const [ratios,setRatios]=useState<Record<number,number>>({})
  const available=Math.max(1,Math.min(desk?.maxWidth??Infinity,size[0]-(desk?32:20)))
  const width=Math.max(1,available*zoom/100)
  const focusLine=Math.min(size[1]*.3,width*.4)
  // Unknown dimensions use the first sheet until PDF.js resolves the real page.
  const tops=useMemo(()=>{
    const t=[0]
    for(let i=0;i<doc.numPages;i++)t.push(t[i]+width*(ratios[i]??ratios[0]??1.414)+14)
    return t
  },[width,doc,ratios])
  // Keep the physical scroll track below Chromium's layout limit at 250% zoom.
  // Even a short last page must be reachable in a narrow comparison pane.
  const track=Math.min(Math.max(tops[doc.numPages],tops[doc.numPages-1]+size[1]),16000000)
  const factor=Math.max(1,(tops[doc.numPages]-size[1])/Math.max(1,track-size[1]))
  const prev=useRef({tops,width,factor,size,focusLine})
  const layer=useRef<HTMLDivElement>(null)
  const anchor=useRef<number[]>([])
  const desired=useRef(zoom)
  useLayoutEffect(()=>{
    const box=area.current!
    const resize=new ResizeObserver(()=>setSize([box.clientWidth,box.clientHeight]))
    resize.observe(box)
    return ()=>resize.disconnect()
  },[])
  useEffect(()=>{
    const box=area.current!
    let frame=0
    function change(e:MouseEvent,n:number){
      e.preventDefault()
      const rect=box.getBoundingClientRect()
      anchor.current=[e.clientX-rect.left,e.clientY-rect.top]
      desired.current=clamp(n,50,250)
      cancelAnimationFrame(frame)
      frame=requestAnimationFrame(()=>onZoom(Math.round(desired.current)))
    }
    const wheel=(e:WheelEvent)=>{if(e.ctrlKey||e.metaKey)change(e,desired.current*Math.exp(-e.deltaY*(e.deltaMode?0.08:0.005)))}
    const dbl=(e:MouseEvent)=>change(e,desired.current===100?175:100)
    box.addEventListener('wheel',wheel,{passive:false})
    box.addEventListener('dblclick',dbl)
    return ()=>{cancelAnimationFrame(frame);box.removeEventListener('wheel',wheel);box.removeEventListener('dblclick',dbl)}
  },[onZoom])
  useEffect(()=>{
    const timer=setTimeout(()=>setQuality(zoom),160)
    return ()=>clearTimeout(timer)
  },[zoom])
  useLayoutEffect(()=>{
    const box=area.current!,old=prev.current
    const [x=old.size[0]/2,y=old.focusLine]=anchor.current
    if(size[0]&&initial.current){
      const {page,offset,pan}=initial.current
      const i=clamp(page-1,0,doc.numPages-1)
      box.scrollTop=(tops[i]+(tops[i+1]-tops[i])*offset-focusLine)/factor
      box.scrollLeft=pan*(box.scrollWidth-box.clientWidth)
      initial.current=undefined
    }else if(old.size[0]&&(old.tops!==tops||old.focusLine!==focusLine)){
      const line=box.scrollTop*old.factor+y, index=locate(old.tops,line)
      const fraction=(line-old.tops[index])/(old.tops[index+1]-old.tops[index])
      const dx=Math.max(0,(old.size[0]-old.width)/2)
      box.scrollLeft=(box.scrollLeft+x-dx)*width/old.width+Math.max(0,(box.clientWidth-width)/2)-(anchor.current[0]??box.clientWidth/2)
      box.scrollTop=(tops[index]+fraction*(tops[index+1]-tops[index])-(anchor.current[1]??focusLine))/factor
    }
    desired.current=zoom;anchor.current=[];prev.current={tops,width,factor,size,focusLine}
    let frame=0,prior=box.scrollTop
    const update=()=>{
      const top=box.scrollTop*factor,h=box.clientHeight
      if(layer.current)layer.current.style.transform='translateY('+(box.scrollTop-top+tops[pos.first])+'px)' 
      const first=locate(tops,top),last=locate(tops,top+h),page=locate(tops,top+focusLine)
      const forward=top>=prior
      prior=top
      setPos(p=>p.page===page&&p.first===first&&p.last===last?p:{page,first,last,forward})
    }
    update()
    const scroll=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(update)}
    box.addEventListener('scroll',scroll)
    return ()=>{cancelAnimationFrame(frame);box.removeEventListener('scroll',scroll)}
  },[size,tops,width,zoom,factor,pos.first,focusLine])
  const jump=(n:number)=>{area.current!.scrollTop=tops[clamp(n,0,doc.numPages-1)]/factor}
  // Review versions can differ in length. Align by page and position within it.
  useImperativeHandle(desk?.control,()=>({
    doc,
    position(){
      const box=area.current!,point=box.scrollTop*factor+focusLine
      const i=locate(tops,point)
      return {page:i+1,offset:clamp((point-tops[i])/(tops[i+1]-tops[i]),0,1),pan:box.scrollLeft/Math.max(1,box.scrollWidth-box.clientWidth)}
    },
    go(page,offset,pan){
      const i=clamp(page-1,0,doc.numPages-1)
      if(offset===undefined)jump(i)
      else area.current!.scrollTop=(tops[i]+(tops[i+1]-tops[i])*offset-focusLine)/factor
      if(pan!=null)area.current!.scrollLeft=pan*(area.current!.scrollWidth-area.current!.clientWidth)
    },
  }),[doc,tops,factor,focusLine])
  const report=desk?.onPage
  useEffect(()=>{if(size[0])report?.(pos.page+1)},[report,pos.page,size])
  const filmstrip=useRef<HTMLElement>(null)
  useEffect(()=>{
    const strip=filmstrip.current
    const selected=strip?.querySelector<HTMLButtonElement>('[aria-current=true]')
    if(!strip||!selected)return
    if(selected.offsetTop<strip.scrollTop)strip.scrollTop=selected.offsetTop
    else if(selected.offsetTop+selected.offsetHeight>strip.scrollTop+strip.clientHeight)
      strip.scrollTop=selected.offsetTop+selected.offsetHeight-strip.clientHeight
  },[pos.page,film,ready])
  const start=!ready?pos.page:Math.max(0,pos.first-(pos.forward?1:2))
  const end=!ready?pos.page:Math.min(doc.numPages-1,pos.last+(pos.forward?2:1))
  const count=end-start+1
  const budget=Math.min(12000000,Math.floor(18000000/count))
  return <div className="viewer">
    {!desk&&<div className="toolbar">
      <button disabled={!pos.page} onClick={()=>jump(pos.page-1)}>上一页</button>
      <form onSubmit={e=>{e.preventDefault();jump(Number(new FormData(e.currentTarget).get('page'))-1)}}>
        <input key={pos.page} aria-label="跳到页码" type="number" min={1} max={doc.numPages} name="page" defaultValue={pos.page+1} required/> / {doc.numPages}
      </form>
      <button disabled={pos.page===doc.numPages-1} onClick={()=>jump(pos.page+1)}>下一页</button>

    </div>}
    {film&&ready&&<aside className="film" ref={filmstrip}>{desk?.filmLabel||'本次提交'}{Array.from({length:Math.min(5,doc.numPages)},(_,k)=>{
 const i=k+clamp(pos.page-2,0,Math.max(0,doc.numPages-5))
 return <button type="button" key={i} aria-current={pos.page===i} onClick={()=>jump(i)}><Sheet doc={doc} index={i} setReady={noop} setRatios={noop} pixels={25000} renderWidth={100} wait={220}/>{i+1}</button>
})}</aside>}
    <div className="pdfPages" tabIndex={0} ref={area}>
      <div style={{position:'relative',width,height:track,margin:'auto',overflow:'clip',overflowClipMargin:15}}><div ref={layer}>
        {size[0]>0&&Array.from({length:count},(_,k)=>{
          const i=start+k
          return <section key={i} style={{position:'absolute',top:tops[i]-tops[pos.first],width,height:tops[i+1]-tops[i]-14}}>
            <Sheet doc={doc} index={i} setReady={setReady} setRatios={setRatios} pixels={budget} renderWidth={Math.round(available*quality/100)}
              wait={i===pos.page?0:i>=pos.first&&i<=pos.last?45:180}/>
            {desk?desk.overlay(i+1,doc):<small>第 {i+1} 页</small>}
          </section>
        })}
      </div></div>
    </div>
  </div>
}

const Sheet=memo(function Sheet({doc,index,setReady,setRatios,pixels,renderWidth,wait}:{
  doc:PDFDocumentProxy;index:number;setReady:(ready:boolean)=>void;setRatios:React.Dispatch<React.SetStateAction<Record<number,number>>>;pixels:number;renderWidth:number;wait:number
}){
  const loaded=useRef<Awaited<ReturnType<PDFDocumentProxy['getPage']>>|null>(null)
  const host=useRef<HTMLDivElement>(null)
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    const node=host.current!
    const canvas=node.querySelector('canvas')
    if(canvas?.dataset.width===String(renderWidth)&&canvas.width*canvas.height<=pixels+8192)return
    let disposed=false,task:ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']>|undefined
    const timer=setTimeout(async()=>{
      try{
        const page=await doc.getPage(index+1)
        if(disposed)return
        loaded.current=page
        const base=page.getViewport({scale:1}),ratio=base.height/base.width
        setRatios(old=>old[index]===ratio?old:{...old,[index]:ratio})
        const scale=Math.min(Math.max(1,renderWidth*Math.min(2,devicePixelRatio||1)/base.width),Math.sqrt(pixels/(base.width*base.height)),8192/Math.max(base.width,base.height))
        const viewport=page.getViewport({scale})
        const next=document.createElement('canvas')
        next.width=viewport.width;next.height=viewport.height;next.dataset.width=String(renderWidth)
        next.setAttribute('aria-label','PDF 第 '+(index+1)+' 页')
        task=page.render({canvas:next,viewport})
        await task.promise
        if(!disposed){node.replaceChildren(next);setFailed(false);setReady(true)}
      }catch{if(!disposed){setFailed(true);setReady(true)}}
    },wait)
    return ()=>{clearTimeout(timer);disposed=true;task?.cancel()}
  },[doc,index,pixels,renderWidth,wait,setRatios,setReady])
  useEffect(()=>()=>{loaded.current?.cleanup()},[doc,index])
  return <><div ref={host}/>{failed&&<span role="alert">本页绘制失败</span>}</>
})

