import type { EditableEstimate } from '../lib/ai'
import { useI18n } from '../lib/i18n'

interface Props {
  items: EditableEstimate[]
  onChange: (items: EditableEstimate[]) => void
}

/** Review list for AI results: tap to include or leave out, adjust the grams. */
export default function EstimateList({ items, onChange }: Props) {
  const { t } = useI18n()

  function update(i: number, patch: Partial<EditableEstimate>) {
    onChange(items.map((e, idx) => (idx === i ? { ...e, ...patch } : e)))
  }

  return (
    <div className="space-y-3">
      {items.map((item, i) => {
        const cal = Math.round(item.calories_per_100g * item.quantity_g / 100)
        return (
          <div
            key={i}
            onClick={() => update(i, { selected: !item.selected })}
            className={`bg-slate-800 rounded-xl px-4 py-3 border-2 cursor-pointer transition
              ${item.selected ? 'border-green-500' : 'border-transparent opacity-50'}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <p className="font-medium">{item.name}</p>
                <p className="text-xs text-slate-400 mb-1">{item.quantity_desc}</p>
                <p className="text-xs text-slate-400">
                  {item.calories_per_100g} kcal/100g · P {item.protein_per_100g}g · C {item.carbs_per_100g}g · F {item.fat_per_100g}g
                </p>
                {item.bls_name ? (
                  <p className="text-xs text-green-400 mt-1 truncate">
                    <span className="font-semibold bg-green-900/60 px-1.5 py-0.5 rounded mr-1">BLS</span>
                    {item.bls_name}
                  </p>
                ) : (
                  <p className="text-xs text-yellow-500/80 mt-1">{t.ai_estimated}</p>
                )}
              </div>
              <p className="text-green-400 font-bold shrink-0">{cal} kcal</p>
            </div>
            <div className="mt-2 flex items-center gap-2" onClick={e => e.stopPropagation()}>
              <label className="text-xs text-slate-400">{t.cam_qty_label}</label>
              <input
                type="number"
                inputMode="numeric"
                value={item.quantity_g || ''}
                onChange={e => {
                  const v = Number(e.target.value)
                  update(i, { quantity_g: Number.isFinite(v) && v >= 0 ? v : item.quantity_g })
                }}
                className="w-24 bg-slate-700 rounded-lg px-2 py-1 text-sm text-center"
                min="1"
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}
