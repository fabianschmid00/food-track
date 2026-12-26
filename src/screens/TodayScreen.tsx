import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, getGoals, getLogsForDate, todayString, updateLogQuantity, DEFAULT_GOALS, type LogEntry } from '../lib/db'
import { shiftDate } from '../lib/dates'
import MacroRing from '../components/MacroRing'
import LogEntryRow from '../components/LogEntryRow'
import QuantityModal from '../components/QuantityModal'
import { formatDay } from '../components/DateBanner'
import { useI18n } from '../lib/i18n'
import type { Screen } from '../App'

interface Props {
  /** The day shown, "YYYY-MM-DD" */
  date: string
  navigate: (s: Screen, date?: string) => void
}

export default function TodayScreen({ date, navigate }: Props) {
  const { t, lang } = useI18n()
  const today = todayString()
  const isToday = date === today
  const entries = useLiveQuery(() => getLogsForDate(date), [date]) ?? []
  const goals = useLiveQuery(() => getGoals(), []) ?? DEFAULT_GOALS
  const [editing, setEditing] = useState<LogEntry | null>(null)

  const totals = entries.reduce(
    (acc, e) => ({ calories: acc.calories + e.calories, protein: acc.protein + e.protein, carbs: acc.carbs + e.carbs, fat: acc.fat + e.fat }),
    { calories: 0, protein: 0, carbs: 0, fat: 0 }
  )

  async function handleSaveEdit(qty: number) {
    if (editing?.id != null) await updateLogQuantity(editing.id, qty)
    setEditing(null)
  }

  const remaining = goals.calories - totals.calories

  return (
    <div className="px-4 pt-6 pb-4 space-y-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 min-w-0">
          <button
            onClick={() => navigate('today', shiftDate(date, -1))}
            className="text-slate-400 hover:text-white text-2xl px-2 py-1"
            aria-label={t.day_prev}
          >‹</button>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold truncate">{isToday ? t.today_title : t.day_title}</h1>
            <p className="text-slate-400 text-sm capitalize truncate">{formatDay(date, lang)}</p>
          </div>
          <button
            onClick={() => navigate('today', shiftDate(date, 1))}
            disabled={date >= today}
            className="text-slate-400 hover:text-white disabled:opacity-20 text-2xl px-2 py-1"
            aria-label={t.day_next}
          >›</button>
        </div>
        <div className="text-right shrink-0">
          <p className={`text-2xl font-bold ${remaining < 0 ? 'text-red-400' : 'text-green-400'}`}>
            {remaining < 0 ? '+' : ''}{Math.abs(remaining)}
          </p>
          <p className="text-xs text-slate-400">{remaining < 0 ? t.today_over_goal : t.today_kcal_remaining}</p>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex justify-between text-sm">
          <span className="text-slate-400">{t.today_calories}</span>
          <span className="font-medium">{totals.calories} / {goals.calories} kcal</span>
        </div>
        <div className="h-3 bg-slate-700 rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-500 ${totals.calories > goals.calories ? 'bg-red-500' : 'bg-green-500'}`}
            style={{ width: `${Math.min(totals.calories / goals.calories * 100, 100)}%` }}
          />
        </div>
      </div>

      <div className="flex justify-around bg-slate-800 rounded-2xl p-4">
        <MacroRing label={t.macro_protein} value={Math.round(totals.protein)} goal={goals.protein} color="#3b82f6" />
        <MacroRing label={t.macro_carbs}   value={Math.round(totals.carbs)}   goal={goals.carbs}   color="#f59e0b" />
        <MacroRing label={t.macro_fat}     value={Math.round(totals.fat)}     goal={goals.fat}     color="#ec4899" />
      </div>

      <div className="flex gap-3">
        <button
          onClick={() => navigate('log', date)}
          className="flex-1 bg-green-600 hover:bg-green-500 text-white font-semibold py-3 rounded-xl transition"
        >
          {t.today_add_food}
        </button>
        <button
          onClick={() => navigate('camera', date)}
          className="flex-1 bg-slate-700 hover:bg-slate-600 text-white font-semibold py-3 rounded-xl transition"
        >
          {t.today_ai_scan}
        </button>
      </div>

      <div className="space-y-2">
        <h2 className="font-semibold text-slate-300">{t.today_food_log}</h2>
        {entries.length === 0 ? (
          <p className="text-slate-500 text-sm text-center py-8">{isToday ? t.today_empty : t.day_empty}</p>
        ) : (
          entries.map(e => (
            <LogEntryRow key={e.id} entry={e} onEdit={setEditing} onDelete={id => db.logs.delete(id)} />
          ))
        )}
      </div>

      {editing && (
        <QuantityModal
          item={{ ...editing, name: editing.food_name }}
          initialQty={editing.quantity_g}
          confirmLabel={t.entry_save}
          onConfirm={handleSaveEdit}
          onCancel={() => setEditing(null)}
        />
      )}
    </div>
  )
}
