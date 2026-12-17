import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, open, statfs } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import { all, get, set, del, tx, users, verifyPassword, pathFor, day, now, iso, calendar, calendarVersion, deadline, workdays, newProject } from './store.mjs'

const partMin = 5 * 1024 ** 2
const partMax = 10 * 1024 ** 2
const fileMax = 5 * 1024 ** 3
const active = new Set()
const running = new Set()
const failures = new Map()
const sha = value => createHash('sha256').update(value).digest('hex')
const hashValid = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
function fail(status, code, message) { throw Object.assign(new Error(message), { status, code }) }
const bad = (message = '请求参数无效') => fail(422, 'INVALID_ARGUMENT', message)
const missing = () => fail(404, 'RESOURCE_NOT_FOUND', '记录不存在')
const conflict = (message = '当前状态不允许此操作') => fail(409, 'STATE_CONFLICT', message)
async function ensureDisk(bytes) {
  const volume = await statfs(pathFor('objects'))
  if (volume.bavail * volume.bsize < bytes + 128 * 1024 ** 2) fail(507, 'DISK_CAPACITY', '存储空间不足')
}
const text = (value, max = 255) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value)
const date = value => typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN
const validName = value => text(value) && !/[\\/]/.test(value) && !['.', '..'].includes(value)
const effective = p => Math.max(p.closes, p.grant?.until || 0)
const openWindow = (p, at = now()) => !p.closed && at >= p.opens && at < effective(p)
function visibleProject(user, id) {
  const p = get('projects', id)
  if (!p || (user.role !== 'INTERNAL' && user.organizationId !== p.organizationId)) missing()
  return p
}
function viewProject(user, p) {
  const { id, code, name, issuer, organizationId, version, phase, calendarVersion } = p
  const at = now()
  const effectiveClose = effective(p)
  return { id, code, name, issuer, organizationId, version, phase, calendarVersion, opensAt: iso(p.opens),
    closesAt: iso(p.closes), effectiveClosesAt: iso(effectiveClose), serverNow: iso(at),
    totalWorkdays: workdays(p.opens, effectiveClose, p.overrides),
    canUpload: user.role === 'EXTERNAL' && openWindow(p, at), remainingWorkdays: workdays(at, effectiveClose, p.overrides) }
}
function ensureUpload(user, p, phase = p.phase) {
  if (user.role !== 'EXTERNAL') fail(403, 'ROLE_FORBIDDEN', '仅外部用户可上传')
  if (p.phase !== phase || !openWindow(p)) fail(403, 'UPLOAD_WINDOW_CLOSED', '上传窗口已关闭')
}
function internal(user) { if (user.role !== 'INTERNAL') fail(403, 'ROLE_FORBIDDEN', '仅内部审核员可操作') }
function record(ctx, action, details = {}) {
  const id = randomUUID(), user = ctx?.user
  set('logs', id, { id, time: iso(), actor: user?.displayName || '系统', role: user?.role || 'SYSTEM',
    organizationId: user?.organizationId, userId: user?.id, ip: ctx?.ip, action, result: 'SUCCESS',
    requestId: ctx?.requestId || randomUUID(), ...details })
}
function fileFor(user, id) {
  const f = get('files', id)
  if (!f || f.deleted || f.archived && f.state==='SAVED') missing()
  visibleProject(user, f.projectId)
  return f
}
function viewFile({ pinned, object, archived, deleted, sealed, submittedSha256, ...file }) {
  const original = file.returnOfFileId && get('files',file.returnOfFileId)
  if (original && file.state==='SUBMITTED') file.bytesChanged=original.sha256!==file.sha256
  return file
}
function requireVersion(record, version) {
  if (record.version !== version) fail(412, 'VERSION_MISMATCH', '记录已更新，请刷新')
}
function replaceTarget(user, p, target) {
  if (!target) return null
  if (typeof target.fileId !== 'string') bad()
  const f = fileFor(user, target.fileId)
  if (f.projectId !== p.id || f.phase !== p.phase || f.sealed && f.state === 'SAVED') conflict()
  if (f.state !== 'SAVED') conflict('已提交文件已锁定，请先由审核员打回')
  requireVersion(f, target.version)
  return f
}
const group=f=>all('files').filter(x=>x.logicalFileId===f.logicalFileId)
const activeDraft=f=>!f.deleted&&!f.archived&&f.state==='SAVED'
const nextRevision=f=>Math.max(0,...group(f).map(x=>x.revisionNo))+1
function unsealed(f){
  if(group(f).some(x=>activeDraft(x)&&x.sealed))conflict('当前底稿正在结算')
}
function finalize(f){
  for(const x of group(f))if(x.id!==f.id&&activeDraft(x))set('files',x.id,{...x,archived:true,autoSubmitSelected:false,pinned:false})
  return {...f,pinned:false,autoSubmitSelected:false,reviewStatus:f.returnOfFileId?'PENDING_RECHECK':'PENDING_CHECK'}
}
function publish(ctx, t, object, contentType) {
  const p = visibleProject(ctx.user, t.projectId)
  ensureUpload(ctx.user, p, t.phase)
  const old = replaceTarget(ctx.user, p, t.replace)
  const same = all('files').find(f => !f.deleted && !f.archived && f.projectId===p.id && f.phase===p.phase && f.sha256===t.sha256)
  if (same) {
    if (old && old.id!==same.id) conflict('内容与另一份底稿相同，原草稿已保留')
    Object.assign(t,{status:'COMPLETED',duplicate:true,resultFileId:same.id})
    set('uploads',t.uploadId,t)
    record(ctx,'FILE_DUPLICATE',{projectId:p.id,fileId:same.id,uploadId:t.uploadId})
    return false
  }
  const line=all('files').filter(x=>x.phase===p.phase&&x.projectId===p.id&&(x.relativePath||x.name)===(t.relativePath||t.name)).sort((a,b)=>b.revisionNo-a.revisionNo)[0]
  if(line&&old&&line.logicalFileId!==old.logicalFileId) conflict('替换目标与现有路径冲突')
  const parent=old||line
  const id=randomUUID(), logicalFileId=parent?.logicalFileId||id
  const siblings=group({logicalFileId})
  unsealed({logicalFileId})
  if(siblings.some(x=>!x.deleted&&!x.archived&&x.state==='SUBMITTED'))conflict('此底稿已提交，请先打回')
  const pin=siblings.find(x=>activeDraft(x)&&x.pinned)
  const autoSubmitSelected=!pin||pin.id===old?.id
  if(autoSubmitSelected) for(const x of siblings.filter(activeDraft))set('files',x.id,{...x,autoSubmitSelected:false})
  const f = { id, logicalFileId,revisionNo:nextRevision({logicalFileId}),autoSubmitSelected,pinned:!!pin&&autoSubmitSelected,projectId: p.id, name: t.name, version: 1, phase: p.phase,
    size: t.size, sha256: t.sha256, state: 'SAVED', updatedAt: iso(), uploaderId: ctx.user.id,
    contentType, object, relativePath: t.relativePath, supersedesFileId: old?.id,
    returnOfFileId: parent?.returnOfFileId, returnedAt: parent?.returnedAt, returnedBy: parent?.returnedBy, returnReason: parent?.returnReason }
  if (old?.state === 'SAVED') set('files', old.id, { ...old, archived:true,autoSubmitSelected:false, version: old.version + 1 })
  set('files', f.id, f)
  t.status = 'COMPLETED'; t.resultFileId = f.id
  set('uploads', t.uploadId, t)
  record(ctx, old ? 'REPLACE' : 'UPLOAD_COMPLETE', { projectId: p.id, fileId: f.id })
  return f
}
function viewTask(t) {
  const { uploadId, status, chunkSize, totalChunks } = t
  const project = get('projects', t.projectId)
  const blocked = status === 'UPLOADING' && (project.phase !== t.phase || !openWindow(project))
  const errorCode = blocked ? 'UPLOAD_WINDOW_CLOSED' : t.errorCode
  const f = t.resultFileId && get('files', t.resultFileId)
  return { duplicate:!!t.duplicate, uploadId, status, chunkSize, totalChunks, errorCode, expiresAt: iso(t.expires),
    uploadedChunks: Object.keys(t.parts).map(Number).sort((a, b) => a - b), ...(f ? { file: viewFile(f) } : {}) }
}
function taskFor(user, id) {
  const t = get('uploads', id)
  if (!t || t.owner !== user.id) missing()
  if (t.status === 'EXPIRED' || (t.status === 'UPLOADING' && t.expires <= now())) fail(410, 'UPLOAD_EXPIRED', '上传任务已过期')
  return t
}
function seal(p) {
  if (p.closed) return
  p.closed = true
  set('projects', p.id, p)
  for (const f of all('files')) {
    if (f.projectId !== p.id || f.phase !== p.phase || f.state !== 'SAVED' || f.deleted || f.archived || f.sealed || !f.autoSubmitSelected) continue
    set('files', f.id, { ...f, sealed: true })
    set('settlements', f.id, { id: f.id, version: f.version, status: 'PENDING' })
  }
}
async function digest(file) {
  const h = createHash('sha256')
  for await (const bytes of createReadStream(file)) h.update(bytes)
  return h.digest('hex')
}
async function detectContent(file) {
  const fd = await open(file, 'r')
  try {
    const first = Buffer.alloc(8)
    await fd.read(first, 0, first.length, 0)
    if (first.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf'
    if (first.toString('hex') === '89504e470d0a1a0a') return 'image/png'
    if (first.toString('hex', 0, 3) === 'ffd8ff') return 'image/jpeg'
    return 'application/octet-stream'
  } finally { await fd.close() }
}
async function merge(t) {
  const id = t.uploadId
  if (running.has(id)) return
  running.add(id)
  const object = randomUUID(), output = pathFor('objects', object)
  const ctx = t.mergeContext
  let committed = false
  try {
    await ensureDisk(t.size)
    const h = createHash('sha256')
    let size = 0
    async function* parts() {
      for (let index = 0; index < t.totalChunks; index++) {
        for await (const bytes of createReadStream(pathFor('staging', id + '/' + t.parts[index].disk))) {
          size += bytes.length; h.update(bytes); yield bytes
        }
      }
    }
    await pipeline(parts(), createWriteStream(output, { flags: 'wx' }))
    if (size !== t.size || h.digest('hex') !== t.sha256) fail(422, 'HASH_MISMATCH', '合并校验失败')
    const type = await detectContent(output)
    committed = tx(() => publish(ctx, get('uploads', id), object, type)) !== false
  } catch (error) {
    tx(() => {
      const current = get('uploads', id)
      if (error.code === 'UPLOAD_WINDOW_CLOSED') {
        set('uploads', id, { ...current, status: 'UPLOADING', mergeContext: undefined, errorCode: undefined })
      } else {
        set('uploads', id, { ...current, status: 'FAILED', errorCode: error.code || 'MERGE_FAILED' })
      }
      record(ctx, error.code==='STATE_CONFLICT'||error.code==='VERSION_MISMATCH'?'FILE_CONFLICT':'UPLOAD_COMPLETE', { projectId:t.projectId,uploadId:id,result:'FAILURE',reason:error.code })
    })
  } finally {
    running.delete(id)
    if (!committed) await rm(output, { force: true }).catch(console.error)
  }
}
function downloadFor(user, id) {
  const d = get('downloads', id)
  if (!d || d.owner !== user.id) missing()
  if (d.expires <= now()) fail(410, 'DOWNLOAD_EXPIRED', '下载任务已过期')
  return d
}
const viewDownload = ({ id, status, expires, errorCode }) => ({ id, status: expires <= now() ? 'EXPIRED' : status, expiresAt: iso(expires), errorCode })
async function zip(d) {
  if (running.has(d.id)) return
  running.add(d.id)
  const target = pathFor('archives', d.id)
  try {
    const container = new ZipFile()
    for (const f of d.files) {
      const entry = (f.relativePath || f.name).split('/').map(segment => segment.replace(/[:*?"<>|]/g, '_')).join('/')
      container.addFile(pathFor('objects', f.object), f.id + '/' + entry)
    }
    const done = pipeline(container.outputStream, createWriteStream(target, { flags: 'w' }))
    container.end()
    await done
    set('downloads', d.id, { ...d, status: 'READY' })
  } catch {
    await rm(target, { force: true }).catch(console.error)
    set('downloads', d.id, { ...d, status: 'FAILED', errorCode: 'ARCHIVE_FAILED' })
  } finally { running.delete(d.id) }
}
function markDownload(ctx, d) {
  tx(() => {
    const latest = get('downloads', d.id)
    if (latest.logged) return
    set('downloads', d.id, { ...latest, logged: true })
    for (const f of d.files) record(ctx, 'DOWNLOAD', { projectId: f.projectId, fileId: f.id })
  })
}
async function settleAndClean() {
  if (running.has('maintenance')) return
  running.add('maintenance')
  try {
    tx(() => { for (const p of all('projects')) if (effective(p) <= now()) seal(p) })
    for (const candidate of all('settlements').filter(item => item.status === 'PENDING' && (item.retryAt || 0) <= now())) {
      const f = get('files', candidate.id)
      try {
        const h = await digest(pathFor('objects', f.object))
        tx(() => {
          const current = get('files', f.id)
          if (current.version !== candidate.version || current.state !== 'SAVED') conflict()
          if (h === f.sha256) set('files', f.id, { ...finalize(current), submissionMethod:'AUTO', submittedAt: iso(), submittedSha256: h, state: 'SUBMITTED', version: current.version + 1, updatedAt: iso() })
          set('settlements', f.id, { ...candidate, status: h === f.sha256 ? 'DONE' : 'FAILED' })
          record(null, 'AUTO_SUBMIT', { fileId: f.id, projectId: f.projectId, result: h === f.sha256 ? 'SUCCESS' : 'FAILURE' })
        })
      } catch {
        set('settlements', f.id, { ...candidate, retryAt: now() + 60_000 })
        record(null, 'AUTO_SUBMIT', { fileId: f.id, projectId: f.projectId, result: 'FAILURE' })
      }
    }
    for (const t of all('uploads')) {
      if (t.status === 'UPLOADING' && t.expires <= now()) set('uploads', t.uploadId, { ...t, status: 'EXPIRED' })
      const terminal = ['COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED'].includes(get('uploads', t.uploadId).status)
      if (!terminal || t.cleaned || [...active].some(key => key.startsWith(t.uploadId + ':'))) continue
      await rm(pathFor('staging', t.uploadId), { recursive: true, force: true })
      set('uploads', t.uploadId, { ...get('uploads', t.uploadId), cleaned: true })
    }
    for (const d of all('downloads')) if (d.expires <= now() && !d.cleaned && !running.has(d.id)) {
      await rm(pathFor('archives', d.id), { force: true }); set('downloads', d.id, { ...d, cleaned: true })
    }
    for (const s of all('sessions')) if (s.expires <= now()) del('sessions', s.id)
  } finally { running.delete('maintenance') }
}
async function json(req) {
  let count = 0
  const pieces = []
  for await (const data of req) {
    count += data.length
    if (count > 1024 ** 2) fail(413, 'BODY_TOO_LARGE', '请求体过大')
    pieces.push(data)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(pieces).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) bad()
    return parsed
  } catch { bad('JSON 请求体无效') }
}
function send(res, status, data) {
  res.statusCode = status
  if (status === 204 || data === undefined) return res.end()
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(data))
}
function mutate(req, res, ctx, operation, body, status, work) {
  const key = req.headers['idempotency-key']
  if (!text(key, 128)) bad('需要 Idempotency-Key')
  const id = sha(JSON.stringify([ctx.user.id, operation, key]))
  const fingerprint = sha(JSON.stringify([req.url, body]))
  const value = tx(() => {
    const previous = get('keys', id)
    if (previous) {
      if (previous.fingerprint !== fingerprint) fail(409, 'IDEMPOTENCY_CONFLICT', '幂等键已用于其他请求')
      return previous.value
    }
    const result = work()
    set('keys', id, { fingerprint, value: result })
    return result
  })
  return send(res, status, value)
}
async function putChunk(req, res, ctx, id, indexText) {
  const t = taskFor(ctx.user, id)
  ensureUpload(ctx.user, visibleProject(ctx.user, t.projectId), t.phase)
  if (t.status !== 'UPLOADING') conflict()
  const index = Number(indexText), expectedHash = req.headers['x-chunk-sha256']
  if (!/^\d+$/.test(indexText) || index >= t.totalChunks || !hashValid(expectedHash)) fail(422, 'INVALID_CHUNK', '分片参数无效')
  const expected = Math.min(t.chunkSize, t.size - index * t.chunkSize)
  if (Number(req.headers['content-length']) > expected) fail(413, 'BODY_TOO_LARGE', '分片超过约定大小')
  await ensureDisk(expected)
  const key = id + ':' + index
  if (active.has(key) || active.size >= 12) fail(429, 'TRANSFER_BUSY', '请稍后重传分片')
  active.add(key)
  const disk = randomUUID(), target = pathFor('staging', id + '/' + disk)
  let keep = false
  try {
    await mkdir(pathFor('staging', id), { recursive: true })
    let bytes = 0
    const h = createHash('sha256')
    const handle = await open(target, 'wx')
    try {
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > expected) fail(422, 'INVALID_CHUNK', '分片长度错误')
        h.update(chunk)
        await handle.writeFile(chunk)
      }
      await handle.sync()
    } finally { await handle.close() }
    if (bytes !== expected || h.digest('hex') !== expectedHash) fail(422, 'INVALID_CHUNK', '分片长度或摘要错误')
    tx(() => {
      const latest = taskFor(ctx.user, id)
      ensureUpload(ctx.user, visibleProject(ctx.user, latest.projectId), latest.phase)
      if (latest.status !== 'UPLOADING') conflict()
      const previous = latest.parts[index]
      if (previous) {
        if (previous.hash !== expectedHash) fail(409, 'CHUNK_CONFLICT', '分片内容不同')
        return
      }
      latest.parts[index] = { disk, hash: expectedHash }
      latest.expires = now() + 7 * day
      set('uploads', id, latest)
      keep = true
    })
    send(res, 204)
  } finally { active.delete(key); if (!keep) await rm(target, { force: true }).catch(console.error) }
}

