const {page,login,assert,fs}=require('./common.cjs')
const {chromium}=require('playwright-core')
;(async()=>{
const browser=await chromium.launchPersistentContext('',{channel:'msedge',headless:true})
const native=process.argv.includes('--native')
try{
const p=await page(browser,'internal','QA-LARGE')
const cdp=await browser.browser().newBrowserCDPSession()
const samples=[]
let offset=0,paused=0,firstAfter=null,etag=false
p.on('response',r=>{if(r.status()===206&&r.url().includes('/content?')){
const range=r.headers()['content-range'];const m=/bytes (\d+)-(\d+)/.exec(range)
if(paused&&firstAfter===null)firstAfter=+m[1]
offset=+m[2]+1;etag=r.headers().etag===r.request().headers()['if-range']}})
async function sample(){
const ids=(await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(x=>x.id)
const rss=Number(require('child_process').execFileSync('powershell.exe',['-NoProfile','-Command','(Get-Process -Id '+ids.join(',')+' -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum'],{windowsHide:true,encoding:'utf8'}).trim())
const heap=await p.evaluate(()=>performance.memory.usedJSHeapSize)
samples.push({ms:Date.now()-start,offset,rss,heap});console.log(samples.at(-1))}
const start=Date.now()
await p.evaluate(native=>{window.showDirectoryPicker=native?undefined:()=>navigator.storage.getDirectory()},native)
await sample()
console.log(await p.evaluate(()=>navigator.storage.estimate()));const row=p.locator('tr').filter({hasText:'transfer-2GiB.bin'})
let dl
if(native)p.on('download',d=>{dl=d})
await row.getByText('下载',{exact:true}).click()
await p.locator('nav button').nth(1).click()
let finished=false
for(let i=0;i<500;i++){
await p.waitForTimeout(850)
const text=await p.locator('main').innerText()
if(native&&dl&&!dl.started){dl.started=true;dl.path().then(()=>finished=true)}
if(native&&!dl){const button=p.getByText('浏览器下载',{exact:true});if(await button.count())await button.first().click()}
if(!native&&offset>=100*1024**2&&!paused){
await p.getByText('暂停',{exact:true}).first().click()
await p.getByText('继续',{exact:true}).first().waitFor()
paused=offset;console.log('pause at',paused,text.slice(-110))
await p.getByText('继续',{exact:true}).first().click()}
if(i%3===0)await sample()
if(i===2||text.includes('下载中断'))console.log(text.slice(-180))
if(text.includes('下载中断'))throw Error('download error')
if(finished||text.includes('已校验')){finished=true;break}}
assert(finished)
let hash
if(native){const h=require('crypto').createHash('sha256');for await(const chunk of fs.createReadStream(await dl.path()))h.update(chunk);hash=h.digest('hex')}
else{assert(paused&&etag);assert(firstAfter>0);assert.equal(offset,2**31);console.log('verified',paused,firstAfter)}
if(native)assert.equal(hash,require('./verified.json').uploads.find(f=>f.name==='transfer-2GiB.bin').sha256)
await sample()
fs.writeFileSync(native?'native.json':'stream.json',JSON.stringify({native,paused,firstAfter,etag,hash,finished,samples},null,2));console.log('done',hash)
}finally{await browser.close()}
})()
