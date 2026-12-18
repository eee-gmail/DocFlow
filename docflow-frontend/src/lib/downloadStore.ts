import type {Download,FileRow} from '../services/contract'

// Checkpoints do not need uploader details, review comments or decisions.
export type DownloadFile = Pick<FileRow,'projectId'|'id'|'version'|'sha256'|'size'|'relativePath'|'revisionNo'> & {folder?:string}
export type Source = {
  directory?:FileSystemDirectoryHandle; handle?:FileSystemFileHandle; modified?:number
  files:DownloadFile[]; job?:Download; key:string; requestKey?:string; etag?:string
  bytes:number; committed:number; active:boolean; owner:string
  error?:string; interrupted?:boolean; resumedAt?:number
}

let opening:Promise<IDBDatabase>|undefined
function database(){
  return opening??=new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('docflow-downloads',1)
    request.onupgradeneeded=()=>{
      request.result.createObjectStore('tasks').createIndex('owner','owner')
      request.result.createObjectStore('parts')
    }
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}
function result<T>(request:IDBRequest<T>){
  return new Promise<T>((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}
export async function listDownloads(owner:string):Promise<Source[]>{
  const db=await database()
  return result(db.transaction('tasks').objectStore('tasks').index('owner').getAll(owner))
}

export async function getDownload(owner:string,id:string):Promise<Source|undefined>{
  const db=await database()
  return result(db.transaction('tasks').objectStore('tasks').get([owner,id]))
}

// Offset and pending bytes must survive or roll back together. The destination
// file is replaced atomically on close, not on each writable.write().
export async function saveDownload(source:Source,part?:ArrayBuffer,remove=false){
  const db=await database()
  const key=[source.owner,source.key]
  const tx=db.transaction(['tasks','parts'],'readwrite')
  const tasks=tx.objectStore('tasks'),parts=tx.objectStore('parts')
  try{
    if(remove)tasks.delete(key)
    else tasks.put(source,key)
    if(part)parts.put(part,[...key,source.bytes-part.byteLength])
    if(remove||source.committed===source.bytes)
      parts.delete(IDBKeyRange.bound([...key,0],[...key,Number.MAX_SAFE_INTEGER]))
  }catch(e){tx.abort();throw e}
  return new Promise<void>((resolve,reject)=>{
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error??new Error('下载进度保存失败'))
  })
}
export async function readPart(source:Source,offset:number):Promise<ArrayBuffer>{
  const db=await database()
  const data=await result(db.transaction('parts').objectStore('parts').get([source.owner,source.key,offset]))
  if(!(data instanceof ArrayBuffer)||!data.byteLength||offset+data.byteLength>source.bytes)
    throw Error('浏览器中的分段记录不完整，请重新下载')
  return data
}