const safeInline = new Set(['application/pdf', 'image/png', 'image/jpeg'])
async function streamFile(req, res, ctx, url, file) {
  const downloadId = url.searchParams.get('downloadId')
  const mode = url.searchParams.get('mode') ?? (downloadId ? 'download' : 'preview')
  if (!['preview','download'].includes(mode) || mode === 'preview' && url.searchParams.has('downloadId')) bad('内容访问模式与下载任务不匹配')
  if (mode === 'download' && !downloadId) fail(403,'DOWNLOAD_REQUIRED','下载需要有效的下载任务')
  const download = downloadId && downloadFor(ctx.user, downloadId)
  if (download && (download.status !== 'READY' || download.files.length !== 1 || download.files[0].id !== file.id || download.files[0].version !== file.version)) conflict('下载任务与文件版本不一致')
  if (req.method === 'GET' && !download && !safeInline.has(file.contentType)) fail(403, 'DOWNLOAD_REQUIRED', '请先创建下载任务')
  const etag = '"' + file.sha256 + '"'
  res.setHeader('ETag', etag)
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('X-File-SHA256', file.sha256)
  let start = 0, end = file.size - 1, status = 200
  const range = req.method === 'GET' && (!req.headers['if-range'] || req.headers['if-range'] === etag) && req.headers.range
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (match && match[1]) { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])) }
    if (match && !match[1] && match[2]) start = Math.max(0, file.size - Number(match[2]))
    if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || start > end) {
      res.setHeader('Content-Range', 'bytes */' + file.size)
      return send(res, 416)
    }
    status = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`)
  }
  const disposition = download || !safeInline.has(file.contentType) ? 'attachment' : 'inline'
  res.setHeader('Content-Disposition', disposition + "; filename*=UTF-8''" + encodeURIComponent(file.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)))
  const handle = await open(pathFor('objects', file.object), 'r')
  res.setHeader('Content-Length', end - start + 1)
  res.setHeader('Content-Type', file.contentType)
  if (req.method === 'HEAD') { await handle.close(); return send(res, 200) }
  if (download) markDownload(ctx, download)
  res.statusCode = status
  await pipeline(handle.createReadStream({ start, end }), res)
}

function selected(user, input, max = 100) {
  if (!Array.isArray(input) || !input.length || input.length > max) bad('文件选择数量无效')
  const ids = new Set()
  return input.map(item => {
    if (typeof item?.fileId !== 'string' || ids.has(item.fileId)) bad('文件项无效或重复')
    ids.add(item.fileId)
    const f = fileFor(user, item.fileId)
    requireVersion(f, item.version)
    return f
  })
}
async function route(req, res, ctx) {
  const url = new URL(req.url, 'http://localhost')
  if (!url.pathname.startsWith('/api/v1/')) missing()
  const seg = url.pathname.slice('/api/v1/'.length).split('/').map(decodeURIComponent)
  const [resource, id, action, index] = seg
  const m = req.method
  const publicOrigin = process.env.DOCFLOW_ORIGIN || 'http://' + req.headers.host
  if (!['HEAD', 'GET'].includes(m) && req.headers.origin && req.headers.origin !== publicOrigin) fail(403, 'CSRF_INVALID', '请求来源不匹配')
  if (resource === 'auth' && id === 'login' && m === 'POST') {
    const key = ctx.ip
    const previous = failures.get(key)
    if (previous?.until > now() && previous.count >= 12) fail(429, 'TOO_MANY_ATTEMPTS', '尝试次数过多')
    const b = await json(req)
    const user = users.find(person => person.username === b.username)
    if (!user || !verifyPassword(b.password)) {
      failures.set(key, { until: previous?.until > now() ? previous.until : now() + 60_000, count: previous?.until > now() ? previous.count + 1 : 1 })
      record(ctx, 'LOGIN', { result: 'FAILURE' })
      fail(401, 'INVALID_CREDENTIALS', '账号或密码错误')
    }
    failures.delete(key)
    ctx.user = user
    const session = { id: randomUUID(), csrf: randomUUID(), userId: user.id, expires: now() + day }
    const old = /(?:^|;\s*)DOCFLOW_SESSION=([\w-]+)/.exec(req.headers.cookie || '')?.[1]
    tx(() => { if (old) del('sessions', old); set('sessions', session.id, session); record(ctx, 'LOGIN') })
    res.setHeader('Set-Cookie', `DOCFLOW_SESSION=${session.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${publicOrigin.startsWith('https:') ? '; Secure' : ''}`)
    res.setHeader('X-CSRF-Token', session.csrf)
    return send(res, 200, user)
  }
  const sessionId = /(?:^|;\s*)DOCFLOW_SESSION=([\w-]+)/.exec(req.headers.cookie || '')?.[1]
  const session = sessionId && get('sessions', sessionId)
  const user = session?.expires > now() && users.find(person => person.id === session.userId)
  if (!user) fail(401, 'SESSION_EXPIRED', '请登录')
  ctx.user = user
  if (!['HEAD', 'GET'].includes(m) && req.headers['x-csrf-token'] !== session.csrf) fail(403, 'CSRF_INVALID', '会话校验失败')
  if (resource === 'auth') {
    if (id === 'me' && m === 'GET') { res.setHeader('X-CSRF-Token', session.csrf); return send(res, 200, user) }
    if (id === 'logout' && m === 'POST') {
      tx(() => { del('sessions', session.id); record(ctx, 'LOGOUT') })
      res.setHeader('Set-Cookie', 'DOCFLOW_SESSION=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (publicOrigin.startsWith('https:') ? '; Secure' : ''))
      return send(res, 204)
    }
  }
  if (resource === 'projects') {
    if (!id && m === 'GET') return send(res, 200, all('projects').filter(p => user.role === 'INTERNAL' || user.organizationId === p.organizationId).sort((a,b) => a.code.localeCompare(b.code)).map(p => viewProject(user,p)))
    if (!id && m === 'POST') {
      internal(user)
      const b = await json(req), accepted = date(b.acceptedAt)
      if (![b.code,b.name,b.issuer].every(value => text(value)) || !['A','B'].includes(b.organizationId) || !Number.isFinite(accepted) || accepted > now() || accepted < now() - 3650 * day) bad()
      return mutate(req,res,ctx,'createProject',b,201,() => {
        if (all('projects').some(p => p.code === b.code)) conflict('项目编号已存在')
        const p = newProject({ code:b.code, name:b.name, issuer:b.issuer, organizationId:b.organizationId, accepted }, accepted)
        set('projects',p.id,p); record(ctx,'PROJECT_CREATE',{projectId:p.id}); return viewProject(user,p)
      })
    }
    const p = visibleProject(user,id)
    ctx.projectId=id
    if (!action && m === 'GET') return send(res,200,viewProject(user,p))
    if (action === 'files' && m === 'GET') return send(res,200,all('files').filter(f => f.projectId === id && !f.deleted && !f.archived).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||b.id.localeCompare(a.id)).map(viewFile))
    if (!action && m === 'PATCH' || ['phase','upload-window'].includes(action) && m === 'POST') {
      internal(user)
      const b = await json(req)
      return mutate(req,res,ctx,action || 'editProject',b,action === 'upload-window' ? 201 : 200,() => {
        const current = visibleProject(user,id)
        if (action === 'upload-window') {
          if (Object.keys(b).some(key => !['until','reason'].includes(key))) bad('阶段延窗只接收截止时间和原因')
          const until = date(b.until)
          if (!Number.isFinite(until) || until <= now() || until <= effective(current) || !text(b.reason,200)) bad('请输入晚于当前有效截止的日期及授权原因')
          if (effective(current) <= now()) seal(current)
          current.closed = false
          current.grant = { until, reason:b.reason, userId:user.id }
          record(ctx,'GRANT',{projectId:id, reason:b.reason, closesAt:iso(current.closes), effectiveClosesAt:iso(until)})
        } else {
          requireVersion(current,b.version)
          if (action === 'phase') {
            const registered = date(b.registrationAt)
            if (current.phase !== 'ACCEPTANCE') conflict()
            if (!(registered > current.accepted && registered <= now())) bad('注册批文时间必须晚于受理时间，且不能晚于当前服务器时间')
            seal(current)
            Object.assign(current,{phase:'REGISTRATION',opens:registered,closes:deadline(registered,calendar),overrides:calendar,calendarVersion,grant:null,closed:false})
            record(ctx,'PHASE_ADVANCE',{projectId:id})
          } else {
            if (!text(b.name) || !text(b.issuer)) bad()
            Object.assign(current,{name:b.name,issuer:b.issuer})
            record(ctx,'PROJECT_EDIT',{projectId:id})
          }
        }
        current.version++
        set('projects',id,current); return viewProject(user,current)
      })
    }
    if (action === 'return-files' && m === 'POST') {
      internal(user)
      const b = await json(req)
      return mutate(req,res,ctx,'returnFiles',b,200,() => {
        if (!['ACCEPTANCE','REGISTRATION'].includes(b.phase) || !text(b.reason,200) ||
            Object.keys(b).some(k=>!['files','phase','reason'].includes(k)) ||
            !Array.isArray(b.files) || b.files.some(x=>!Number.isSafeInteger(x?.version)||x.version<1)) bad()
        const current = visibleProject(user,id)
        if (current.phase !== b.phase) conflict('阶段已变更')
        if (!openWindow(current)) fail(403,'UPLOAD_WINDOW_CLOSED','请在上传窗口开放后打回')
        const targets = selected(user,b.files)
        if (targets.some(f=>f.projectId!==id || f.phase!==current.phase || f.archived || f.state!=='SUBMITTED'))
          conflict('只能打回本阶段当前已提交文件')
        const returnedAt = iso(), reason = b.reason.trim()
        return targets.map(f=>{
          // Keep the original bytes and submission evidence. Only the new draft is editable.
          const draft = {...viewFile(f), object:f.object, id:randomUUID(), version:1, state:'SAVED',
            updatedAt:returnedAt, returnedAt, returnedBy:user.id, returnReason:reason,
            supersedesFileId:f.id, returnOfFileId:f.id}
          delete draft.submittedAt; delete draft.bytesChanged; delete draft.submissionMethod
          Object.assign(draft,{logicalFileId:f.logicalFileId,revisionNo:nextRevision(f),autoSubmitSelected:true})
          for(const key of ['reviewStatus','reviewedBy','reviewedAt','reviewComment'])delete draft[key]
          set('files',f.id,{...f,archived:true,reviewStatus:'RETURNED',reviewedAt:returnedAt,reviewedBy:user.id,reviewComment:reason})
          set('files',draft.id,draft)
          record(ctx,'RETURN',{projectId:id,fileId:f.id,originalVersion:f.version,draftFileId:draft.id,reason})
          return viewFile(draft)
        })
      })
    }
    if(action==='approve-files'&&m==='POST'){
      internal(user)
      const b=await json(req)
      return mutate(req,res,ctx,'approve',{id,...b},200,()=>{
        if(b.comment!=null&&(typeof b.comment!=='string'||b.comment.length>200))bad()
        return selected(user,b.files).map(f=>{
          if(f.projectId!==id||f.archived||f.state!=='SUBMITTED'||f.reviewStatus==='APPROVED')conflict()
          const row={...f,version:f.version+1,reviewedBy:user.id,reviewedAt:iso(),reviewComment:b.comment,reviewStatus:'APPROVED',updatedAt:iso()}
          set('files',f.id,row)
          record(ctx,f.returnOfFileId?'RECHECK_PASS':'CHECK_PASS',{projectId:id,fileId:f.id,originalVersion:f.version,reason:b.comment||''})
          return viewFile(row)
        })
      })
    }
    if (action === 'submit' && m === 'POST') {
      ctx.projectId=id
      const b = await json(req)
      // The transaction performs the authoritative validation after the disk reads.
      const priorKey = req.headers['idempotency-key']
      const existing = priorKey && get('keys',sha(JSON.stringify([user.id,'submit',priorKey])))
      if (existing) return mutate(req,res,ctx,'submit',b,200,()=>conflict())
      ensureUpload(user,p)
      const files = selected(user,b.files)
      for (const f of files) {
        if (f.projectId !== id || f.phase !== p.phase || f.state !== 'SAVED' || f.sealed) conflict()
        if (await digest(pathFor('objects', f.object)) !== f.sha256) {
          record(ctx,'SUBMIT',{projectId:id,fileId:f.id,result:'FAILURE'})
          fail(422,'HASH_MISMATCH','文件复验失败')
        }
      }
      return mutate(req,res,ctx,'submit',b,200,() => {
        const latest = visibleProject(user,id)
        ensureUpload(user,latest,p.phase)
        return selected(user,b.files).map(f => {
          if (f.sealed || f.state !== 'SAVED' || f.phase !== p.phase || f.projectId !== id) conflict()
          unsealed(f)
          if(get('files',f.id).archived)conflict('同一底稿只能提交一版')
          const saved = {...finalize(f),state:'SUBMITTED',updatedAt:iso(),submissionMethod:'MANUAL',submittedAt:iso(),submittedSha256:f.sha256,version:f.version+1}
          set('files',f.id,saved); record(ctx,'SUBMIT',{projectId:id,fileId:f.id}); return viewFile(saved)
        })
      })
    }
  }
  if (resource === 'uploads') {
    if (id === 'init' && m === 'POST') {
      const b = await json(req)
      if (typeof b.projectId !== 'string' || !validName(b.name) || !Number.isSafeInteger(b.size) || b.size <= 0 || b.size > fileMax ||
          !Number.isSafeInteger(b.chunkSize) || b.chunkSize < partMin || b.chunkSize > partMax || !hashValid(b.sha256)) bad()
      if (b.relativePath !== undefined && (!text(b.relativePath,1024) || !b.relativePath.split('/').every(validName) || b.relativePath.split('/').at(-1) !== b.name)) bad('相对路径无效')
      return mutate(req,res,ctx,'init',b,200,() => {
        const p = visibleProject(user,b.projectId)
        ctx.projectId=p.id;ctx.fileId=b.replace?.fileId;ensureUpload(user,p); replaceTarget(user,p,b.replace)
        const existing = all('uploads').find(t => t.owner === user.id && t.projectId === p.id && t.phase === p.phase &&
          ['UPLOADING','MERGING'].includes(t.status) && t.expires > now() && t.sha256 === b.sha256 && t.size === b.size && t.chunkSize === b.chunkSize &&
          t.name === b.name && t.relativePath === b.relativePath && JSON.stringify(t.replace) === JSON.stringify(b.replace))
        if (existing) return viewTask(existing)
        const t = { name:b.name, size:b.size, sha256:b.sha256, chunkSize:b.chunkSize, replace:b.replace, relativePath:b.relativePath,
          projectId:p.id, phase:p.phase, owner:user.id, uploadId:randomUUID(), status:'UPLOADING', expires:now()+7*day, parts:{}, totalChunks:Math.ceil(b.size/b.chunkSize) }
        record(ctx,'UPLOAD_START',{projectId:p.id})
        const duplicate = all('files').find(f => !f.deleted && f.sha256 === b.sha256 && f.size === b.size && get('projects',f.projectId)?.organizationId === user.organizationId)
        if (duplicate) publish(ctx,t,duplicate.object,duplicate.contentType)
        else set('uploads',t.uploadId,t)
        return viewTask(t)
      })
    }
    if (m === 'PUT' && action === 'chunks' && index !== undefined) return putChunk(req,res,ctx,id,index)
    if (!action && m === 'GET') return send(res,200,viewTask(taskFor(user,id)))
    if(action==='revisions'&&m==='GET')return send(res,200,group(f).filter(x=>!x.deleted&&(user.role==='EXTERNAL'||x.state==='SUBMITTED')).sort((a,b)=>b.revisionNo-a.revisionNo).map(viewFile))
    if(action==='review-history'&&m==='GET'){
      internal(user)
      const ids=new Set(group(f).map(x=>x.id))
      return send(res,200,all('logs').filter(x=>ids.has(x.fileId)&&x.result==='SUCCESS'&&['CHECK_PASS','RECHECK_PASS','RETURN'].includes(x.action))
        .sort((a,b)=>b.time.localeCompare(a.time)).map(({fileId,action,userId,time,reason})=>({fileId,action,userId,time,reason:reason||''})))
    }
    if(action==='verify'&&m==='POST'){
      internal(user)
      if(f.archived||f.state!=='SUBMITTED')conflict()
      if(await digest(pathFor('objects',f.object))!==f.submittedSha256)fail(422,'HASH_MISMATCH','摘要不一致')
      record(ctx,'VERIFY',{fileId:id,projectId:f.projectId})
      return send(res,200,{fileId:id,sha256:f.sha256,verifiedAt:iso()})
    }
    if(action==='auto-submit-selection'&&m==='PUT'){
      const body=await json(req)
      return mutate(req,res,ctx,'choose',{id,version:body.version},200,()=>{
        const current=fileFor(user,id)
        ensureUpload(user,visibleProject(user,current.projectId),current.phase)
        if(!activeDraft(current))conflict()
        requireVersion(current,body.version);unsealed(current)
        for(const x of group(current).filter(activeDraft))set('files',x.id,{...x,pinned:x.id===id,autoSubmitSelected:x.id===id,version:x.version+1})
        record(ctx,'SELECT_VERSION',{projectId:f.projectId,fileId:id})
        return viewFile(get('files',id))
      })
    }
    if (!action && m === 'DELETE') {
      const t = taskFor(user,id)
      if (t.status === 'CANCELLED') return send(res,204)
      if (t.status !== 'UPLOADING') conflict()
      tx(() => { set('uploads',id,{...t,status:'CANCELLED'}); record(ctx,'UPLOAD_CANCEL',{projectId:t.projectId}) })
      return send(res,204)
    }
    if (action === 'complete' && m === 'POST') {
      const t = taskFor(user,id)
      if (t.status === 'COMPLETED') return send(res,200,viewTask(t))
      if (t.status === 'MERGING') return send(res,202,viewTask(t))
      ensureUpload(user, visibleProject(user,t.projectId), t.phase)
      if (t.status !== 'UPLOADING' || Object.keys(t.parts).length !== t.totalChunks) conflict('仍有分片未确认')
      const queued = {...t,status:'MERGING',mergeContext:ctx}
      set('uploads',id,queued)
      void merge(queued)
      return send(res,202,viewTask(queued))
    }
  }
  if (resource === 'files') {
    if (action === 'content') internal(user)
    const f = fileFor(user,id)
    ctx.projectId=f.projectId;ctx.fileId=f.id
    if(f.archived&&action==='content'&&(f.reviewStatus!=='RETURNED'||url.searchParams.get('mode')==='download'||url.searchParams.has('downloadId')))missing()
    if (action === 'content' && ['GET','HEAD'].includes(m)) return streamFile(req,res,ctx,url,f)
    if(action==='revisions'&&m==='GET')return send(res,200,group(f).filter(x=>!x.deleted&&(user.role==='EXTERNAL'||x.state==='SUBMITTED')).sort((a,b)=>b.revisionNo-a.revisionNo).map(viewFile))
    if(action==='review-history'&&m==='GET'){
      internal(user)
      const ids=new Set(group(f).map(x=>x.id))
      return send(res,200,all('logs').filter(x=>ids.has(x.fileId)&&x.result==='SUCCESS'&&['CHECK_PASS','RECHECK_PASS','RETURN'].includes(x.action))
        .sort((a,b)=>b.time.localeCompare(a.time)).map(({fileId,action,userId,time,reason})=>({fileId,action,userId,time,reason:reason||''})))
    }
    if(action==='verify'&&m==='POST'){
      internal(user)
      if(f.archived||f.state!=='SUBMITTED')conflict()
      if(await digest(pathFor('objects',f.object))!==f.submittedSha256)fail(422,'HASH_MISMATCH','摘要不一致')
      record(ctx,'VERIFY',{fileId:id,projectId:f.projectId})
      return send(res,200,{fileId:id,sha256:f.sha256,verifiedAt:iso()})
    }
    if(action==='auto-submit-selection'&&m==='PUT'){
      const body=await json(req)
      return mutate(req,res,ctx,'choose',{id,version:body.version},200,()=>{
        const current=fileFor(user,id)
        ensureUpload(user,visibleProject(user,current.projectId),current.phase)
        if(!activeDraft(current))conflict()
        requireVersion(current,body.version);unsealed(current)
        for(const x of group(current).filter(activeDraft))set('files',x.id,{...x,pinned:x.id===id,autoSubmitSelected:x.id===id,version:x.version+1})
        record(ctx,'SELECT_VERSION',{projectId:f.projectId,fileId:id})
        return viewFile(get('files',id))
      })
    }
    if (!action && m === 'DELETE') {
      const p = visibleProject(user,f.projectId)
      ensureUpload(user,p,f.phase)
      if (f.sealed || f.state !== 'SAVED') conflict()
      if (req.headers['if-match'] !== '"' + f.version + '"') fail(412,'VERSION_MISMATCH','文件版本已变化')
      tx(() => {
        unsealed(f)
        const fallback=group(f).filter(x=>x.id!==id&&activeDraft(x)).sort((a,b)=>b.revisionNo-a.revisionNo)[0]
        if(f.autoSubmitSelected&&fallback)set('files',fallback.id,{...fallback,autoSubmitSelected:true})
        set('files',id,{...f,deleted:true,version:f.version+1}); record(ctx,'DELETE',{projectId:p.id,fileId:id}) })
      return send(res,204)
    }
  }
  if (resource === 'downloads') {
    internal(user)
    if (!id && m === 'POST') {
      const b = await json(req)
      const result = mutate(req,res,ctx,'download',b,201,() => {
        const files = selected(user,b.files)
        if(files.some(f=>f.archived))missing()
        if (files.reduce((sum,f)=>sum+f.size,0) > 10*1024**3) bad('归档超过 10 GiB')
        const d = {id:randomUUID(),owner:user.id,files,status:files.length === 1 ? 'READY' : 'BUILDING',expires:now()+day}
        set('downloads',d.id,d)
        if (d.status === 'BUILDING') queueMicrotask(()=>void zip(d))
        return viewDownload(d)
      })
      return result
    }
    if (id && m === 'GET') {
      const d = downloadFor(user,id)
      if (!action) return send(res,200,viewDownload(d))
      if (action === 'archive') {
        if (d.files.length < 2 || d.status !== 'READY') conflict()
        for (const f of d.files) { const current = fileFor(user,f.id); requireVersion(current,f.version) }
        const fd = await open(pathFor('archives',id),'r')
        res.setHeader('Content-Length',(await fd.stat()).size)
        res.setHeader('Content-Type','application/zip')
        res.setHeader('Content-Disposition','attachment; filename="docflow-files.zip"')
        markDownload(ctx,d)
        return pipeline(fd.createReadStream(),res)
      }
    }
  }
  if (resource==='notifications' && m==='GET') {
    if(user.role!=='EXTERNAL') fail(403,'ROLE_FORBIDDEN','仅机构可查')
    const projects=new Map(all('projects').filter(p=>p.organizationId===user.organizationId).map(p=>[p.id,p]))
    return send(res,200,all('logs').filter(l=>projects.has(l.projectId)&&['RETURN','GRANT','CHECK_PASS','RECHECK_PASS'].includes(l.action)&&l.result==='SUCCESS')
      .sort((a,b)=>b.time.localeCompare(a.time)||b.id.localeCompare(a.id)).map(l=>({
        id:l.id,projectId:l.projectId,time:l.time,action:l.action,reason:l.reason,
        name:l.fileId?get('files',l.fileId)?.name:undefined,effectiveClosesAt:l.effectiveClosesAt
      })))
  }
  if(resource==='transfer-events' && m==='POST'){
    const b=await json(req)
    return mutate(req,res,ctx,'transferEvent',b,200,()=>{
      const p=visibleProject(user,b.projectId)
      const allowed=user.role==='INTERNAL'?['DOWNLOAD_PAUSE','DOWNLOAD_RESUME','DOWNLOAD_CANCEL','DOWNLOAD_FAILED','DOWNLOAD_VERIFIED']:
        ['UPLOAD_PAUSE','UPLOAD_RESUME','UPLOAD_RESELECT','UPLOAD_RETRY','UPLOAD_FAILED','UPLOAD_LOCAL_CANCEL','UPLOAD_RESTORED','FILE_CONFLICT']
      if(!allowed.includes(b.action)||!text(b.taskId,128)||!text(b.name,255)||!Number.isSafeInteger(b.bytes)||b.bytes<0) bad()
      record(ctx,b.action,{projectId:p.id,taskId:b.taskId,name:b.name,bytes:b.bytes,source:'CLIENT',
        result:/FAILED|CONFLICT/.test(b.action)?'FAILURE':'SUCCESS'})
      return {accepted:true}
    })
  }
  if (resource === 'audit-logs' && m === 'GET') {
    internal(user)
    const q = url.searchParams
    const page = Number(q.get('page') || 1), pageSize = Number(q.get('pageSize') || 20)
    const from = q.has('from') ? date(q.get('from')) : -Infinity, to = q.has('to') ? date(q.get('to')) : Infinity
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 || !(from < to)) bad()
    const records = all('logs').filter(l => (!q.has('projectId') || q.get('projectId') === l.projectId) &&
      (!q.has('userId') || l.userId?.startsWith(q.get('userId'))) && (!q.has('action') || q.get('action') === l.action) &&
      Date.parse(l.time) >= from && Date.parse(l.time) < to).sort((a,b)=>b.time.localeCompare(a.time)||b.id.localeCompare(a.id))
    return send(res,200,{items:records.slice((page-1)*pageSize,page*pageSize),total:records.length,page,pageSize})
  }
  missing()
}
const server = createServer((req,res) => {
  const ctx = { requestId:randomUUID(), ip:process.env.DOCFLOW_TRUST_LOCAL_PROXY === '1' && ['127.0.0.1','::1'].includes(req.socket.remoteAddress) ? req.headers['x-real-ip'] || req.socket.remoteAddress : req.socket.remoteAddress }
  res.setHeader('X-Request-Id',ctx.requestId)
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  route(req,res,ctx).catch(error => {
    if(ctx.user && ['STATE_CONFLICT','VERSION_MISMATCH'].includes(error.code)){
      try {tx(()=>record(ctx,'FILE_CONFLICT',{result:'FAILURE',reason:error.message,projectId:ctx.projectId,fileId:ctx.fileId}))}catch{}
    }
    if (res.headersSent || res.destroyed) { res.destroy(); return }
    if (!error.status) console.error(ctx.requestId,error)
    res.removeHeader('Content-Length')
    send(res,error.status || 500,{code:error.code && error.status ? error.code : 'INTERNAL_ERROR',message:error.status ? error.message : '服务暂时无法处理此请求',requestId:ctx.requestId})
  })
})
server.requestTimeout = 15 * 60_000
server.listen(Number(process.env.DOCFLOW_PORT || 8080),'127.0.0.1',() => console.log('Docflow API',server.address()))
for (const t of all('uploads')) if (t.status === 'MERGING') void merge(t)
for (const d of all('downloads')) if (d.status === 'BUILDING' && d.expires > now()) void zip(d)
// Keep historical bytes and IDs. Already submitted records take precedence.
tx(()=>{
  const seen=new Map()
  const active=all('files').filter(f=>!f.deleted&&!f.archived&&f.sha256)
  active.sort((a,b)=>Number(b.state==='SUBMITTED')-Number(a.state==='SUBMITTED')||
    Number(!!b.returnOfFileId)-Number(!!a.returnOfFileId)||b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id))
  for(const f of active){
    const key=JSON.stringify([f.projectId,f.phase,f.sha256])
    if(!seen.has(key)){seen.set(key,f.id);continue}
    if(f.sealed&&f.state==='SAVED')continue
    set('files',f.id,{...f,archived:true})
    record(null,'FILE_DUPLICATE',{projectId:f.projectId,fileId:f.id,reason:'归档历史重复记录，保留 '+seen.get(key)})
  }
})
tx(()=>{
 const paths=new Map()
 for(const x of all('files').sort((a,b)=>a.updatedAt.localeCompare(b.updatedAt))){
   const k=JSON.stringify([x.projectId,x.phase,x.relativePath||x.name])
   const prev=paths.get(k)
   if(!x.logicalFileId){
     x.logicalFileId=prev?.logicalFileId||x.id
     x.revisionNo=(prev?.revisionNo||0)+1
     x.autoSubmitSelected=activeDraft(x)
     if(x.state==='SUBMITTED')x.reviewStatus=x.archived?'RETURNED':x.returnOfFileId?'PENDING_RECHECK':'PENDING_CHECK'
     if(prev&&activeDraft(prev)&&!prev.sealed&&activeDraft(x))set('files',prev.id,{...prev,autoSubmitSelected:false})
     set('files',x.id,x)
   }
   paths.set(k,x)
 }
})
const tick = () => void settleAndClean().catch(console.error)
tick()
setInterval(tick, Number(process.env.DOCFLOW_MAINTENANCE_MS || 10_000)).unref()
