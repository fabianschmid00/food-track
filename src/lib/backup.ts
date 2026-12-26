/**
 * Export / import of the local database as JSON. Pure, so it can be unit-tested.
 * API keys never go into a backup and are never read from one.
 */
import type { Food, LogEntry, Settings } from './db.ts'
import { isValidDateString, localDateString } from './dates.ts'

export interface BackupData {
  foods: Food[]
  logs: LogEntry[]
  settings: Settings[]
}

export function isSecretSetting(key: string): boolean {
  return /(key|token|secret|password)$/i.test(key)
}

export function buildExport(data: BackupData, now: Date = new Date()): string {
  return JSON.stringify({
    app: 'food-track',
    version: 2,
    exported_at: now.toISOString(),
    foods: data.foods,
    logs: data.logs,
    settings: data.settings.filter(s => !isSecretSetting(s.key)),
  }, null, 2)
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function parseLog(raw: unknown): LogEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const food_name = str(r.food_name)
  const kcal = num(r.calories_per_100g)
  const quantity_g = num(r.quantity_g)
  if (!food_name || kcal === null || quantity_g === null || quantity_g === 0) return null
  const protein = num(r.protein_per_100g) ?? 0
  const carbs = num(r.carbs_per_100g) ?? 0
  const fat = num(r.fat_per_100g) ?? 0
  const logged_at = num(r.logged_at) ?? Date.now()
  const date = isValidDateString(r.date) ? r.date : localDateString(new Date(logged_at))
  const f = quantity_g / 100
  const source = r.source === 'search' || r.source === 'ai' ? r.source : 'manual'
  return {
    food_name,
    brand: str(r.brand),
    calories_per_100g: kcal,
    protein_per_100g: protein,
    carbs_per_100g: carbs,
    fat_per_100g: fat,
    quantity_g,
    calories: Math.round(kcal * f),
    protein: Math.round(protein * f * 10) / 10,
    carbs: Math.round(carbs * f * 10) / 10,
    fat: Math.round(fat * f * 10) / 10,
    date,
    logged_at,
    source,
    ai_note: str(r.ai_note),
  }
}

function parseFood(raw: unknown): Food | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const name = str(r.name)
  const kcal = num(r.calories_per_100g)
  if (!name || kcal === null) return null
  return {
    name,
    brand: str(r.brand),
    calories_per_100g: kcal,
    protein_per_100g: num(r.protein_per_100g) ?? 0,
    carbs_per_100g: num(r.carbs_per_100g) ?? 0,
    fat_per_100g: num(r.fat_per_100g) ?? 0,
    barcode: str(r.barcode),
    source: r.source === 'openfoodfacts' ? 'openfoodfacts' : 'custom',
    created_at: num(r.created_at) ?? Date.now(),
  }
}

function parseSetting(raw: unknown): Settings | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.key !== 'string' || !r.key || isSecretSetting(r.key)) return null
  if (typeof r.value !== 'string' && typeof r.value !== 'number') return null
  return { key: r.key, value: r.value }
}

/** Throws if the text is not a food-track export. Invalid rows are dropped. */
export function parseBackup(text: string): BackupData {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('not-json')
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('not-a-backup')
  const j = json as Record<string, unknown>
  if (!Array.isArray(j.logs) && !Array.isArray(j.foods)) throw new Error('not-a-backup')
  const list = (v: unknown) => (Array.isArray(v) ? v : [])
  return {
    foods: list(j.foods).map(parseFood).filter((f): f is Food => f !== null),
    logs: list(j.logs).map(parseLog).filter((l): l is LogEntry => l !== null),
    settings: list(j.settings).map(parseSetting).filter((s): s is Settings => s !== null),
  }
}

export function logKey(l: Pick<LogEntry, 'logged_at' | 'food_name' | 'quantity_g'>): string {
  return `${l.logged_at}|${l.food_name}|${l.quantity_g}`
}

export function foodKey(f: Pick<Food, 'name' | 'brand' | 'barcode'>): string {
  return `${f.name.toLowerCase()}|${(f.brand ?? '').toLowerCase()}|${f.barcode ?? ''}`
}
