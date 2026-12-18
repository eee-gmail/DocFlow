const fs=require('fs'),assert=require('assert/strict')
const origin='http://127.0.0.1:8088'
const password=r=>fs.readFileSync('../../.env.local','utf8').match(new RegExp('DOCFLOW_DEMO_PASSWORD_'+r.toUpperCase()+'=(.+)'))[1].trim().replaceAll('"','')
async function login(role){
let cookie='',token=''
async function api(path,body,status,extra={}){
const binary=Buffer.isBuffer(body)
const r=await fetch(origin+'/api/v1'+path,{headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':token,'Idempotency-Key':crypto.randomUUID(),'Content-Type':binary?'application/octet-stream':'application/json',...extra},method:binary?'PUT':body?'POST':'GET',body:binary?body:JSON.stringify(body??undefined)})
cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie
token=r.headers.get('x-csrf-token')||token
if(status){await r.body?.cancel();assert.equal(r.status,status,path+' '+r.status);return}
if(!r.ok)throw Error(path+' '+r.status+' '+(await r.text()).slice(0,240))
return r.status===204?null:r.json()}
await api('/auth/login',{username:'demo-reviewer-'+role,password:password(role)})
return api}
const iso=ms=>new Date(Date.now()+ms).toISOString()
async function project(api,code,name,days=2){
return (await api('/projects')).find(p=>p.code===code)||api('/projects',{code,name,issuer:'验收样本',organizationId:'org-demo-a',acceptedAt:iso(-days*86400000)})}
async function page(b,role,code){
const p=await b.newPage({viewport:{width:1440,height:960}})
p.setDefaultTimeout(12000)
await p.goto(origin)
await p.locator('[name=username]').fill('demo-reviewer-'+role)
await p.locator('[name=password]').fill(password(role))
await p.locator('[name=password]').press('Enter')
await p.getByText(code,{exact:false}).first().click()
await p.getByText('进入项目',{exact:true}).first().click()
return p}
module.exports={login,project,iso,page,assert,fs,origin}

