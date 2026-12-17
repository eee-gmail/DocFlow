import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deadline, officialCalendar, workdays } from './calendar.mjs'

const time = value => Date.parse(value)

test('a Beijing phase runs through the twentieth workday across New Year', () => {
  const accepted = time('2026-12-07T09:00:00+08:00')
  const cutoff = deadline(accepted, officialCalendar)
  assert.equal(cutoff, time('2027-01-06T00:00:00+08:00'))
  assert.equal(workdays(accepted, cutoff, officialCalendar), 20)
  assert.equal(workdays(time('2026-12-10T15:00:00+08:00'), cutoff, officialCalendar), 17)
})

test('remaining workdays switch at Beijing midnight and exclude both boundary dates', () => {
  const cutoff = time('2026-12-15T13:30:00+08:00')
  assert.equal(workdays(time('2026-12-13T15:59:59Z'), cutoff, officialCalendar), 1)
  assert.equal(workdays(time('2026-12-13T16:00:00Z'), cutoff, officialCalendar), 0)
  assert.equal(workdays(cutoff, cutoff, officialCalendar), 0)
})

test('makeup weekends count as workdays and holidays do not', () => {
  const before = time('2026-01-02T12:00:00+08:00')
  const after = time('2026-01-06T00:00:00+08:00')
  assert.equal(workdays(before, after, officialCalendar), 2)
  assert.equal(workdays(before, after, {}), 1)
})
