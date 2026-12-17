const {chromium}=require('playwright-core')
const {login,assert,fs,origin}=require('./common.cjs')
const path=require('path'),os=require('os')
;(async()=>{
const a=await login('a')
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'docflow-reopen-'))
const name='reopen-'+Date.now()+'.bin'
const file={name,mimeType:'application/octet-stream',buffer:require('crypto').randomBytes(17*1024**2)}
const start=async()=>{
const b=await chromium.launchPersistentContext(profile,{channel:'msedge',headless:true})
const p=b.pages()[0]||await b.newPage()
await p.goto(origin);await p.locator('[name=username],nav button').first().waitFor()
if(await p.locator('[name=username]').isVisible()){
await p.locator('[name=username]').fill('demo-reviewer-a')
const password=fs.readFileSync('../../.env.local','utf8').match(/DOCFLOW_DEMO_PASSWORD_A=(.+)/)[1].trim().replaceAll('"','')
await p.locator('[name=password]').fill(password)
await p.locator('[name=password]').press('Enter')}
await p.locator('nav button').first().waitFor({timeout:10000})
return {b,p}}
let ctx
try{
ctx=await start()
const p=ctx.p
await p.getByText('QA-LARGE',{exact:false}).first().click()
await p.getByText('进入项目',{exact:true}).first().click()
await p.getByText('上传设置',{exact:true}).click()
await p.getByLabel('并发分片数').fill('1')
await p.getByLabel('并发分片数').blur()
await p.route('**/chunks/1',route=>route.abort())
const init=p.waitForResponse(r=>r.url().endsWith('/uploads/init'))
const first=p.waitForResponse(r=>r.url().endsWith('/chunks/0'))
await p.locator('.slot input[type=file]:not([webkitdirectory])').setInputFiles(file)
const id=(await (await init).json()).uploadId
await first
await p.getByText('暂停',{exact:true}).first().click()
await p.waitForTimeout(1300)
await ctx.b.close()
assert.deepEqual((await a('/uploads/'+id)).uploadedChunks,[0])
ctx=await start()
const q=ctx.p,parts=[]
q.on('request',r=>{if(r.url().includes('/chunks/'))parts.push(r.url().split('/').pop())})
await q.locator('nav button').nth(1).click()
const next=q.waitForResponse(r=>r.url().includes(id+'/chunks/1'),{timeout:20000})
await q.locator('article.transfer input[type=file]').first().setInputFiles(file)
await next
for(let i=0;i<60;i++){
await q.waitForTimeout(400)
const task=await a('/uploads/'+id)
if(task.status==='COMPLETED'){
assert.deepEqual([...parts].sort(),['1','2'])
assert.equal(task.file.sha256,require('crypto').createHash('sha256').update(file.buffer).digest('hex'))
console.log('reopen OK',id,parts)
return}}
throw Error('not completed')
}finally{await ctx?.b.close()}
})()


