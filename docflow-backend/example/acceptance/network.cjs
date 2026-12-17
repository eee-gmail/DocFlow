const {page,login,assert}=require('./common.cjs')
const {chromium}=require('playwright-core')
;(async()=>{
const a=await login('a')
const pr=(await a('/projects')).find(t=>t.code==='QA-LARGE')
const browser=await chromium.launch({channel:'msedge'})
try{
const p=await page(browser,'a',pr.code)
const file={name:'network-'+Date.now()+'.bin',mimeType:'application/octet-stream',buffer:require('crypto').randomBytes(25*1024**2)}
const put=[]
let id
p.on('response',async r=>{
if(r.url().endsWith('/uploads/init'))id=(await r.json()).uploadId
if(r.url().includes('/chunks/')&&r.ok())put.push(r.url().split('/').pop())})
await p.getByText('上传设置',{exact:true}).click()
await p.getByLabel('并发分片数').fill('1');await p.getByLabel('并发分片数').blur()
const first=p.waitForResponse(r=>r.url().endsWith('/chunks/0'))
await p.locator('.slot input[type=file]:not([webkitdirectory])').setInputFiles(file)
await first
await p.context().setOffline(true)
const before=await a('/uploads/'+id)
console.log('offline after',before.uploadedChunks)
await p.waitForTimeout(30000)
await p.context().setOffline(false)
await p.waitForTimeout(5000)
const after=await a('/uploads/'+id)
console.log(after.status,after.uploadedChunks,put)
assert.equal(after.status,'COMPLETED')
assert.equal(after.file.sha256,require('crypto').createHash('sha256').update(file.buffer).digest('hex'))
assert.equal(new Set(put).size,put.length)
}finally{await browser.close()}
})()
