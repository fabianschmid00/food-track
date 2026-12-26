import { useState } from 'react'
import { useI18n } from '../lib/i18n'

export interface QuantityItem {
  name: string
  brand?: string
  calories_per_100g: number
  protein_per_100g: number
  carbs_per_100g: number
  fat_per_100g: number
}

interface Props {
  item: QuantityItem
  initialQty?: number
  confirmLabel?: string
  onConfirm: (qty: number) => void
  onCancel: () => void
}

const PRESETS = [50, 100, 150, 200, 300]

export default function QuantityModal({ item, initialQty = 100, confirmLabel, onConfirm, onCancel }: Props) {
  const { t } = useI18n()
  const [qty, setQty] = useState(initialQty)
  const [editing, setEditing] = useState(false)
  const [raw, setRaw] = useState(String(initialQty))

  const cal = qty > 0 ? Math.round(item.calories_per_100g * qty / 100) : 0

  function step(delta: number) {
    setQty(prev => Math.max(1, prev + delta))
  }

  function commitEdit() {
    const v = parseInt(raw, 10)
    if (!isNaN(v) && v > 0) setQty(v)
    else setRaw(String(qty))
    setEditing(false)
  }

  return (
    <div className="fixed inset-0 bg-black/70 z-[100] flex items-end justify-center" onClick={onCancel}>
      <div
        className="w-full max-w-lg bg-slate-800 rounded-t-2xl p-6 space-y-4"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 1.5rem)' }}
        onClick={e => e.stopPropagation()}
      >
        <div>
          <h3 className="font-bold text-lg truncate">{item.name}</h3>
          {item.brand && <p className="text-sm text-slate-400">{item.brand}</p>}
        </div>

        <div className="flex gap-2 flex-wrap">
          {PRESETS.map(p => (
            <button
              key={p}
              onClick={() => { setQty(p); setEditing(false) }}
              className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition
                ${qty === p ? 'bg-green-600 text-white' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'}`}
            >
              {p}g
            </button>
          ))}
        </div>

        <div>
          <label className="text-sm text-slate-400 block mb-2">{t.log_qty_label}</label>
          <div className="flex items-center gap-3">
            <button onClick={() => step(-10)} className="w-12 h-12 bg-slate-700 hover:bg-slate-600 rounded-xl text-xl font-bold transition">−</button>
            <button onClick={() => step(-1)} className="w-10 h-10 bg-slate-700 hover:bg-slate-600 rounded-xl text-sm font-bold transition">-1</button>

            {editing ? (
              <input
                type="number"
                inputMode="numeric"
                value={raw}
                onChange={e => setRaw(e.target.value)}
                onBlur={commitEdit}
                onKeyDown={e => e.key === 'Enter' && commitEdit()}
                className="flex-1 min-w-0 bg-slate-700 rounded-xl px-3 py-2 text-xl font-bold text-center outline-none focus:ring-2 focus:ring-green-500"
                min="1"
                autoFocus
              />
            ) : (
              <button
                onClick={() => { setRaw(String(qty)); setEditing(true) }}
                className="flex-1 min-w-0 bg-slate-700 rounded-xl px-3 py-2 text-xl font-bold text-center"
              >
                {qty}g
              </button>
            )}

            <button onClick={() => step(1)} className="w-10 h-10 bg-slate-700 hover:bg-slate-600 rounded-xl text-sm font-bold transition">+1</button>
            <button onClick={() => step(10)} className="w-12 h-12 bg-slate-700 hover:bg-slate-600 rounded-xl text-xl font-bold transition">+</button>
          </div>
        </div>

        <p className="text-center text-slate-300">
          <span className="text-2xl font-bold text-green-400">{cal}</span> kcal ·
          P {Math.round(item.protein_per_100g * qty / 100)}g ·
          C {Math.round(item.carbs_per_100g * qty / 100)}g ·
          F {Math.round(item.fat_per_100g * qty / 100)}g
        </p>

        <div className="flex gap-3">
          <button onClick={onCancel} className="flex-1 bg-slate-700 py-3 rounded-xl font-semibold">{t.log_cancel}</button>
          <button
            onClick={() => qty > 0 && onConfirm(qty)}
            disabled={!(qty > 0)}
            className="flex-1 bg-green-600 hover:bg-green-500 disabled:opacity-50 py-3 rounded-xl font-semibold transition"
          >
            {confirmLabel ?? t.log_log_it}
          </button>
        </div>
      </div>
    </div>
  )
}
