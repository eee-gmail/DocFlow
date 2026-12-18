const {login,assert}=require('./common.cjs')
;(async()=>{
const internal=await login('internal')
const projects=await internal('/projects')
console.log('internal',projects.map(p=>p.code))
const qa=projects.filter(p=>['QA-LARGE','QA-CLOSE','QA-REG'].includes(p.code))
assert.equal(qa.length,3)
const oldTasks=[]
for(const p of qa){
 assert.equal(p.organizationId,'org-demo-qa')
 const files=await internal('/projects/'+p.id+'/files')
 console.log(p.code,files.length)
 assert(files.length>0)
 const logs=await internal('/audit-logs?action=UPLOAD_START&projectId='+p.id)
 for(const l of logs.items)if(l.taskId)oldTasks.push(l.taskId)
}
for(const role of ['a','b']){
 const api=await login(role)
 const visible=await api('/projects')
 console.log(role,visible.map(p=>p.code))
 assert(visible.every(p=>p.organizationId==='org-demo-'+role))
 assert(visible.some(p=>p.code==='DEMO-'+role.toUpperCase()+'1'))
 for(const p of qa){
   await api('/projects/'+p.id,null,404)
   await api('/projects/'+p.id+'/files',null,404)
   await api('/uploads/init',{projectId:p.id,name:'check.txt',size:1,sha256:'0'.repeat(64),chunkSize:8388608},404)
 }
 for(const id of oldTasks)await api('/uploads/'+id,null,404)
 console.log(role,'QA denied; old tasks checked',oldTasks.length)
}
})()
