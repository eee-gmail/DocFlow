const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export const beijingExample = '2026年12月10日 18时30分'

export function timestamp(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const parts = Object.fromEntries(beijing.formatToParts(date).map(part => [part.type, part.value]))
  return `${parts.year}年${parts.month}月${parts.day}日 ${parts.hour}时${parts.minute}分`
}

export function parseBeijingTime(value: string, label: string) {
  const match = value.trim().match(/^(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*(\d{1,2})时\s*(\d{1,2})分$/)
  if (match) {
    const [, year, ...fields] = match
    const [month, day, hour, minute] = fields.map(field => field.padStart(2, '0'))
    const local = `${year}-${month}-${day}T${hour}:${minute}:00`
    const date = new Date(`${local}+08:00`)
    if (year !== '0000' && hour < '24' && !Number.isNaN(date.getTime())) {
      const roundTrip = new Date(date.getTime() + 8 * 3600000)
      if (roundTrip.toISOString().slice(0, 19) === local) return date.toISOString()
    }
  }
  throw new Error(`${label}请输入有效的北京时间，例如 ${beijingExample}`)
}
