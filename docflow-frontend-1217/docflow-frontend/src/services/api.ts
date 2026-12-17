import type { Download, FileRow, FileVersion, Init, LogPage, Project, Upload, User } from './contract'

const base = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '')
let csrf = ''
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly requestId?: string) { super(message) }
}
export async function checked(response: Response) {
  if (!response.ok) {
    const data = await response.json().catch(() => null) ?? {}
    if ((response.status === 401 || data.code === 'CSRF_INVALID') && !response.url.endsWith('/auth/login')) {
      csrf = ''
      window.dispatchEvent(new Event('session-expired'))
    }
    const errors = Array.isArray(data.details) ? data.details.filter((detail: { fileId?: string; message?: string } | null) =>
      detail && typeof detail.fileId === 'string' && typeof detail.message === 'string') : []
    const first = errors[0]
    const detail = first ? `（${first.fileId}：${first.message}${errors.length > 1 ? `，共 ${errors.length} 项` : ''}）` : ''
    throw new ApiError((data.message || `请求失败（${response.status}）`) + detail, response.status, data.code, data.requestId || response.headers.get('X-Request-Id'))
  }
  return response
}
export async function request<T>(url: string, method = 'GET', body?: object | Blob, options?: {
  key?: string; signal?: AbortSignal; headers?: Record<string, string>
}): Promise<T> {
  const headers = new Headers(options?.headers)
  if (method !== 'GET' && csrf) headers.set('X-CSRF-Token', csrf)
  if (options?.key) headers.set('Idempotency-Key', options.key)
  if (body && !(body instanceof Blob)) headers.set('Content-Type', 'application/json')
  const response = await checked(await fetch(base + url, {
    method, headers, credentials: 'same-origin', signal: options?.signal,
    body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined,
  }))
  csrf = response.headers.get('X-CSRF-Token') ?? csrf
  return response.status === 204 ? undefined as T : response.json()
}
const id = encodeURIComponent
const project = (p: string) => '/projects/' + id(p)
const upload = (u: string) => '/uploads/' + id(u)
const file = (f: string) => '/files/' + id(f)
const download = (d: string) => '/downloads/' + id(d)
const mutation = <T,>(url: string, method: string, body: object, key: string = crypto.randomUUID()) =>
  request<T>(url, method, body, { key })

export type Notice={id:string;projectId:string;time:string;action:'RETURN'|'GRANT'|'CHECK_PASS'|'RECHECK_PASS';name?:string;reason:string;effectiveClosesAt?:string}
export function reportEvent(action:string,t:{id:string;name:string;projectId:string;uploaded?:number;bytes?:number}){
  const body={action,taskId:t.id,projectId:t.projectId,name:t.name,bytes:t.uploaded??t.bytes??0}
  const key=crypto.randomUUID()
  const post=()=>mutation('/transfer-events','POST',body,key)
  const session = csrf
  void post().catch(error => {
    if (!session || session !== csrf || (error instanceof ApiError && error.status < 500)) throw error
    return post()
  }).catch(() => {
    if (session && session === csrf) window.dispatchEvent(new Event('audit-missed'))
  })
}
export const api = {
  approve:(p:string,files:FileVersion[],comment:string)=>mutation<FileRow[]>(project(p)+'/approve-files','POST',{files,comment}),
  decisions:(id:string)=>request<{fileId:string;time:string;userId:string;action:string;reason:string}[]>(file(id)+'/review-history'),
  revisions:(id:string)=>request<FileRow[]>(file(id)+'/revisions'),
  choose:(f:FileVersion)=>mutation<FileRow>(file(f.fileId)+'/auto-submit-selection','PUT',{version:f.version}),
  verify:(id:string)=>request<{fileId:string;sha256:string;verifiedAt:string}>(file(id)+'/verify','POST'),
  notices:()=>request<Notice[]>('/notifications'),
  login: (username: string, password: string) => request<User>('/auth/login', 'POST', { username, password }),
  me: () => request<User>('/auth/me'),
  logout: async () => { await request<void>('/auth/logout', 'POST'); csrf = '' },
  projects: () => request<Project[]>('/projects'),
  project: (p: string) => request<Project>(project(p)),
  files: (p: string) => request<FileRow[]>(project(p) + '/files'),
  create: (body: { code: string; name: string; issuer: string; organizationId: string; acceptedAt: string }) => mutation<Project>('/projects', 'POST', body),
  edit: (p: string, body: { name: string; issuer: string; version: number }) => mutation<Project>(project(p), 'PATCH', body),
  advance: (p: string, registrationAt: string, version: number) => mutation<Project>(project(p) + '/phase', 'POST', { registrationAt, version }),
  grant: (p: string, until: string, reason: string) => mutation<Project>(project(p) + '/upload-window', 'POST', { until, reason }),
  returnFiles: (p: string, phase: Project['phase'], files: FileVersion[], reason: string) =>
    mutation<FileRow[]>(project(p) + '/return-files', 'POST', { phase, files, reason }),
  submit: (p: string, files: FileVersion[]) => mutation<FileRow[]>(project(p) + '/submit', 'POST', { files }),
  remove: (f: FileVersion) => request<void>(file(f.fileId), 'DELETE', undefined, { headers: { 'If-Match': `"${f.version}"` } }),
  init: (body: Init, key: string, signal: AbortSignal) => request<Upload>('/uploads/init', 'POST', body, { key, signal }),
  task: (u: string, signal?: AbortSignal) => request<Upload>(upload(u), 'GET', undefined, { signal }),
  chunk: (u: string, n: number, bytes: Blob, digest: string, signal: AbortSignal) => request<void>(upload(u) + '/chunks/' + n, 'PUT', bytes, {
    signal, headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': digest },
  }),
  complete: (u: string, signal: AbortSignal) => request<Upload>(upload(u) + '/complete', 'POST', undefined, { signal }),
  cancel: (u: string) => request<void>(upload(u), 'DELETE'),
  download: (files: FileVersion[], key: string = crypto.randomUUID(), signal?: AbortSignal) =>
    request<Download>('/downloads', 'POST', { files }, { key, signal }),
  downloadStatus: (d: string, signal?: AbortSignal) => request<Download>(download(d), 'GET', undefined, { signal }),
  content: (f: string, d?: string) => base + file(f) + '/content' + (d ? '?mode=download&downloadId=' + id(d) : '?mode=preview'),
  archive: (d: string) => base + download(d) + '/archive',
  logs: (query: URLSearchParams) => request<LogPage>('/audit-logs?' + query),
}
