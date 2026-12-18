export type Phase = 'ACCEPTANCE' | 'REGISTRATION'
export type User = { id: string; username: string; displayName: string; role: 'INTERNAL' | 'EXTERNAL'; organizationId: string }
export type Project = { id: string; code: string; name: string; issuer: string; organizationId: string; phase: Phase;
  opensAt: string; closesAt: string; effectiveClosesAt: string; canUpload: boolean; canDownload: boolean; pendingReviewCount?: number; savedFileCount?: number; remainingWorkdays: number; totalWorkdays?: number; serverNow: string; calendarVersion: string; version: number }
export type FileRow = { id: string; projectId: string; name: string; phase: Phase; size: number; contentType: string; sha256: string;
  logicalFileId:string; revisionNo:number;autoSubmitSelected:boolean;reviewStatus?:'PENDING_CHECK'|'PENDING_RECHECK'|'APPROVED'|'RETURNED';reviewedBy?:string;reviewedAt?:string;reviewComment?:string;
  state: 'SAVED' | 'SUBMITTED'; version: number; updatedAt: string; uploaderId: string; relativePath?: string; supersedesFileId?: string; submittedAt?: string; submissionMethod?:'AUTO'|'MANUAL'; bytesChanged?:boolean; returnOfFileId?: string; returnedAt?: string; returnedBy?: string; returnReason?: string }
export type FileVersion = { fileId: string; version: number }
export type Upload = { duplicate?:boolean; uploadId: string; status: 'UPLOADING' | 'MERGING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'EXPIRED';
  chunkSize: number; totalChunks: number; uploadedChunks: number[]; expiresAt: string; errorCode?: string; file?: FileRow }
export type Init = { projectId: string; name: string; size: number; sha256: string; chunkSize: number; relativePath?: string; replace?: FileVersion }
export type Download = { id: string; status: 'READY' | 'BUILDING' | 'FAILED' | 'EXPIRED'; expiresAt: string; errorCode?: string }
export type Log = { source?:string;taskId?:string;name?:string;bytes?:number;uploadId?:string; id: string; time: string; actor: string; role: string; organizationId?: string; action: string; result: string;
  projectId?: string; fileId?: string; ip?: string; requestId: string; userId?: string; reason?: string; draftFileId?: string; originalVersion?: number; closesAt?: string; effectiveClosesAt?: string }
export type LogPage = { page: number; pageSize: number; total: number; items: Log[] }
export const phaseName = (phase: Phase) => phase === 'ACCEPTANCE' ? '受理' : '注册'
export { timestamp } from '../lib/beijingTime'
export const fileVersion = (f: FileRow): FileVersion => ({ fileId: f.id, version: f.version })
