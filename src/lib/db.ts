import Dexie, { type EntityTable } from 'dexie'
import { buildExport, parseBackup, logKey, foodKey } from './backup'
import { localDateString } from './dates'

export interface Food {
  id?: number
  name: string
  brand?: string
  calories_per_100g: number
  protein_per_100g: number
  carbs_per_100g: number
  fat_per_100g: number
  barcode?: string
  source: 'custom' | 'openfoodfacts'
  created_at: number
}

export interface LogEntry {
  id?: number
  food_id?: number
  // Snapshot fields so log is self-contained even if food is deleted
  food_name: string
  brand?: string
  calories_per_100g: number
  protein_per_100g: number
  carbs_per_100g: number
  fat_per_100g: number
  quantity_g: number
  // Derived (stored for fast querying)
  calories: number
  protein: number
  carbs: number
  fat: number
  date: string  // ISO "YYYY-MM-DD"
  logged_at: number  // timestamp
  source: 'manual' | 'search' | 'ai'
  ai_note?: string
}

export interface Settings {
  key: string
  value: string | number
}

export const DEFAULT_GOALS = {
  calories: 2000,
  protein: 150,
  carbs: 200,
  fat: 65,
}

class FoodTrackDB extends Dexie {
  foods!: EntityTable<Food, 'id'>
  logs!: EntityTable<LogEntry, 'id'>
  settings!: EntityTable<Settings, 'key'>

  constructor() {
    super('FoodTrackDB')
    this.version(1).stores({
      foods: '++id, name, barcode, source',
      logs: '++id, date, logged_at',
      settings: 'key',
    })
    // v1 stored the UTC date, which put entries logged shortly after midnight
    // on the previous day. Until now every entry was logged "now", so the
    // local date of logged_at is the right one.
    this.version(2).stores({
      foods: '++id, name, barcode, source',
      logs: '++id, date, logged_at',
      settings: 'key',
    }).upgrade(tx =>
      tx.table('logs').toCollection().modify((log: LogEntry) => {
        if (typeof log.logged_at === 'number') log.date = localDateString(new Date(log.logged_at))
      })
    )
  }
}

export const db = new FoodTrackDB()

// Settings helpers
export async function getSetting(key: string): Promise<string | number | undefined> {
  const row = await db.settings.get(key)
  return row?.value
}

export async function setSetting(key: string, value: string | number): Promise<void> {
  await db.settings.put({ key, value })
}

export async function getGoals() {
  const [calories, protein, carbs, fat] = await Promise.all([
    getSetting('goal_calories'),
    getSetting('goal_protein'),
    getSetting('goal_carbs'),
    getSetting('goal_fat'),
  ])
  return {
    calories: Number(calories ?? DEFAULT_GOALS.calories),
    protein: Number(protein ?? DEFAULT_GOALS.protein),
    carbs: Number(carbs ?? DEFAULT_GOALS.carbs),
    fat: Number(fat ?? DEFAULT_GOALS.fat),
  }
}

export async function getGeminiKey(): Promise<string> {
  return String((await getSetting('gemini_api_key')) ?? '')
}

// Log helpers
export function calcMacros(entry: Pick<LogEntry, 'calories_per_100g' | 'protein_per_100g' | 'carbs_per_100g' | 'fat_per_100g' | 'quantity_g'>) {
  const f = entry.quantity_g / 100
  return {
    calories: Math.round(entry.calories_per_100g * f),
    protein: Math.round(entry.protein_per_100g * f * 10) / 10,
    carbs: Math.round(entry.carbs_per_100g * f * 10) / 10,
    fat: Math.round(entry.fat_per_100g * f * 10) / 10,
  }
}

/** Today's date in the user's own time zone. */
export function todayString() {
  return localDateString()
}

export async function addLogEntry(
  food: Omit<LogEntry, 'id' | 'calories' | 'protein' | 'carbs' | 'fat' | 'date' | 'logged_at'>,
  date: string = todayString()
): Promise<number> {
  const macros = calcMacros(food)
  return db.logs.add({
    ...food,
    ...macros,
    date,
    logged_at: Date.now(),
  }) as Promise<number>
}

/** Changes the amount of an existing entry and recomputes its totals. */
export async function updateLogQuantity(id: number, quantity_g: number): Promise<void> {
  const entry = await db.logs.get(id)
  if (!entry || !(quantity_g > 0)) return
  await db.logs.update(id, { quantity_g, ...calcMacros({ ...entry, quantity_g }) })
}

/** The newest entries, for the "recent and frequent" list. */
export async function getRecentLogs(limit = 400): Promise<LogEntry[]> {
  return db.logs.orderBy('logged_at').reverse().limit(limit).toArray()
}

export async function getLogsForDate(date: string): Promise<LogEntry[]> {
  return db.logs.where('date').equals(date).sortBy('logged_at')
}

export async function exportAllData(): Promise<string> {
  const [foods, logs, settings] = await Promise.all([
    db.foods.toArray(),
    db.logs.toArray(),
    db.settings.toArray(),
  ])
  // buildExport leaves the API keys out.
  return buildExport({ foods, logs, settings })
}

/** Settings that a backup may restore. API keys are never imported. */
const IMPORTABLE_SETTINGS = new Set(['goal_calories', 'goal_protein', 'goal_carbs', 'goal_fat', 'language', 'gemini_model', 'ai_grounding'])

/**
 * Merges a backup into the database. Entries and foods that already exist are
 * skipped, so importing the same file twice changes nothing.
 * Throws if the text is not a backup.
 */
export async function importBackup(text: string): Promise<{ logs: number; foods: number }> {
  const backup = parseBackup(text)
  let logsAdded = 0
  let foodsAdded = 0
  await db.transaction('rw', db.foods, db.logs, db.settings, async () => {
    const haveLogs = new Set((await db.logs.toArray()).map(logKey))
    const newLogs = backup.logs.filter(l => {
      const k = logKey(l)
      if (haveLogs.has(k)) return false
      haveLogs.add(k)
      return true
    })
    const haveFoods = new Set((await db.foods.toArray()).map(foodKey))
    const newFoods = backup.foods.filter(f => {
      const k = foodKey(f)
      if (haveFoods.has(k)) return false
      haveFoods.add(k)
      return true
    })
    if (newLogs.length) await db.logs.bulkAdd(newLogs)
    if (newFoods.length) await db.foods.bulkAdd(newFoods)
    const settings = backup.settings.filter(s => IMPORTABLE_SETTINGS.has(s.key))
    if (settings.length) await db.settings.bulkPut(settings)
    logsAdded = newLogs.length
    foodsAdded = newFoods.length
  })
  return { logs: logsAdded, foods: foodsAdded }
}

export async function resetDatabase(): Promise<void> {
  await Promise.all([
    db.foods.clear(),
    db.logs.clear(),
  ])
}
