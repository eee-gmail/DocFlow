const {chromium}=require('playwright-core')
const {page,assert}=require('./common.cjs')
;(async()=>{
const b=await chromium.launch({channel:'msedge'})
try{
const p=await page(b,'internal','QA-LARGE')
await p.locator('nav button').nth(2).click()
await p.locator('select[name=action]').selectOption('UPLOAD_START')
await p.locator('select[name=projectId]').selectOption({label:'大文件与预览验收'})
const query=p.waitForResponse(r=>r.url().includes('audit-logs?')&&r.url().includes('UPLOAD_START'))
await p.getByText('查询',{exact:true}).click()
const items=(await (await query).json()).items
const f=items.find(f=>f.name==='transfer-2GiB.bin')
assert(f?.taskId&&f.bytes===2**31)
for(const view of ['时间线','表格']){
if(view==='时间线')await p.locator('.audit-trail details').filter({hasText:f.taskId}).locator('summary').click();if(view==='表格')await p.getByText('查看表格',{exact:true}).click()
await p.getByText(f.taskId,{exact:false}).first().waitFor()
console.log(view,f.name,f.taskId)}
}finally{await b.close()}
})()

