/** Calendar-date helpers. Dates are stored as local "YYYY-MM-DD" strings. */

export function localDateString(d: Date = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Noon avoids any daylight-saving edge when converting a date string back to a Date. */
export function parseLocalDate(date: string): Date {
  return new Date(date + 'T12:00:00')
}

export function shiftDate(date: string, days: number): string {
  const d = parseLocalDate(date)
  d.setDate(d.getDate() + days)
  return localDateString(d)
}

export function isValidDateString(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parseLocalDate(s).getTime())
}
