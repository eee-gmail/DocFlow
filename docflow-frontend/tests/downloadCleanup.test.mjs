import {test} from 'node:test'
import assert from 'node:assert/strict'
import {removePartial} from '../src/lib/downloadCleanup.ts'
for(const [title,size,time,same,allowed] of [
 ['仅清理暂停的原残片',5,123,true,true],['保留同名新文件',5,123,false,false],
 ['保留已修改文件',5,456,true,false],['保留大小变化的文件',6,123,true,false],
 ['保留完整下载',10,123,true,false]
]){
  test(title,async()=>{
    let removed=false
    const h={name:'test.pdf',getFile:async()=>({size,lastModified:time}),isSameEntry:async()=>same}
    const dir={getFileHandle:async()=>h,removeEntry:async n=>{assert.equal(n,h.name);removed=true}}
    const op=removePartial(h,dir,size===10?10:5,123,10)
    if(allowed)await op
    else await assert.rejects(op)
    assert.equal(removed,allowed)
  })
}
