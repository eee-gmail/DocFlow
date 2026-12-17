import {Fragment,useEffect,useState} from 'react'
import type {PageControl} from './Preview'
import type {Annotation} from './services/annotations'

type Document=PageControl['doc']
export type Box={text:string;x:number;y:number;width:number;height:number}
export type Draft={page:number;x?:number;y?:number}

async function extract(doc:Document,page:number){
  const sheet=await doc.getPage(page),view=sheet.getViewport({scale:1})
  const {items}=await sheet.getTextContent()
  const boxes:Box[]=[]
  for(const item of items){
    if(!('str' in item)||!item.str.trim())continue
    const [a,b,,,x0,y0]=item.transform
    const length=Math.hypot(a,b)||1
    const h=item.height||length
    // PDF text origins are on the baseline. Transform the diagonal to the
    // same viewport as the canvas, including 90° and 180° page rotations.
    const [x,y]=view.convertToViewportPoint(x0-b/length*h*.86,y0+a/length*h*.86)
    const [u,v]=view.convertToViewportPoint(x0+(a*item.width+b*h*.24)/length,y0+(b*item.width-a*h*.24)/length)
    boxes.push({text:item.str.trim(),x:Math.min(x,u)/view.width,y:Math.min(y,v)/view.height,
      width:Math.abs(u-x)/view.width,height:Math.abs(v-y)/view.height})
  }
  return boxes
}
const documents=new WeakMap<Document,Map<number,Promise<Box[]>>>()
export function textBoxes(doc:Document,page:number){
  const pages=documents.get(doc)??new Map<number,Promise<Box[]>>()
  documents.set(doc,pages)
  const found=pages.get(page)
  if(found)return found
  if(pages.size>=6)pages.delete(pages.keys().next().value!)
  const pending=extract(doc,page).catch(e=>{pages.delete(page);throw e})
  pages.set(page,pending)
  return pending
}

// Only highlight a matching quotation. A section label or a scanned page can
// still have a pin, without implying that PDF text was found underneath it.
function matchQuote(boxes:Box[],note:Annotation){
  const quote=note.quote?.replace(/\s/g,'')
  if(!quote||!boxes.length)return []
  const parts=boxes.map(box=>box.text.replace(/\s/g,''))
  const text=parts.join('')
  const start=text.indexOf(quote)
  if(start<0)return []
  let pos=0,match=start
  if(text.indexOf(quote,start+1)>=0){
    if(note.y==null||note.x==null)return []
    const anchor=boxes.findIndex(box=>note.y!>=box.y-.005&&note.y!<=box.y+box.height+.005&&
      note.x!>=box.x-.005&&note.x!<=box.x+box.width+.005)
    if(anchor<0)return []
    const origin=parts.slice(0,anchor).join('').length
    match=text.indexOf(quote,Math.max(0,origin-quote.length+1))
    if(match<0||match>=origin+parts[anchor].length)return []
  }
  const result:Box[]=[]
  for(const [i,box] of boxes.entries()){
    const size=parts[i].length,from=Math.max(0,match-pos),to=Math.min(size,match+quote.length-pos)
    if(from<to)result.push({...box,x:box.x+box.width*from/size,width:box.width*(to-from)/size})
    pos+=size
    if(pos>=match+quote.length)break
  }
  return result
}

type Props={
  doc?:Document;page:number;fileId:string;threads:Annotation[];selected:string
  draft?:Draft;pick:(point:Draft,excerpt?:string)=>void;choose:(note:Annotation)=>void
}
export function ReviewNotes({doc,page,fileId,threads,selected,draft,pick,choose}:Props){
  const [boxes,setBoxes]=useState<Box[]>([])
  const notes=threads.flatMap((t,i)=>t.fileId===fileId&&t.page===page?[{t,n:i+1}]:[])
  const needsText=!!draft||notes.some(({t})=>!!t.quote)
  useEffect(()=>{
    if(!doc||!needsText)return
    let live=true
    void textBoxes(doc,page).then(data=>{if(live)setBoxes(data)}).catch(()=>{})
    return ()=>{live=false}
  },[doc,page,needsText])
  if(draft)return <div className="rv-pick" title="点击页面设置批注位置" onClick={e=>{
    const r=e.currentTarget.getBoundingClientRect()
    const x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height
    const excerpt=boxes.find(box=>x>=box.x&&x<=box.x+box.width&&y>=box.y&&y<=box.y+box.height)?.text
    pick({page,x,y},excerpt?.slice(0,500))
  }}>{draft.page===page&&draft.x!=null&&<b style={{left:draft.x*100+'%',top:draft.y!*100+'%'}}>+</b>}</div>
  return <>{notes.map(({t,n},i)=>{
    const boxesToMark=matchQuote(boxes,t)
    const first=boxesToMark[0]
    const state=(selected===t.id?' rv-chosen':'')+(t.resolved?' rv-resolved':'')
    return <Fragment key={t.id}>
      {boxesToMark.map((box,j)=><button key={j} tabIndex={-1} className={'rv-fragment'+state}
        aria-label={'定位批注 '+n} title={t.quote} onClick={()=>choose(t)}
        style={{left:box.x*100+'%',top:box.y*100+'%',width:box.width*100+'%',height:box.height*100+'%'}}/>)}
      <button aria-label={'查看批注 '+n} title={t.text} className={'rv-pin'+state}
        style={{left:(first ? .958 : t.x??.958)*100+'%',top:(first?.y??t.y??.06+i*.04%0.85)*100+'%'}}
        onClick={()=>choose(t)}>{n}</button>
    </Fragment>
  })}</>
}
