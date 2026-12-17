const handles=new WeakMap<File,FileSystemFileHandle>()
export const hasSourceHandle=(file:File)=>handles.has(file)
type Directory=FileSystemDirectoryHandle & {values():AsyncIterableIterator<FileSystemHandle>}
const picker=window as Window & {showOpenFilePicker?:(opts:{multiple:boolean})=>Promise<FileSystemFileHandle[]>;showDirectoryPicker?:()=>Promise<Directory>}
export const canPick=(folder:boolean)=>window.isSecureContext&&!!(folder?picker.showDirectoryPicker:picker.showOpenFilePicker)&&'indexedDB' in window
export async function chooseSources(folder:boolean){
  const entries=folder?[await picker.showDirectoryPicker!()]:await picker.showOpenFilePicker!({multiple:true})
  return filesFromHandles(entries)
}
export async function filesFromHandles(entries:FileSystemHandle[]){
  const files:File[]=[]
  async function add(h:FileSystemFileHandle,path=''){
    const f=await h.getFile()
    if(path)Object.defineProperty(f,'webkitRelativePath',{value:path+f.name})
    handles.set(f,h);files.push(f)
  }
  async function visit(dir:Directory,path:string){
    for await(const h of dir.values()){
      if(h.kind==='directory')await visit(h as Directory,path+h.name+'/')
      else await add(h as FileSystemFileHandle,path)
    }
  }
  for(const h of entries){
    if(h.kind==='directory')await visit(h as Directory,h.name+'/')
    else await add(h as FileSystemFileHandle)
  }
  return files
}
let db:Promise<IDBDatabase>|undefined
async function access(key:string,mode:'get'|'put'|'delete',value?:FileSystemFileHandle){
  db??=new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open('docflow-sources',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('sources')
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)
  })
  const store=(await db).transaction('sources',mode==='get'?'readonly':'readwrite').objectStore('sources')
  return new Promise<FileSystemFileHandle|undefined>((resolve,reject)=>{
    const req=mode==='put'?store.put(value,key):mode==='delete'?store.delete(key):store.get(key)
    req.onsuccess=()=>resolve(req.result as FileSystemFileHandle|undefined);req.onerror=()=>reject(req.error)
  })
}
export function remember(key:string,f:File){
  const handle=handles.get(f)
  if(handle)void access(key,'put',handle).catch(()=>{})
}
export function forget(key:string){pending.delete(key);void access(key,'delete').catch(()=>{})}
type GrantedHandle=FileSystemFileHandle & {queryPermission():Promise<string>;requestPermission():Promise<string>}
const pending=new Map<string,GrantedHandle>()
async function readSource(handle:GrantedHandle){
  const file=await handle.getFile()
  handles.set(file,handle)
  return file
}
export function canAuthorize(key:string){return pending.has(key)}
export async function authorize(key:string){
  const h=pending.get(key)
  if(h&&await h.requestPermission()==='granted'){pending.delete(key);return readSource(h)}
}
export async function recover(key:string){
  const h=await access(key,'get') as GrantedHandle|undefined
  if(!h)return
  const permission=await h.queryPermission()
  if(permission==='granted')return readSource(h)
  if(permission==='prompt')pending.set(key,h)
}
