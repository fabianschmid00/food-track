import test from 'node:test'
import assert from 'node:assert/strict'
import { buildExport, parseBackup, isSecretSetting, logKey } from '../src/lib/backup.ts'

const log = {
  food_name: 'Reis gekocht', calories_per_100g: 112, protein_per_100g: 2.5, carbs_per_100g: 24.6, fat_per_100g: 0.2,
  quantity_g: 200, calories: 224, protein: 5, carbs: 49.2, fat: 0.4, date: '2026-12-20', logged_at: 1766230000000, source: 'search' as const,
}
const food = { name: 'Mein Müsli', calories_per_100g: 380, protein_per_100g: 12, carbs_per_100g: 60, fat_per_100g: 8, source: 'custom' as const, created_at: 1 }

test('export leaves out every API key', () => {
  const text = buildExport({
    foods: [food],
    logs: [log],
    settings: [
      { key: 'gemini_api_key', value: 'AIzaSECRET' },
      { key: 'usda_api_key', value: 'USDASECRET' },
      { key: 'goal_calories', value: 2200 },
      { key: 'language', value: 'de' },
    ],
  })
  assert.ok(!text.includes('SECRET'))
  const json = JSON.parse(text)
  assert.deepEqual(json.settings.map((s: { key: string }) => s.key), ['goal_calories', 'language'])
  assert.equal(isSecretSetting('gemini_api_key'), true)
  assert.equal(isSecretSetting('goal_calories'), false)
})

test('an export can be read back unchanged', () => {
  const back = parseBackup(buildExport({ foods: [food], logs: [log], settings: [{ key: 'goal_protein', value: 150 }] }))
  assert.equal(back.logs.length, 1)
  assert.equal(logKey(back.logs[0]), logKey(log))
  assert.equal(back.logs[0].date, '2026-12-20')
  assert.equal(back.logs[0].calories, 224)
  assert.equal(back.foods[0].name, 'Mein Müsli')
  assert.deepEqual(back.settings, [{ key: 'goal_protein', value: 150 }])
})

test('an old export (with ids and keys) is accepted, keys are dropped', () => {
  const old = JSON.stringify({
    foods: [{ id: 3, ...food }],
    logs: [{ id: 7, ...log }],
    settings: [{ key: 'gemini_api_key', value: 'AIzaSECRET' }, { key: 'goal_fat', value: 70 }],
  })
  const back = parseBackup(old)
  assert.equal('id' in back.logs[0], false)
  assert.equal('id' in back.foods[0], false)
  assert.deepEqual(back.settings, [{ key: 'goal_fat', value: 70 }])
})

test('broken rows are dropped, totals are recomputed', () => {
  const back = parseBackup(JSON.stringify({
    logs: [
      { ...log, calories: 99999 },
      { food_name: '', calories_per_100g: 100, quantity_g: 100 },
      { food_name: 'x', calories_per_100g: 'abc', quantity_g: 100 },
      { food_name: 'y', calories_per_100g: 100, quantity_g: 0 },
      null,
    ],
  }))
  assert.equal(back.logs.length, 1)
  assert.equal(back.logs[0].calories, 224)
})

test('files that are not a backup are rejected', () => {
  assert.throws(() => parseBackup('hello'))
  assert.throws(() => parseBackup('[1,2,3]'))
  assert.throws(() => parseBackup('{"something":"else"}'))
})
