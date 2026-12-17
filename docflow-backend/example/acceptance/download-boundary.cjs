const {chromium}=require('playwright-core'),{page,assert}=require('./common.cjs')
;(async()=>{
const b=await chromium.launch({channel:'msedge'})
try{
const p=await page(b,'internal','QA-LARGE')
await p.evaluate(()=>window.showDirectoryPicker=()=>navigator.storage.getDirectory())
const name='transfer-2GiB.bin'
const size=()=>p.evaluate(async name=>(await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile()).size,name)
const block='bytes=150994944-'
let resumed=false
await p.route('**/content?mode=download*',r=>{if(!resumed&&r.request().headers().range?.startsWith(block))return;return r.continue()})
const boundary=p.waitForRequest(r=>r.headers().range?.startsWith(block),{timeout:90000})
await p.locator('tr').filter({hasText:name}).getByText('下载',{exact:true}).click()
await boundary
const committed=await size();assert(committed>0&&committed<=144*1024**2)
resumed=true
const next=p.waitForRequest(r=>!!r.headers().range)
await p.reload()
assert((await next).headers().range.startsWith(block))
assert.equal(await size(),144*1024**2)
console.log('2 GiB: committed MiB',committed/1024**2,'resumed at 144 MiB')
await p.locator('nav button').nth(1).click()
await p.getByText('暂停',{exact:true}).first().click()
await p.getByText('继续',{exact:true}).first().waitFor()
p.on('dialog',d=>d.accept())
await p.getByText('取消',{exact:true}).first().click()
await p.locator('article.transfer').waitFor({state:'detached'})
console.log('cancel OK')
}finally{await b.close()}
})()
