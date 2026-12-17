const {login,iso,assert}=require('./common.cjs')
;(async()=>{
const minutes=Number(process.argv[2]||5)
assert(Number.isInteger(minutes)&&minutes>=1&&minutes<=60,'演示时长须为 1 至 60 分钟')
const internal=await login('internal')
const p=(await internal('/projects')).find(p=>p.code==='QA-CLOSE')
assert(p&&p.organizationId==='org-demo-a'&&p.name==='临期与自动提交','找不到临期验收项目')
if(Date.parse(p.effectiveClosesAt)>Date.now()){
console.log('当前窗口仍在开放，截止时间',new Date(p.effectiveClosesAt).toLocaleString('zh-CN'));return}
const until=iso(minutes*60000)
await internal('/projects/'+p.id+'/upload-window',{until,reason:'课堂演示到期自动提交'})
console.log('QA-CLOSE 已开放，请用演示用户 A 上传测试文件。到期前保留草稿。截止时间',new Date(until).toLocaleString('zh-CN'))
})()
