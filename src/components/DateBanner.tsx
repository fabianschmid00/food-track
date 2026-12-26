import { todayString } from '../lib/db'
import { parseLocalDate } from '../lib/dates'
import { useI18n, type Lang } from '../lib/i18n'

const DATE_LOCALE: Record<Lang, string> = { en: 'en-GB', de: 'de-DE' }

export function formatDay(date: string, lang: Lang): string {
  return parseLocalDate(date).toLocaleDateString(DATE_LOCALE[lang], { weekday: 'long', day: 'numeric', month: 'long' })
}

/** Shown on the logging screens when the entry will not go to today. */
export default function DateBanner({ date, onToday }: { date: string; onToday: () => void }) {
  const { t, lang } = useI18n()
  if (date === todayString()) return null
  return (
    <div className="flex items-center justify-between gap-3 bg-amber-900/30 border border-amber-700 rounded-xl px-4 py-2">
      <p className="text-sm text-amber-200">{t.log_date_banner(formatDay(date, lang))}</p>
      <button onClick={onToday} className="text-sm text-amber-300 underline shrink-0">{t.log_date_today}</button>
    </div>
  )
}
