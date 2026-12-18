const {login,assert,fs}=require('./common.cjs')
;(async()=>{
const internal=await login('internal'),a=await login('a'),b=await login('b')
const projects=await internal('/projects')
const get=code=>projects.find(p=>p.code===code)
const files=code=>internal('/projects/'+get(code).id+'/files')
const info={b:(await b('/projects')).map(p=>p.code),uploads:[],audit:[],registration:[],close:[]}
assert(info.b.every(code=>get(code).organizationId==='org-demo-b'))
assert(!info.b.includes('DEMO-A1'))
const shared=(await files('DEMO-A1'))[0]
for(const p of ['/projects/project-demo-a1','/projects/project-demo-a1/files','/files/'+shared.id+'/revisions'])await b(p,null,404)
for(const u of [a,b]){
for(const path of ['/files/'+shared.id+'/content?mode=preview','/files/'+shared.id+'/content?mode=download&downloadId=19b099b4-887e-4dab-98ad-c3b31b3770c4','/downloads/19b099b4-887e-4dab-98ad-c3b31b3770c4','/audit-logs'])await u(path,null,403)
await u('/downloads',{files:[{fileId:shared.id,version:shared.version}]},403)}
const attempts=await internal('/audit-logs?projectId='+get('QA-LARGE').id+'&action=UPLOAD_START&pageSize=100')
for(const f of await files('QA-LARGE')){
const log=attempts.items.find(r=>r.name===f.name&&r.bytes===f.size)
assert(log?.taskId)
const task=await a('/uploads/'+log.taskId)
assert.equal(task.status,'COMPLETED')
const item={name:f.name,size:f.size,sha256:f.sha256,taskId:log.taskId,total:task.totalChunks}
if(['transfer-2GiB.bin','pages-512MiB.pdf'].includes(f.name)){
const h=require('crypto').createHash('sha256')
for await(const chunk of fs.createReadStream('samples/'+f.name))h.update(chunk)
assert.equal(h.digest('hex'),f.sha256)}
info.uploads.push(item)}
for(const f of await files('QA-REG')){
if(f.state==='SUBMITTED')assert.equal((await internal('/files/'+f.id+'/verify',{})).sha256,f.sha256)
info.registration.push([f.name,f.phase,f.state])}
for(const f of await files('QA-CLOSE'))info.close.push([f.name,f.state])
for(const action of ['GRANT','AUTO_SUBMIT']){
const logs=await internal('/audit-logs?action='+action+'&projectId='+get('QA-CLOSE').id)
assert(logs.items.some(r=>r.result==='SUCCESS'))
info.audit.push([action,logs.total])}
console.log(info)
fs.writeFileSync('verified.json',JSON.stringify(info,null,2))
})()
