const {page,assert,fs}=require('./common.cjs')
const {chromium}=require('playwright-core')
;(async()=>{
const b=await chromium.launch({channel:'msedge'})
try{
const p=await page(b,'internal','QA-LARGE')
const c=await p.context().newCDPSession(p)
await c.send('Network.enable')
const requests={},steps=[]
c.on('Network.responseReceived',({requestId,response:r})=>{if(r.url.includes('mode=preview'))requests[requestId]={status:r.status,range:r.headers['Content-Range']||r.headers['content-range'],bytes:0}})
c.on('Network.dataReceived',e=>{if(requests[e.requestId])requests[e.requestId].bytes+=e.dataLength})
c.on('Network.loadingFailed',e=>{if(requests[e.requestId])requests[e.requestId].cancelled=e.canceled})
const btn=p.locator('tr').filter({hasText:'pages-512MiB.pdf'}).getByText('预览',{exact:true})
await btn.waitFor()
let prev=0
for(const n of [1,2,256,512]){
const start=Date.now()
if(n===1)await btn.click()
else if(n===2)await p.getByText('下一页',{exact:true}).last().click()
else{const input=p.getByLabel('跳到页码').last();await input.fill(String(n));await input.press('Enter')}
await p.locator('.reading-paper canvas[aria-label="PDF 第 '+n+' 页"]').first().waitFor({state:'attached',timeout:20000})
const ms=Date.now()-start
await p.waitForTimeout(1150)
const all=Object.values(requests),bytes=all.reduce((s,r)=>s+r.bytes,0)
steps.push({page:n,ms,rangeCount:all.filter(x=>x.status===206).length,bytes,delta:bytes-prev})
prev=bytes;console.log(steps.at(-1))
fs.writeFileSync('preview.json',JSON.stringify({steps,requests},null,2))}
assert(steps[0].rangeCount>0&&prev<537149520/4)
}finally{await b.close()}
})()
