import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { findCandidates, type BlsRow } from '../src/lib/bls-match.ts'

const rows: BlsRow[] = JSON.parse(fs.readFileSync(new URL('../public/bls-data.json', import.meta.url), 'utf8')).foods
const cases: { query: string; expect: string[] }[] = JSON.parse(fs.readFileSync(new URL('../bench/retrieval-cases.json', import.meta.url), 'utf8'))

test('every expected entry in the retrieval cases exists in the table', () => {
  const names = new Set(rows.map(r => r[0]))
  for (const c of cases) for (const e of c.expect) assert.ok(names.has(e), e)
})

test('the right entry is on the shortlist for everyday foods', () => {
  let top1 = 0
  const missed: string[] = []
  for (const c of cases) {
    const got = findCandidates(rows, c.query, 10).map(x => x.row[0])
    const rank = got.findIndex(n => c.expect.includes(n))
    if (rank === 0) top1++
    if (rank < 0) missed.push(c.query)
  }
  assert.deepEqual(missed, [])
  assert.ok(top1 / cases.length >= 0.8, `only ${top1}/${cases.length} first`)
})

test('cooked and dry rice stay distinguishable', () => {
  assert.equal(findCandidates(rows, 'Reis gekocht', 1)[0].row[0], 'Reis gekocht')
  assert.ok(findCandidates(rows, 'Reis poliert roh', 3).some(c => c.row[0] === 'Reis poliert, roh'))
})

test('nonsense finds nothing', () => {
  assert.deepEqual(findCandidates(rows, 'xyzzyqq', 10), [])
  assert.deepEqual(findCandidates(rows, '', 10), [])
})
