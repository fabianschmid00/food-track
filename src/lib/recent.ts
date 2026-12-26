/** Recent and frequent foods, derived from the log itself. Pure. */
import type { LogEntry } from './db.ts'

export interface RecentFood {
  key: string
  name: string
  brand?: string
  calories_per_100g: number
  protein_per_100g: number
  carbs_per_100g: number
  fat_per_100g: number
  /** How often it was logged */
  count: number
  last_logged_at: number
  /** The amount used last time, offered as the default */
  last_quantity_g: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Ranks foods by how often and how recently they were logged: every log entry
 * counts, with its weight halving roughly every three weeks.
 */
export function recentFoods(logs: LogEntry[], limit = 12, now: number = Date.now()): RecentFood[] {
  const map = new Map<string, RecentFood & { score: number }>()
  for (const l of logs) {
    const key = `${l.food_name.toLowerCase()}|${(l.brand ?? '').toLowerCase()}`
    const ageDays = Math.max(0, (now - l.logged_at) / DAY_MS)
    const weight = Math.exp(-ageDays / 30)
    const cur = map.get(key)
    if (!cur) {
      map.set(key, {
        key,
        name: l.food_name,
        brand: l.brand,
        calories_per_100g: l.calories_per_100g,
        protein_per_100g: l.protein_per_100g,
        carbs_per_100g: l.carbs_per_100g,
        fat_per_100g: l.fat_per_100g,
        count: 1,
        last_logged_at: l.logged_at,
        last_quantity_g: l.quantity_g,
        score: weight,
      })
    } else {
      cur.count++
      cur.score += weight
      if (l.logged_at > cur.last_logged_at) {
        cur.last_logged_at = l.logged_at
        cur.last_quantity_g = l.quantity_g
        cur.calories_per_100g = l.calories_per_100g
        cur.protein_per_100g = l.protein_per_100g
        cur.carbs_per_100g = l.carbs_per_100g
        cur.fat_per_100g = l.fat_per_100g
      }
    }
  }
  return [...map.values()]
    .sort((a, b) => b.score - a.score || b.last_logged_at - a.last_logged_at)
    .slice(0, limit)
    .map(({ score: _score, ...rest }) => rest)
}
