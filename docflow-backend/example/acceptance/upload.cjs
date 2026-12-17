const {page,login,project,assert}=require('./common.cjs')
const {chromium}=require('playwright-core')
;(async()=>{
const api=await login('internal'),pr=await project(api,'QA-LARGE','大文件与预览验收')
const b=await chromium.launch({channel:'msedge'})
try{
const p=await page(b,'a',pr.code)
const body=()=>p.locator('main').innerText()
let done=new Set(),resumed=false,duplicate=[],requests=0
p.on('response',r=>{if(r.url().includes('/chunks/')&&r.ok()){const n=r.url().split('/').pop();if(resumed&&done.has(n))duplicate.push(n);done.add(n);requests++}else if(r.status()>=400)console.log(r.status(),r.url())})
for(const file of ['transfer-2GiB.bin','pages-512MiB.pdf']){
if((await api('/projects/'+pr.id+'/files')).some(f=>f.name===file))continue
done.clear();resumed=false;requests=0
const start=Date.now()
await p.locator('.slot input[type=file]:not([webkitdirectory])').setInputFiles('samples/'+file)
let next=0
for(let i=0;i<1200;i++){
await p.waitForTimeout(500)
if(done.size>=12&&!resumed){
await p.getByText('暂停',{exact:true}).first().click()
await p.waitForTimeout(1100)
console.log(file,'paused',done.size)
resumed=true
await p.getByText('继续',{exact:true}).first().click()}
if(i>=next){console.log(file,i,requests,(await body()).slice(220,370));next+=30}
if(i%5===0){let f=(await api('/projects/'+pr.id+'/files')).find(f=>f.name===file)
if(f){console.log(JSON.stringify({file,ms:Date.now()-start,requests,duplicate,sha256:f.sha256,size:f.size}));break}}
if(i===1199)throw Error('timeout')}
}
}finally{await b.close()}
})()
