const {page,assert,login}=require('./common.cjs')
const {chromium}=require('playwright-core')
;(async()=>{
 const api=await login('internal')
 const pr=(await api('/projects')).find(p=>p.code==='QA-LARGE')
 const f=(await api('/projects/'+pr.id+'/files')).find(f=>f.name.startsWith('network-')&&f.size===25*1024**2)
 assert(f)
 const browser=await chromium.launch({channel:'msedge'})
 try{
 for(const mode of ['active','paused','changed']){
 const p=await page(browser,'internal',pr.code)
 const ranges=[]
 let reload=false
 await p.evaluate(()=>{window.showDirectoryPicker=()=>navigator.storage.getDirectory()})
 await p.route('**/content?mode=download*',async r=>{
   const h=r.request().headers().range
   if(h){
     if(reload)ranges.push(h)
     if(!reload&&h.startsWith('bytes=16777216-')){await new Promise(resolve=>setTimeout(resolve,12000));return r.abort().catch(()=>{})}
   }
   await r.continue()
 })
 await p.locator('tr').filter({hasText:f.name}).getByText('下载',{exact:true}).click()
 await p.locator('nav button').nth(1).click()
 await p.locator('article.transfer').getByText(/16.00 MB/).first().waitFor()
 if(mode==='paused'){
 await p.getByText('暂停',{exact:true}).first().click()
 await p.getByText('继续',{exact:true}).first().waitFor()
 }
 if(mode==='changed')await p.evaluate(async name=>{
 const dir=await navigator.storage.getDirectory(),h=await dir.getFileHandle(name)
 const w=await h.createWritable();await w.write('preserve');await w.close()
 },f.name)
 reload=true
 await p.reload()
 await p.locator('nav button').nth(1).click()
 if(mode==='paused'){
 await p.getByText('继续',{exact:true}).first().waitFor()
 assert(!ranges.length)
 await p.getByText('继续',{exact:true}).first().click()
 }
 try{await p.getByText(mode==='changed'?'本地文件已变化':'已校验',{exact:false}).first().waitFor({timeout:15000})}
 catch(e){console.log(await p.locator('main').innerText(),ranges);throw e}
 const info=await p.evaluate(async name=>{
 const file=await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile()
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('')
 const db=await new Promise(resolve=>{const r=indexedDB.open('docflow-downloads');r.onsuccess=()=>resolve(r.result)})
 const count=s=>new Promise(resolve=>{const r=db.transaction(s).objectStore(s).count();r.onsuccess=()=>resolve(r.result)})
 return {hash,size:file.size,tasks:await count('tasks'),parts:await count('parts')}
 },f.name)
 console.log(mode,ranges,info)
 if(mode==='changed'){assert.equal(info.size,8);assert.equal(ranges.length,0)}
 else{assert.equal(info.hash,f.sha256);assert.equal(ranges[0],'bytes=16777216-25165823')}
 assert.equal(info.parts+info.tasks,0)
 if(mode!=='changed'){
   await p.reload()
   await p.locator('nav button').nth(1).click()
   await p.getByText('已校验',{exact:true}).first().waitFor()
   assert.equal(ranges.length,2)
 }
 await p.close()
 }
 }finally{await browser.close()}
})()
