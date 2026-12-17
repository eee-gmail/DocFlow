const {chromium}=require('playwright-core'),{page,assert}=require('./common.cjs')
;(async()=>{
const b=await chromium.launchPersistentContext('',{channel:'msedge',headless:true})
try{
const p=await page(b,'internal','QA-LARGE')
await p.evaluate(()=>{
 window.showDirectoryPicker=()=>navigator.storage.getDirectory()
 window.measure={gaps:[],writes:[],network:[]}
 let last
 const real=window.fetch
 window.fetch=async(u,o)=>{
   if(!o?.headers?.Range)return real(u,o)
   const start=performance.now(),offset=Number(o.headers.Range.split('=')[1].split('-')[0])/1048576
   if(last)measure.gaps.push([offset,Math.round(start-last)])
   const r=await real(u,o),read=r.arrayBuffer.bind(r)
   r.arrayBuffer=async()=>{const data=await read();last=performance.now();measure.network.push(Math.round(last-start));return data}
   return r
 }
 const proto=FileSystemFileHandle.prototype,open=proto.createWritable
 proto.createWritable=async function(opts){
   const start=performance.now(),writer=await open.call(this,opts),ready=performance.now(),close=writer.close.bind(writer)
   writer.close=async()=>{await close();measure.writes.push({size:(await this.getFile()).size/1048576,open:Math.round(ready-start),total:Math.round(performance.now()-start)})}
   return writer
 }
})
const full=process.argv.includes('--full')
const name=full?'pages-512MiB.pdf':'transfer-2GiB.bin'
await p.locator('tr').filter({hasText:name}).getByText('下载',{exact:true}).click()
await p.locator('nav button').nth(1).click()
if(full)await p.getByText('已校验',{exact:true}).first().waitFor({timeout:240000})
else await p.waitForFunction(()=>measure.gaps.length>=36,null,{timeout:150000})
const m=await p.evaluate(()=>measure)
const med=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)]
console.log(JSON.stringify({networkMedian:med(m.network),gapMedian:med(m.gaps.map(g=>g[1])),gaps:m.gaps.filter(([n])=>[8,136,264,392].includes(n)),maxGap:Math.max(...m.gaps.map(g=>g[1])),writes:m.writes,full}))
}finally{await b.close()}
})()
