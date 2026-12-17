export const day = 86_400_000
const offset = 8 * 3600_000

// Each day key represents a calendar date in Asia/Shanghai.
const dayKey = time => new Date(time + offset).toISOString().slice(0, 10)
const dayIndex = time => Math.floor((time + offset) / day)
const midnight = index => index * day - offset

const holidayRanges = [
  // https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html
  ['2026-01-01', '2026-01-03'], ['2026-02-15', '2026-02-23'], ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'], ['2026-06-19', '2026-06-21'], ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
  // https://www.gov.cn/zhengce/content/202611/content_7085101.htm
  ['2027-01-01', '2027-01-03'], ['2027-02-05', '2027-02-13'], ['2027-04-03', '2027-04-05'],
  ['2027-05-01', '2027-05-05'], ['2027-06-09', '2027-06-09'], ['2027-09-15', '2027-09-15'],
  ['2027-10-01', '2027-10-07'],
]
const makeupDays = [
  '2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10',
  '2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09',
]
export const officialCalendar = {}
for (const [first, last] of holidayRanges) {
  for (let time = Date.parse(first + 'T00:00:00+08:00'); time <= Date.parse(last + 'T00:00:00+08:00'); time += day) {
    officialCalendar[dayKey(time)] = false
  }
}
for (const date of makeupDays) officialCalendar[date] = true
Object.freeze(officialCalendar)

function isWorking(index, overrides) {
  const weekday = new Date(index * day).getUTCDay()
  return overrides[dayKey(midnight(index))] ?? (weekday !== 0 && weekday !== 6)
}

const windowDays = Number(process.env.DOCFLOW_WINDOW_DAYS ?? 20)
if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 3650)
  throw new Error('DOCFLOW_WINDOW_DAYS 应为 1 到 3650 的整数')

export function deadline(start, overrides) {
  let count = 0
  let index = dayIndex(start)
  while (count < windowDays) {
    index++
    if (isWorking(index, overrides)) count++
  }
  return midnight(index + 1)
}

export function workdays(start, end, overrides) {
  if (start >= end) return 0
  let count = 0
  const endDay = dayIndex(end)
  for (let index = dayIndex(start) + 1; index < endDay; index++) {
    if (isWorking(index, overrides)) count++
  }
  return count
}
