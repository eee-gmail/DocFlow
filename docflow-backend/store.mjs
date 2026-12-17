import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { day, deadline, officialCalendar } from './calendar.mjs'
export { day, deadline, workdays } from './calendar.mjs'

export const root = resolve(process.env.DOCFLOW_DATA || fileURLToPath(new URL('./data/', import.meta.url)))
export const pathFor = (folder, id = '') => resolve(root, folder, id)
for (const folder of ['objects', 'staging', 'archives']) mkdirSync(pathFor(folder), { recursive: true })
const database = new DatabaseSync(pathFor('metadata.sqlite'))
database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
const tables = ['projects', 'files', 'uploads', 'sessions', 'logs', 'downloads', 'keys', 'settlements', 'seeds']
for (const table of tables) database.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, payload TEXT NOT NULL)`)
export const get = (table, id) => {
  const row = database.prepare(`SELECT payload FROM ${table} WHERE id=?`).get(id)
  return row && JSON.parse(row.payload)
}
export const all = (table) => database.prepare(`SELECT payload FROM ${table}`).all().map(row => JSON.parse(row.payload))
export const set = (table, id, data) => database.prepare(`INSERT INTO ${table} VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`).run(id, JSON.stringify(data))
export const del = (table, id) => database.prepare(`DELETE FROM ${table} WHERE id=?`).run(id)
export function tx(work) {
  database.exec('BEGIN IMMEDIATE')
  try { const result = work(); database.exec('COMMIT'); return result }
  catch (error) { database.exec('ROLLBACK'); throw error }
}
export const calendar = process.env.DOCFLOW_CALENDAR
  ? JSON.parse(readFileSync(process.env.DOCFLOW_CALENDAR, 'utf8'))
  : officialCalendar
export const calendarVersion = 'calendar-' + createHash('sha256').update(JSON.stringify(Object.entries(calendar).sort())).digest('hex').slice(0,12)
export const now = () => Date.now() + Number(process.env.DOCFLOW_CLOCK_OFFSET_MS || 0)
export const iso = (ms = now()) => new Date(ms).toISOString()
const salt = randomUUID()
const demoHash = scryptSync('demo123', salt, 64)
export const verifyPassword = value => typeof value === 'string' && value.length < 200 && timingSafeEqual(demoHash, scryptSync(value, salt, 64))
export const users = [
  { id: 'u-a', username: 'sponsor_a', displayName: '机构 A 用户', role: 'EXTERNAL', organizationId: 'A' },
  { id: 'u-b', username: 'sponsor_b', displayName: '机构 B 用户', role: 'EXTERNAL', organizationId: 'B' },
  { id: 'u-review', username: 'reviewer', displayName: '内部审核员', role: 'INTERNAL', organizationId: 'INTERNAL' },
]
export function newProject(data, time, phase = 'ACCEPTANCE') {
  return { ...data, id: data.id || randomUUID(), phase, version: 1, opens: time,
    closes: deadline(time, calendar), overrides: calendar, calendarVersion, grant: null, closed: false }
}
if (!get('seeds', 'projects')) tx(() => {
  const rows = [
    ['p-001', 'NEEQ-001', '华辰科技公开发行项目', 'A', -3, 'ACCEPTANCE'],
    ['p-002', 'NEEQ-002', '云帆精密定向发行项目', 'A', -2, 'REGISTRATION'],
    ['p-003', 'NEEQ-003', '睿科材料公开发行项目', 'B', -40, 'ACCEPTANCE'],
    ['p-004', 'NEEQ-004', '恒岳智造注册项目', 'B', -4, 'REGISTRATION'],
  ]
  for (const [id, code, name, organizationId, days, phase] of rows) {
    const time = now() + days * day
    set('projects', id, newProject({ id, code, name, issuer: name.slice(0, 4), organizationId, accepted: time - (phase === 'REGISTRATION' ? 40 * day : 0) }, time, phase))
  }
  set('seeds', 'projects', true)
})

// Upgrade active built-in rehearsal records created before the holiday calendar existed.
if (!process.env.DOCFLOW_CALENDAR) tx(() => {
  const at = now()
  for (const id of ['p-001', 'p-002', 'p-003', 'p-004']) {
    const project = get('projects', id)
    if (!project || project.closed || project.grant || project.closes <= at ||
        project.calendarVersion !== 'pinned-v1' || Object.keys(project.overrides || {}).length) continue
    set('projects', id, {
      ...project,
      closes: deadline(project.opens, officialCalendar),
      overrides: officialCalendar,
      calendarVersion,
      version: project.version + 1,
    })
  }
})
