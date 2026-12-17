// Real Nginx/API and Edge file handles. Only the new, unfinished test upload is cancelled.
const {chromium}=require('playwright-core')
const {login,assert,fs,origin}=require('./common.cjs')
;(async()=>{
const api=await login('a')
const browser=await chromium.launch({channel:'msedge'})
try {
for(const mode of ['unchanged','changed','reselected']){
 const p=await browser.newPage()
 p.setDefaultTimeout(12000)
 const name='check-'+crypto.randomUUID()+'.bin'
 let phase=0,id
 const puts=[]
 await p.addInitScript(name=>{
   window.hashWorkers=0
   window.Worker=class extends Worker{constructor(url,...args){super(url,...args);if(String(url).includes('hash.worker'))window.hashWorkers++}}
   window.source=async()=> (await navigator.storage.getDirectory()).getFileHandle(name,{create:true})
   window.showOpenFilePicker=async()=>[await window.source()]
   window.makeFile=async marker=>{
     const w=await (await window.source()).createWritable()
     await w.write(name+marker);await w.truncate(17*1024**2);await w.close()
   }
 },name)
 await p.route('**/chunks/*',async r=>{
   const n=Number(r.request().url().split('/').pop())
   puts.push([phase,n])
   if(n>phase)return r.abort()
   return r.continue()
 })
 try{
 await p.goto(origin)
 await p.locator('[name=username]').fill('demo-reviewer-a')
 await p.locator('[name=password]').fill(fs.readFileSync('../../.env.local','utf8').match(/DOCFLOW_DEMO_PASSWORD_A=(.+)/)[1].trim().replaceAll('"',''))
 await p.locator('[name=password]').press('Enter')
 await p.getByText('QA-LARGE',{exact:false}).first().click()
 await p.getByText('进入项目',{exact:true}).first().click()
 await p.getByText('上传设置',{exact:true}).click()
 await p.getByLabel('并发分片数').fill('1');await p.getByLabel('并发分片数').blur()
 await p.evaluate(()=>window.makeFile('A'))
 const init=p.waitForResponse(r=>r.url().endsWith('/uploads/init'))
 const first=p.waitForResponse(r=>r.url().endsWith('/chunks/0'))
 await p.getByText('选择文件',{exact:true}).first().click()
 id=(await (await init).json()).uploadId
 assert.equal((await first).status(),204)
 assert.equal(await p.evaluate(()=>window.hashWorkers),1)
 await p.waitForTimeout(950)
 if(mode==='changed')await p.evaluate(()=>window.makeFile('B'))
 if(mode==='reselected')await p.evaluate(()=>new Promise(resolve=>{const r=indexedDB.open('docflow-sources');r.onsuccess=()=>{const t=r.result.transaction('sources','readwrite');t.objectStore('sources').clear();t.oncomplete=()=>resolve(true)}}))
 phase=1
 const second=mode==='changed'?null:p.waitForResponse(r=>r.url().includes(id+'/chunks/1'))
 await p.reload()
 await p.locator('nav button').nth(1).click()
 if(mode==='reselected'){
   await p.locator('article.transfer input[type=file]').first().evaluate(async input=>{
     const dt=new DataTransfer();dt.items.add(await (await window.source()).getFile());input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}))
   })
 }
 if(second)assert.equal((await second).status(),204)
 else await p.getByText('内容与原任务不同',{exact:false}).first().waitFor()
 const workers=await p.evaluate(()=>window.hashWorkers)
 console.log(mode,workers,puts,(await api('/uploads/'+id)).uploadedChunks)
 assert.equal(workers,mode==='unchanged'?0:1)
 assert(!puts.some(([ph,n])=>ph===1&&(n===0||mode==='changed')))
 }finally{
 if(id)await p.evaluate(async id=>{
 const token=(await fetch('/api/v1/auth/me')).headers.get('X-CSRF-Token')
 const res=await fetch('/api/v1/uploads/'+id,{method:'DELETE',headers:{'X-CSRF-Token':token}})
 if(!res.ok)throw Error('cancel '+res.status)
 },id)
 await p.close()
 }
}
}finally{await browser.close()}
})()
