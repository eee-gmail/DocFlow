import {readPart,saveDownload,type Source} from './downloadStore'

export class DownloadChanged extends Error {}
export const partSize=8*1024**2

async function checkTarget(source:Source){
  const file=await source.handle!.getFile()
  if(file.size===source.committed&&file.lastModified===source.modified)return
  // A reload may interrupt the transaction immediately after writer.close().
  if(file.size>source.committed&&file.size===source.bytes){
    let offset=source.committed
    while(offset<file.size){
      const part=new Uint8Array(await readPart(source,offset))
      const local=new Uint8Array(await file.slice(offset,offset+part.length).arrayBuffer())
      if(local.length!==part.length||!part.every((v,i)=>v===local[i]))throw new DownloadChanged('本地文件内容已变化，已停止写入')
      offset+=part.length
    }
    source.modified=file.lastModified
    source.committed=file.size
    await saveDownload(source)
    return
  }
  throw new DownloadChanged('本地文件已变化，已停止写入，请另选目标重新下载')
}

// Keep a single writable open: keepExistingData can copy the entire prefix
// each time it is opened. Journal only uncommitted parts for reload recovery.
export async function downloadWriter(source:Source,waiting:()=>void){
  const handle=source.handle!
  await checkTarget(source)
  const estimate=await navigator.storage.estimate().catch(()=>({quota:0,usage:0}))
  const available=Math.max(0,(estimate.quota??0)-(estimate.usage??0))
  // Leave room for the temporary destination, other tasks and browser overhead.
  const budget=Math.max(128*1024**2,Math.min(source.files[0].size,Math.floor(available/4)))
  let writer:FileSystemWritableFileStream|undefined
  let position=source.committed

  async function write(data:ArrayBuffer){
    writer??=await handle.createWritable({keepExistingData:source.committed>0})
    await writer.write({type:'write',position,data})
    position+=data.byteLength
  }

  async function commit(){
    if(!writer)return
    waiting()
    const current=await handle.getFile()
    if(current.size!==source.committed||current.lastModified!==source.modified)
      throw new DownloadChanged('写入期间本地文件被修改，已停止写入')
    await writer.close()
    writer=undefined
    const saved=await handle.getFile()
    if(saved.size!==position)throw new DownloadChanged('本地文件长度异常，已停止写入')
    source.modified=saved.lastModified
    source.committed=position
    await saveDownload(source)
  }

  async function abort(){
    await writer?.abort().catch(()=>{})
    writer=undefined
  }

  return {
    async restore(signal:AbortSignal){
      if(position===source.bytes)return
      waiting()
      try{
        while(position<source.bytes){
          signal.throwIfAborted()
          await write(await readPart(source,position))
        }
        await commit()
      }catch(error){await abort();throw error}
    },
    async append(data:ArrayBuffer){
      const next={...source,bytes:source.bytes+data.byteLength}
      try{
        await saveDownload(next,data)
      }catch(error){
        if(!(error instanceof DOMException&&error.name==='QuotaExceededError')||!writer)throw error
        await commit()
        await saveDownload({...source,bytes:next.bytes},data)
      }
      source.bytes=next.bytes
      try{
        await write(data)
        if(!source.committed||position-source.committed>=budget)await commit()
      }catch(error){await abort();throw error}
    },
    async finish(){
      try{await commit()}catch(error){await abort();throw error}
    }
  }
}
