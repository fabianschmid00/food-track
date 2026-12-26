import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { estimateFood, parseExtraction, parseJsonLoose, parsePicks, plausibleMatch, scaleToTotal, shortlist, totals, type ModelCall, type ModelRequest } from '../src/lib/estimate.ts'
import type { BlsRow } from '../src/lib/bls-match.ts'

const rows: BlsRow[] = JSON.parse(fs.readFileSync(new URL('../public/bls-data.json', import.meta.url), 'utf8')).foods

const item = (over: Record<string, unknown> = {}) => ({
  name: 'Reis', quantity_desc: '200 g gekochter Reis', quantity_g: 200,
  calories_per_100g: 130, protein_per_100g: 2.7, carbs_per_100g: 28, fat_per_100g: 0.3,
  lookup_terms: ['Reis gekocht'], ...over,
})

test('parseJsonLoose accepts fenced and wrapped JSON', () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 })
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(parseJsonLoose('Here you go: [1,2] hope it helps'), [1, 2])
  assert.throws(() => parseJsonLoose('no json here'))
})

test('parseExtraction cleans up what a model returns', () => {
  const out = parseExtraction(JSON.stringify({ items: [
    item(),
    item({ name: '  ', quantity_g: 100 }),                       // no name
    item({ name: 'Nichts', quantity_g: 0 }),                     // no amount
    item({ name: 'Negativ', quantity_g: -50 }),
    item({ name: 'Öl', calories_per_100g: 9000, fat_per_100g: 250, quantity_g: '10' }),   // impossible values, string number
    item({ name: 'Kaputt', calories_per_100g: 'viel' }),
    'garbage',
  ] }))
  assert.deepEqual(out.map(i => i.name), ['Reis', 'Öl'])
  assert.equal(out[1].calories_per_100g, 900)
  assert.equal(out[1].fat_per_100g, 100)
  assert.equal(out[1].quantity_g, 10)
})

test('parseExtraction accepts a bare array (the old response shape)', () => {
  assert.equal(parseExtraction(JSON.stringify([item()])).length, 1)
  assert.deepEqual(parseExtraction('{"items":[]}'), [])
})

test('plausibleMatch rejects dry-for-cooked and accepts close values', () => {
  assert.equal(plausibleMatch(130, 112), true)     // cooked rice, model vs table
  assert.equal(plausibleMatch(130, 351), false)    // table entry is dry rice
  assert.equal(plausibleMatch(350, 112), false)
  assert.equal(plausibleMatch(2, 1), true)         // black coffee
  assert.equal(plausibleMatch(15, 90), false)
})

test('shortlist merges several lookup terms without duplicates', () => {
  const list = shortlist(rows, ['Spaghetti gekocht', 'Teigwaren gekocht'])
  const names = list.map(r => r[0])
  assert.ok(names.includes('Teigwaren eifrei, gekocht'))
  assert.equal(new Set(names).size, names.length)
  assert.ok(list.length <= 10)
})

/** A fake model: answers step 1 with the given items and step 2 through pick(). */
function fakeModel(items: unknown[], pick: (q: { item: number; food: string; candidates: { id: number; name: string }[] }) => number) {
  const requests: ModelRequest[] = []
  const call: ModelCall = async req => {
    requests.push(req)
    if (requests.length === 1) return { text: JSON.stringify({ items }), usage: { input: 500, output: 200 } }
    const questions = JSON.parse(req.user)
    return { text: JSON.stringify({ picks: questions.map((q: never) => ({ item: (q as { item: number }).item, candidate: pick(q) })) }), usage: { input: 800, output: 50 } }
  }
  return { call, requests }
}

