import type {PagePosition} from './Preview'
import type {FileRow} from './services/contract'

export type Layout='before'|'after'|'split'|'swipe'
export type Place={
  current:PagePosition
  previous?:PagePosition
  layout:Layout
  delta:number
  right:number
  left:number
  film:boolean
  comments:boolean
  selected:string
  read:string[]
  sync:boolean
  link:boolean
  mark:boolean
}

// Only keep reading coordinates and UI state in this tab. Never cache the
// document, reviewer text, replies, or decisions in storage.
function key(userId:string,file:FileRow){
  return ['docflow-review',userId,file.projectId,file.id,file.version,file.sha256,file.returnOfFileId].join(':')
}
function validPosition(p:PagePosition){
  return p&&Number.isInteger(p.page)&&p.page>=1&&p.offset>=0&&p.offset<=1&&p.pan>=0&&p.pan<=1
}
export function loadPlace(userId:string,file:FileRow):Place|undefined{
  try{
    const raw=sessionStorage.getItem(key(userId,file))
    if(!raw)return
    const saved:Place=JSON.parse(raw)
    if(!validPosition(saved.current)||(saved.previous&&!validPosition(saved.previous))||
      !Number.isInteger(saved.delta)||!['before','after','split','swipe'].includes(saved.layout)||
      !Array.isArray(saved.read)||![saved.left,saved.right].every(z=>Number.isFinite(z)&&z>=50&&z<=250))return
    return saved
  }catch{return}
}
export function savePlace(userId:string,file:FileRow,place:Place){
  try{sessionStorage.setItem(key(userId,file),JSON.stringify(place))}catch{/* Browsers may disable session storage. */}
}
export function reviewPage(userId:string,file:FileRow){
  return loadPlace(userId,file)?.current.page
}
