import test from 'node:test'
import assert from 'node:assert/strict'
import { localDateString, shiftDate, isValidDateString } from '../src/lib/dates.ts'

// npm test runs with TZ=Europe/Berlin.

test('just after midnight local time is already the new day', () => {
  // 00:30 on 15 July in Berlin is 22:30 UTC on 14 July. The old code used the UTC date.
  const d = new Date('2026-07-14T22:30:00Z')
  assert.equal(d.toISOString().slice(0, 10), '2026-07-14')
  assert.equal(localDateString(d), '2026-07-15')
})

test('winter time is handled too', () => {
  assert.equal(localDateString(new Date('2026-12-31T23:30:00Z')), '2027-01-01')
})

test('shiftDate crosses months, years and the DST change', () => {
  assert.equal(shiftDate('2026-03-01', -1), '2026-02-28')
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01')
  assert.equal(shiftDate('2026-03-29', 1), '2026-03-30')   // clocks go forward
  assert.equal(shiftDate('2026-10-25', 1), '2026-10-26')   // clocks go back
})

test('isValidDateString', () => {
  assert.equal(isValidDateString('2026-12-26'), true)
  assert.equal(isValidDateString('26.12.2026'), false)
  assert.equal(isValidDateString(20261226), false)
})
