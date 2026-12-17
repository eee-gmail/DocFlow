export type Role = 'external' | 'internal'
export type ProjectStage = '受理阶段' | '注册阶段'
export type ProjectState = '进行中' | '即将到期' | '已超期'
export type FileState = '上传中' | '已保存' | '已提交'
export type UploadState = 'hashing' | 'uploading' | 'paused' | 'retrying' | 'done' | 'error'

export interface User {
  id: string
  username: string
  displayName: string
  role: Role
  organization: string
  initials: string
}

export interface Project {
  id: string
  code: string
  name: string
  issuer: string
  organization: string
  stage: ProjectStage
  state: ProjectState
  acceptedAt: string
  registrationAt?: string
  deadline: string
  daysLeft: number
  fileCount: number
  submittedCount: number
  totalSize: number
  uploadOverrideUntil?: string
}

export interface StoredFile {
  id: string
  projectId: string
  name: string
  size: number
  type: string
  state: FileState
  phase: ProjectStage
  uploader: string
  updatedAt: string
  hash: string
}

export interface AuditLog {
  id: string
  time: string
  user: string
  roleOrg: string
  project: string
  file?: string
  action: string
  result: '成功' | '失败'
  ip: string
}

export interface UploadTask {
  id: string
  file?: File
  fingerprint: string
  name: string
  size: number
  progress: number
  hashProgress: number
  uploadedBytes: number
  speed: number
  state: UploadState
  chunkSize: number
  concurrency: number
  uploadedChunks: number[]
  retryCount: number
  fileHash?: string
  error?: string
}

export type View =
  | { page: 'dashboard' }
  | { page: 'project'; projectId: string }
  | { page: 'transfers' }
  | { page: 'logs' }
