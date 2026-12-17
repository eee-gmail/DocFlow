import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'

const digest = value => createHash('sha256').update(value).digest('hex')

test('isolated sessions, persisted chunks, merge, versioned writes, Range, ZIP and audit', { timeout: 45_000 }, async () => {
  const root = resolve(tmpdir())
  const data = await mkdtemp(resolve(root,'docflow-test-'))
  let processUnderTest, origin
  const start = async (offset = 0) => {
    origin = undefined
    processUnderTest=spawn(process.execPath,['server.mjs'],{env:{...process.env,DOCFLOW_PORT:'0',DOCFLOW_DATA:data,DOCFLOW_ORIGIN:'',
      DOCFLOW_CLOCK_OFFSET_MS:String(offset),DOCFLOW_MAINTENANCE_MS:'1000'},stdio:['ignore','pipe','inherit']})
    for await (const chunk of processUnderTest.stdout) {
      const port = /port:\s*(\d+)/.exec(chunk.toString())?.[1]
      if(port) { origin='http://127.0.0.1:'+port+'/api/v1'; break }
    }
    assert.ok(origin)
  }
  const stop = async () => {
    if (!processUnderTest || processUnderTest.exitCode !== null) return
    const exit = once(processUnderTest,'exit')
    processUnderTest.kill()
    await exit
  }
  async function call(session, method, path, body, status, headers = {}) {
    const response = await fetch(origin+path,{method,headers:{...session?.headers,
      ...(body && !(body instanceof Buffer) ? {'Content-Type':'application/json'} : {}),
      'Idempotency-Key':randomUUID(),...headers},body:body instanceof Buffer?body:body?JSON.stringify(body):undefined})
    if (response.status !== status) assert.fail(method+' '+path+' expected '+status+' got '+response.status+' '+await response.text())
    return response
  }
  async function login(username) {
    const r=await call(null,'POST','/auth/login',{username,password:'demo123'},200)
    return {headers:{Cookie:r.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':r.headers.get('x-csrf-token')}}
  }
  const get = async (s,p,status=200) => (await call(s,'GET',p,null,status)).json()
  const init = async (s,p,name,bytes,rest={}) => (await call(s,'POST','/uploads/init',
    {projectId:p,name,size:bytes.length,sha256:digest(bytes),chunkSize:5*1024**2,...rest},200)).json()
  const chunk = (s,t,index,bytes,status=204) => call(s,'PUT','/uploads/'+t.uploadId+'/chunks/'+index,bytes,status,{'X-Chunk-SHA256':digest(bytes),'Content-Type':'application/octet-stream'})
  const complete = (s,t) => call(s,'POST','/uploads/'+t.uploadId+'/complete',null,202)
  const poll = async (s,path,done) => {
    for(let n=0;n<60;n++) {const result=await get(s,path);if(done(result))return result;await wait(100)}
    assert.fail('timeout '+path)
  }
  try {
    await start()
    const a=await login('sponsor_a'), b=await login('sponsor_b'), reviewer=await login('reviewer')
    assert.deepEqual(await Promise.all([a,b,reviewer].map(async s=>(await get(s,'/projects')).length)),[2,2,4])
    await get(a,'/projects/p-003',404)
    await get(a,'/audit-logs',403)
    await get(a,'/auth/me')
    const p='p-001', bytes=Buffer.alloc(5*1024**2+127,0x6a)
    const part=bytes.subarray(0,5*1024**2), tail=bytes.subarray(part.length)
    const t=await init(a,p,'sample.bin',bytes,{relativePath:'folder/sample.bin'})
    await chunk(a,t,0,part);await chunk(a,t,0,part)
    await chunk(a,t,1,Buffer.from('bad'),422)
    await stop();await start()
    assert.deepEqual((await get(a,'/uploads/'+t.uploadId)).uploadedChunks,[0])
    await chunk(a,t,1,tail)
    await complete(a,t)
    const merged=await poll(a,'/uploads/'+t.uploadId,x=>x.status!=='MERGING')
    assert.equal(merged.status,'COMPLETED')
    assert.equal(merged.file.sha256,digest(bytes))
    const f=merged.file
    const vf={fileId:f.id,version:f.version}
    const dup=await init(a,p,'copy.bin',bytes)
    assert.equal(dup.file.id,f.id);assert.equal(dup.duplicate,true)
    const different=Buffer.from('different bytes')
    const alt=await init(a,p,'copy.bin',different)
    await chunk(a,alt,0,different);await complete(a,alt)
    const copy=await poll(a,'/uploads/'+alt.uploadId,x=>x.status!=='MERGING')
    assert.equal(copy.status,'COMPLETED')
    const other=await init(b,'p-004','sample.bin',bytes)
    assert.equal(other.status,'UPLOADING')
    await call(b,'DELETE','/uploads/'+other.uploadId,null,204)
    await call(a,'POST','/uploads/init',{projectId:'p-001',name:'blocked',size:2,sha256:digest('ok'),chunkSize:5*1024**2},403,{'X-CSRF-Token':''})
    const submitted=await (await call(a,'POST','/projects/'+p+'/submit',{files:[vf]},200)).json()
    assert.equal(submitted[0].state,'SUBMITTED')
    assert.equal(submitted[0].submissionMethod,'MANUAL')
    assert.equal((await init(a,p,'again.bin',bytes)).file.id,f.id)
    await call(a,'POST','/transfer-events',{projectId:p,action:'UPLOAD_PAUSE',name:'sample.bin',taskId:t.uploadId,bytes:0},200)
    const uid=(await get(a,'/auth/me')).id
    assert.ok((await get(reviewer,'/audit-logs?action=UPLOAD_PAUSE&userId='+uid.slice(0,2))).total)
    await call(a,'DELETE','/files/'+f.id,null,409,{'If-Match':'"2"'})
    await call(a,'GET','/files/'+f.id+'/content',null,403)
    const download=await (await call(reviewer,'POST','/downloads',{files:[{...vf,version:2}]},201)).json()
    const content='/files/'+f.id+'/content'
    const url=content+'?mode=download&downloadId='+download.id
    await call(reviewer,'GET',content+'?mode=download',null,403)
    await call(reviewer,'GET',content+'?mode=preview&downloadId='+download.id,null,422)
    await call(reviewer,'HEAD',content+'?mode=unknown',null,422)
    const head=await call(reviewer,'HEAD',url,null,200)
    const etag=head.headers.get('etag')
    assert.equal(head.headers.get('x-file-sha256'),digest(bytes))
    const lo=await call(reviewer,'GET',url,null,206,{Range:'bytes=0-11','If-Range':etag})
    assert.equal(lo.headers.get('content-range'),`bytes 0-11/${bytes.length}`)
    const hi=await call(reviewer,'GET',url,null,206,{Range:'bytes=12-','If-Range':etag})
    assert.equal(digest(Buffer.concat([Buffer.from(await lo.arrayBuffer()),Buffer.from(await hi.arrayBuffer())])),digest(bytes))
    const invalid=await call(reviewer,'GET',url,null,416,{Range:'bytes='+bytes.length+'-'})
    assert.equal(invalid.headers.get('content-range'),'bytes */'+bytes.length)
    const fallback=await call(reviewer,'GET',url,null,200,{Range:'bytes=1-','If-Range':'"obsolete"'})
    assert.equal(digest(Buffer.from(await fallback.arrayBuffer())),digest(bytes))
    const archive=await (await call(reviewer,'POST','/downloads',{files:[{...vf,version:2},{fileId:copy.file.id,version:1}]},201)).json()
    const ready=await poll(reviewer,'/downloads/'+archive.id,x=>x.status!=='BUILDING')
    assert.equal(ready.status,'READY')
    const zipped=await call(reviewer,'GET','/downloads/'+archive.id+'/archive',null,200)
    assert.equal(Buffer.from(await zipped.arrayBuffer()).subarray(0,4).toString('hex'),'504b0304')
    const endpoint='/projects/'+p+'/return-files'
    const original={...vf,version:2}
    const request={phase:'ACCEPTANCE',files:[original],reason:'请补签'}
    const until=new Date(Date.parse((await get(a,'/projects/'+p)).effectiveClosesAt)+3600000).toISOString()
    await call(reviewer,'POST','/projects/'+p+'/upload-window',{until,reason:'测试延期'},201)
    await call(a,'POST','/uploads/init',{projectId:p,name:'locked.bin',size:bytes.length,sha256:digest(bytes),chunkSize:5*1024**2,replace:original},409)
    await call(a,'POST',endpoint,request,403)
    await call(reviewer,'POST',endpoint,{...request,phase:'REGISTRATION'},409)
    await call(reviewer,'POST',endpoint,{...request,files:[vf]},412)
    await call(reviewer,'POST',endpoint,{...request,files:[original,{fileId:copy.file.id,version:1}]},409)
    const key={'Idempotency-Key':randomUUID()}
    const ret=async()=> (await call(reviewer,'POST',endpoint,request,200,key)).json()
    const [draft]=await ret()
    assert.deepEqual(await ret(),[draft])
    assert.equal(draft.returnOfFileId,f.id)
    assert.equal(draft.state,'SAVED')
    assert.equal(draft.submittedAt,undefined)
    await call(reviewer,'POST',endpoint,request,409)
    await call(a,'DELETE','/files/'+draft.id,null,204,{'If-Match':'"1"'})
    assert.ok(!(await get(a,'/projects/'+p+'/files')).some(x=>[draft.id,f.id].includes(x.id)))
    assert.equal((await get(reviewer,'/audit-logs?projectId='+p+'&action=RETURN')).total,1)
    const second=await init(a,p,'second.bin',bytes)
    const submitOne=async file=>(await (await call(a,'POST','/projects/'+p+'/submit',{files:[{fileId:file.id,version:file.version}]},200)).json())[0]
    const sendBack=async file=>(await (await call(reviewer,'POST',endpoint,{...request,files:[{fileId:file.id,version:file.version}]},200)).json())[0]
    const again=await sendBack(await submitOne(second.file))
    const changed=await init(a,p,'changed.bin',bytes,{replace:{fileId:again.id,version:1}})
    assert.equal(changed.file.returnOfFileId,second.file.id)
    const resub=await submitOne(changed.file)
    assert.equal(resub.bytesChanged,false)
    const pending=await sendBack(resub)
    assert.ok((await get(a,'/notifications')).some(n=>n.action==='RETURN'))
    assert.ok(!(await get(b,'/notifications')).some(n=>n.projectId===p))
    const revision=Buffer.from('material update')
    const diff=await init(a,p,'revision.bin',revision)
    await chunk(a,diff,0,revision);await complete(a,diff)
    const revisionDoc=await poll(a,'/uploads/'+diff.uploadId,x=>x.status==='COMPLETED')
    const draft2=await sendBack(await submitOne(revisionDoc.file))
    const actualChange=Buffer.from('updated bytes')
    const revised=await init(a,p,'revision.bin',actualChange,{replace:{fileId:draft2.id,version:1}})
    await chunk(a,revised,0,actualChange);await complete(a,revised)
    const row2=await poll(a,'/uploads/'+revised.uploadId,x=>x.status==='COMPLETED')
    assert.equal((await submitOne(row2.file)).bytesChanged,true)
    const closed={projectId:'p-003',name:'late.bin',size:2,sha256:digest('ok'),chunkSize:5*1024**2}
    await call(b,'POST','/uploads/init',closed,403)
    await call(reviewer,'POST','/projects/p-003/upload-window',{until:new Date(Date.now()+3600_000).toISOString(),reason:'预演补件'},201)
    assert.equal((await get(b,'/projects/p-003')).canUpload,true)
    await call(b,'POST','/uploads/init',closed,200)
    const created=await (await call(reviewer,'POST','/projects',{code:'QA',name:'QA 项目',issuer:'QA',organizationId:'A',
      acceptedAt:new Date(Date.now()-3600_000).toISOString()},201)).json()
    const edited=await (await call(reviewer,'PATCH','/projects/'+created.id,{name:'已编辑',issuer:'QA',version:created.version},200)).json()
    await call(reviewer,'PATCH','/projects/'+created.id,{name:'版本过时',issuer:'QA',version:created.version},412)
    await call(reviewer,'POST','/projects/'+created.id+'/phase',{registrationAt:new Date(Date.now()-60_000).toISOString(),version:edited.version},200)
    const logs=await get(reviewer,'/audit-logs?projectId=p-001&action=DOWNLOAD')
    assert.equal(logs.total,3)
    const expiry = Date.parse((await get(a,'/projects/p-001')).effectiveClosesAt)
    const resumable = await init(b,'p-003','resume.bin',bytes)
    await chunk(b,resumable,0,part)
    const fullBytes = Buffer.from('ready before cutoff')
    const full = await init(b,'p-003','full.bin',fullBytes)
    await chunk(b,full,0,fullBytes)
    const user = await get(b,'/auth/me')
    await stop()
    // Simulate a restart after complete was accepted but before publication.
    const fixture = new DatabaseSync(resolve(data,'metadata.sqlite'))
    try {
      const row = fixture.prepare('SELECT payload FROM uploads WHERE id=?').get(full.uploadId)
      const merging = {...JSON.parse(row.payload),status:'MERGING',mergeContext:{user,requestId:randomUUID()}}
      fixture.prepare('UPDATE uploads SET payload=? WHERE id=?').run(JSON.stringify(merging),full.uploadId)
    } finally { fixture.close() }
    await start(2*3600_000)
    const owner = await login('sponsor_b')
    const reviewerLater = await login('reviewer')
    const taskPath = '/uploads/'+resumable.uploadId
    const recovered = await poll(owner,'/uploads/'+full.uploadId,x=>x.status!=='MERGING')
    assert.equal(recovered.status,'UPLOADING')
    assert.equal(recovered.errorCode,'UPLOAD_WINDOW_CLOSED')
    assert.deepEqual(recovered.uploadedChunks,[0])
    assert.equal((await get(owner,'/projects/p-003/files')).some(f=>f.name==='full.bin'),false)
    const denied = await call(owner,'PUT',taskPath+'/chunks/1',tail,403,{'Content-Type':'application/octet-stream','X-Chunk-SHA256':digest(tail)})
    assert.equal((await denied.json()).code,'UPLOAD_WINDOW_CLOSED')
    await call(owner,'POST',taskPath+'/complete',null,403)
    const paused = await get(owner,taskPath)
    assert.equal(paused.status,'UPLOADING')
    assert.equal(paused.errorCode,'UPLOAD_WINDOW_CLOSED')
    assert.deepEqual(paused.uploadedChunks,[0])
    await call(reviewerLater,'POST','/projects/p-003/upload-window',{until:new Date(Date.now()+4*3600_000).toISOString(),reason:'恢复原任务'},201)
    assert.equal((await get(owner,taskPath)).errorCode,undefined)
    await complete(owner,full)
    const published = await poll(owner,'/uploads/'+full.uploadId,x=>x.status!=='MERGING')
    assert.equal(published.file.sha256,digest(fullBytes))
    assert.equal((await get(owner,'/projects/p-003/files')).filter(f=>f.name==='full.bin').length,1)
    await chunk(owner,resumable,1,tail)
    await complete(owner,resumable)
    const resumed = await poll(owner,taskPath,x=>x.status!=='MERGING')
    assert.equal(resumed.file.sha256,digest(bytes))
    assert.equal(resumed.uploadId,resumable.uploadId)
    // Jump the isolated fixture clock past the cutoff. Existing sessions expire, then reauthenticate.
    await stop();await start(expiry-Date.now()+60000)
    const reviewerAfter=await login('reviewer')
    const savedAfter=await poll(reviewerAfter,'/projects/p-001/files',xs=>[copy.file.id,pending.id].every(id=>xs.some(row=>row.id===id && row.state==='SUBMITTED')))
    assert.equal(savedAfter.find(row=>row.id===copy.file.id).sha256,digest(different))
    assert.equal(savedAfter.find(row=>row.id===pending.id).submissionMethod,'AUTO')
    assert.equal((await get(reviewerAfter,'/audit-logs?projectId=p-001&action=AUTO_SUBMIT')).total,2)
    await call(reviewerAfter,'POST',endpoint,request,403)
    const aAfter=await login('sponsor_a')
    await call(aAfter,'POST','/auth/logout',null,204)
    await get(aAfter,'/auth/me',401)
  } finally {
    await stop()
    if (data.startsWith(root+sep+'docflow-test-')) await rm(data,{recursive:true,force:true})
  }
})

test('2 GiB upload and exact-range download', { skip:process.env.DOCFLOW_TEST_LARGE !== '1',timeout:240_000 }, async () => {
  const root=resolve(tmpdir()), data=await mkdtemp(resolve(root,'docflow-test-'))
  const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,DOCFLOW_PORT:'0',DOCFLOW_DATA:data,DOCFLOW_ORIGIN:'',DOCFLOW_CLOCK_OFFSET_MS:'0'},stdio:['ignore','pipe','inherit']})
  let origin
  try {
    for await (const chunk of child.stdout) {
      const port=/port:\s*(\d+)/.exec(chunk.toString())?.[1]
      if(port){origin='http://127.0.0.1:'+port+'/api/v1';break}
    }
    assert.ok(origin)
    async function http(headers,method,path,body,expected) {
      const r=await fetch(origin+path,{method,headers,body})
      assert.equal(r.status,expected,method+' '+path)
      return r
    }
    async function signIn(username) {
      const r=await http({'Content-Type':'application/json'},'POST','/auth/login',JSON.stringify({username,password:'demo123'}),200)
      return {Cookie:r.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':r.headers.get('x-csrf-token')}
    }
    const a=await signIn('sponsor_a'), reviewer=await signIn('reviewer')
    const bytes=Buffer.alloc(8*1024**2,73), size=2*1024**3, total=size/bytes.length
    const hash=createHash('sha256'), partHash=digest(bytes)
    for(let i=0;i<total;i++)hash.update(bytes)
    const sha256=hash.digest('hex')
    const mutation=(s)=>({...s,'Idempotency-Key':randomUUID(),'Content-Type':'application/json'})
    const t=await (await http(mutation(a),'POST','/uploads/init',JSON.stringify({projectId:'p-001',name:'2gib.bin',size,sha256,chunkSize:bytes.length}),200)).json()
    const uploadPath='/uploads/'+t.uploadId
    let index=0
    const uploadTo=until=>Promise.all(Array.from({length:3},async()=>{
      while(index<until) await http({...a,'X-Chunk-SHA256':partHash,'Content-Type':'application/octet-stream'},'PUT',uploadPath+'/chunks/'+index++,bytes,204)
    }))
    await uploadTo(37)
    const checkpoint=await (await http(a,'GET',uploadPath,undefined,200)).json()
    assert.deepEqual(checkpoint.uploadedChunks,Array.from({length:37},(_,i)=>i))
    await uploadTo(total)
    await http(a,'POST',uploadPath+'/complete',undefined,202)
    let result
    for(let i=0;i<240;i++){
      result=await (await http(a,'GET',uploadPath,undefined,200)).json()
      if(result.status!=='MERGING')break
      await wait(250)
    }
    assert.equal(result.status,'COMPLETED')
    const d=await (await http(mutation(reviewer),'POST','/downloads',JSON.stringify({files:[{fileId:result.file.id,version:1}]}),201)).json()
    const url='/files/'+result.file.id+'/content?downloadId='+d.id
    const downloadHash=createHash('sha256')
    let received=0
    const middle=823_123_457
    const etag='"'+sha256+'"'
    for(const [lo,hi] of [[0,middle-1],[middle,size-1]]) {
      const response=await http({...reviewer,Range:`bytes=${lo}-${hi}`,'If-Range':etag},'GET',url,undefined,206)
      assert.equal(response.headers.get('content-range'),`bytes ${lo}-${hi}/${size}`)
      for await (const chunk of response.body) {downloadHash.update(chunk);received+=chunk.byteLength}
    }
    assert.equal(received,size)
    assert.equal(downloadHash.digest('hex'),sha256)
  } finally {
    if(child.exitCode===null){const exit=once(child,'exit');child.kill();await exit}
    if(data.startsWith(root+sep+'docflow-test-'))await rm(data,{recursive:true,force:true})
  }
})
