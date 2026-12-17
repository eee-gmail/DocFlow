// Only called for an exclusively allocated new destination after the writer has stopped.
export async function removePartial(handle:FileSystemFileHandle,directory:FileSystemDirectoryHandle,
    bytes:number,modified:number|undefined,total:number){
  const current=await directory.getFileHandle(handle.name)
  if(!await handle.isSameEntry(current))throw Error('文件已替换')
  const f=await current.getFile()
  if(f.size>=total||f.size!==bytes||f.lastModified!==modified)throw Error('文件已变化或已完整')
  await directory.removeEntry(handle.name)
}
