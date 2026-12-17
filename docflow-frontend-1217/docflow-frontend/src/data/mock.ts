import type { AuditLog, Project, StoredFile, User } from '../types'

export const users: User[] = [
  { id: 'u-ext-a', username: 'sponsor_a', displayName: '张明远', role: 'external', organization: '保荐机构 A', initials: '张' },
  { id: 'u-ext-b', username: 'sponsor_b', displayName: '林晓岚', role: 'external', organization: '保荐机构 B', initials: '林' },
  { id: 'u-internal', username: 'reviewer', displayName: '周审核', role: 'internal', organization: '股转系统', initials: '周' },
]

export const projects: Project[] = [
  {
    id: 'p-001', code: 'NEEQ-2026-041', name: '华辰科技公开发行项目', issuer: '华辰科技股份有限公司',
    organization: '保荐机构 A', stage: '受理阶段', state: '进行中', acceptedAt: '2026-11-25',
    deadline: '2026-12-23 18:00', daysLeft: 10, fileCount: 18, submittedCount: 12, totalSize: 7.8 * 1024 ** 3,
  },
  {
    id: 'p-002', code: 'NEEQ-2026-037', name: '云帆精密定向发行项目', issuer: '云帆精密制造股份有限公司',
    organization: '保荐机构 A', stage: '注册阶段', state: '即将到期', acceptedAt: '2026-10-09', registrationAt: '2026-11-17',
    deadline: '2026-12-12 18:00', daysLeft: 3, fileCount: 31, submittedCount: 26, totalSize: 15.4 * 1024 ** 3,
  },
  {
    id: 'p-003', code: 'NEEQ-2026-029', name: '睿科材料公开发行项目', issuer: '睿科新材料股份有限公司',
    organization: '保荐机构 B', stage: '受理阶段', state: '已超期', acceptedAt: '2026-10-28',
    deadline: '2026-11-25 18:00', daysLeft: -10, fileCount: 22, submittedCount: 20, totalSize: 11.2 * 1024 ** 3,
  },
  {
    id: 'p-004', code: 'NEEQ-2026-044', name: '恒岳智造注册项目', issuer: '恒岳智能装备股份有限公司',
    organization: '保荐机构 B', stage: '注册阶段', state: '进行中', acceptedAt: '2026-09-14', registrationAt: '2026-12-01',
    deadline: '2026-12-29 18:00', daysLeft: 14, fileCount: 15, submittedCount: 8, totalSize: 5.6 * 1024 ** 3,
  },
]

export const initialFiles: StoredFile[] = [
  { id: 'f-1', projectId: 'p-001', name: '发行保荐书（申报稿）.pdf', size: 486 * 1024 ** 2, type: 'PDF', state: '已提交', phase: '受理阶段', uploader: '张明远', updatedAt: '2026-12-08 16:42', hash: 'a81d…3f29' },
  { id: 'f-2', projectId: 'p-001', name: '尽职调查工作底稿-财务核查.zip', size: 2.42 * 1024 ** 3, type: 'ZIP', state: '已保存', phase: '受理阶段', uploader: '张明远', updatedAt: '2026-12-09 10:18', hash: '78ce…91ba' },
  { id: 'f-3', projectId: 'p-001', name: '法律意见书.pdf', size: 218 * 1024 ** 2, type: 'PDF', state: '已保存', phase: '受理阶段', uploader: '张明远', updatedAt: '2026-12-09 09:54', hash: 'd102…7cc4' },
  { id: 'f-4', projectId: 'p-002', name: '注册阶段补充核查底稿.zip', size: 3.85 * 1024 ** 3, type: 'ZIP', state: '已保存', phase: '注册阶段', uploader: '张明远', updatedAt: '2026-12-08 19:33', hash: '0f4a…11de' },
  { id: 'f-5', projectId: 'p-003', name: '招股说明书.pdf', size: 618 * 1024 ** 2, type: 'PDF', state: '已提交', phase: '受理阶段', uploader: '林晓岚', updatedAt: '2026-11-25 17:48', hash: '61d9…45c0' },
  { id: 'f-6', projectId: 'p-004', name: '注册批文附件.pdf', size: 96 * 1024 ** 2, type: 'PDF', state: '已提交', phase: '注册阶段', uploader: '林晓岚', updatedAt: '2026-12-06 14:21', hash: 'b90a…e5d2' },
]

export const auditLogs: AuditLog[] = [
  { id: 'l-1', time: '2026-12-09 15:21:08', user: '张明远', roleOrg: '外部 · 保荐机构 A', project: '华辰科技公开发行项目', file: '尽职调查工作底稿-财务核查.zip', action: '上传完成', result: '成功', ip: '10.24.18.32' },
  { id: 'l-2', time: '2026-12-09 14:52:41', user: '周审核', roleOrg: '内部 · 股转系统', project: '睿科材料公开发行项目', action: '放开上传权限', result: '成功', ip: '10.12.6.18' },
  { id: 'l-3', time: '2026-12-09 11:35:19', user: '林晓岚', roleOrg: '外部 · 保荐机构 B', project: '睿科材料公开发行项目', file: '招股说明书.pdf', action: '替换文件', result: '失败', ip: '10.33.7.91' },
  { id: 'l-4', time: '2026-12-09 10:18:03', user: '张明远', roleOrg: '外部 · 保荐机构 A', project: '华辰科技公开发行项目', file: '法律意见书.pdf', action: '保存文件', result: '成功', ip: '10.24.18.32' },
  { id: 'l-5', time: '2026-12-08 19:36:55', user: '系统任务', roleOrg: '系统', project: '云帆精密定向发行项目', file: '阶段一反馈回复.pdf', action: '自动提交', result: '成功', ip: '—' },
  { id: 'l-6', time: '2026-12-08 16:42:10', user: '张明远', roleOrg: '外部 · 保荐机构 A', project: '华辰科技公开发行项目', file: '发行保荐书（申报稿）.pdf', action: '提交文件', result: '成功', ip: '10.24.18.32' },
]