test('grounding replaces the model numbers with the BLS entry it picked', async () => {
  const { call, requests } = fakeModel(
    [item(), item({ name: 'Hähnchenbrust', quantity_g: 150, calories_per_100g: 165, lookup_terms: ['Hähnchenbrustfilet gebraten'] })],
    q => q.candidates.findIndex(c => c.name === (q.item === 0 ? 'Reis gekocht' : 'Hähnchenbrustfilet gebraten'))
  )
  const res = await estimateFood({ call, lang: 'de', text: '200g Reis, 150g Hähnchen', bls: rows })
  assert.equal(res.calls, 2)
  assert.equal(requests.length, 2)
  assert.deepEqual(res.items.map(i => i.bls_name), ['Reis gekocht', 'Hähnchenbrustfilet gebraten'])
  assert.equal(res.items[0].calories_per_100g, 112)
  assert.equal(res.items[1].protein_per_100g, 30.7)
  assert.equal(res.items[0].quantity_g, 200)                 // amounts stay the model's
  assert.equal(res.raw[0].calories_per_100g, 130)            // and its own numbers are kept for comparison
  assert.equal(Math.round(totals(res.items).calories), Math.round(112 * 2 + 145 * 1.5))
  assert.deepEqual(res.usage, { input: 1300, output: 250 })
  assert.equal('lookup_terms' in res.items[0], false)
})

test('a pick of -1 or an implausible pick keeps the model numbers', async () => {
  const { call } = fakeModel(
    [item(), item({ name: 'Proteinriegel', calories_per_100g: 380, lookup_terms: ['Müsli-Riegel'] })],
    q => (q.item === 0 ? q.candidates.findIndex(c => c.name.includes('roh')) : -1)
  )
  const res = await estimateFood({ call, lang: 'de', text: 'x', bls: rows })
  assert.equal(res.items[0].bls_name, undefined)             // dry rice was picked: rejected by the plausibility check
  assert.equal(res.items[0].calories_per_100g, 130)
  assert.equal(res.items[1].bls_name, undefined)
})

test('English users get the English BLS name', async () => {
  const { call } = fakeModel([item({ name: 'Rice' })], q => q.candidates.findIndex(c => c.name === 'Reis gekocht'))
  const res = await estimateFood({ call, lang: 'en', text: 'rice', bls: rows })
  assert.match(res.items[0].bls_name ?? '', /rice/i)
})

test('if the second request fails the estimate still comes back', async () => {
  let n = 0
  const call: ModelCall = async () => {
    if (++n === 1) return { text: JSON.stringify({ items: [item()] }) }
    throw new Error('503')
  }
  const res = await estimateFood({ call, lang: 'de', text: 'Reis', bls: rows })
  assert.equal(res.items.length, 1)
  assert.equal(res.items[0].calories_per_100g, 130)
})

test('without BLS data there is exactly one request', async () => {
  const { call, requests } = fakeModel([item()], () => 0)
  const res = await estimateFood({ call, lang: 'de', text: 'Reis', bls: null })
  assert.equal(requests.length, 1)
  assert.equal(res.items[0].bls_name, undefined)
})

test('a photo is passed to the model, and the prompt differs from text mode', async () => {
  const { call, requests } = fakeModel([], () => -1)
  const res = await estimateFood({ call, lang: 'de', image: { base64: 'AAAA', mimeType: 'image/jpeg' }, bls: rows })
  assert.deepEqual(res.items, [])
  assert.equal(requests.length, 1)                           // nothing found: no second request
  assert.equal(requests[0].image?.base64, 'AAAA')
  assert.match(requests[0].system, /photo/)
  assert.match(requests[0].system, /German/)
})

test('a weighed total is told to the model and the items are scaled to it', async () => {
  const { call, requests } = fakeModel([item({ quantity_g: 200 }), item({ name: 'Hähnchen', quantity_g: 100, calories_per_100g: 165, lookup_terms: [] })], () => -1)
  const res = await estimateFood({ call, lang: 'de', image: { base64: 'AAAA', mimeType: 'image/jpeg' }, totalWeightG: 450, bls: null })
  assert.match(requests[0].user, /450 g in total/)
  assert.deepEqual(res.items.map(i => i.quantity_g), [300, 150])
  assert.deepEqual(scaleToTotal([{ quantity_g: 100 }], 0), [{ quantity_g: 100 }])
  const plain = await estimateFood({ call: fakeModel([item()], () => -1).call, lang: 'de', text: 'Reis', bls: null })
  assert.equal(plain.items[0].quantity_g, 200)
})

test('parsePicks ignores junk', () => {
  const picks = parsePicks('{"picks":[{"item":0,"candidate":3},{"item":"x","candidate":1},{"item":1,"candidate":-1}]}')
  assert.deepEqual([...picks.entries()], [[0, 3], [1, -1]])
})
