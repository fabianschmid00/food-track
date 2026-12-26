import test from 'node:test'
import assert from 'node:assert/strict'
import { recentFoods } from '../src/lib/recent.ts'

const DAY = 86400000
const now = 1766700000000
const entry = (food_name: string, daysAgo: number, quantity_g = 100, kcal = 100) => ({
  food_name, calories_per_100g: kcal, protein_per_100g: 1, carbs_per_100g: 1, fat_per_100g: 1,
  quantity_g, calories: kcal * quantity_g / 100, protein: 1, carbs: 1, fat: 1,
  date: '2026-12-01', logged_at: now - daysAgo * DAY, source: 'search' as const,
})

test('a food logged often beats one logged once', () => {
  const list = recentFoods([entry('Apfel', 1), entry('Skyr', 2), entry('Skyr', 3), entry('Skyr', 4)], 10, now)
  assert.deepEqual(list.map(f => f.name), ['Skyr', 'Apfel'])
  assert.equal(list[0].count, 3)
})

test('recent beats long ago', () => {
  const list = recentFoods([entry('Alt', 200), entry('Alt', 210), entry('Neu', 1)], 10, now)
  assert.equal(list[0].name, 'Neu')
})

test('the last amount and the newest values are offered', () => {
  const list = recentFoods([entry('Skyr', 5, 150, 60), entry('skyr', 1, 250, 64)], 10, now)
  assert.equal(list.length, 1)
  assert.equal(list[0].last_quantity_g, 250)
  assert.equal(list[0].calories_per_100g, 64)
})

test('limit', () => {
  const logs = Array.from({ length: 30 }, (_, i) => entry('Food ' + i, i))
  assert.equal(recentFoods(logs, 12, now).length, 12)
})
