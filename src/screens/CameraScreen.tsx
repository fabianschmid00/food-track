import { useState, useRef } from 'react'
import { estimateMeal, logEstimates, type EditableEstimate } from '../lib/ai'
import { MissingKeyError } from '../lib/gemini'
import { prepareImage } from '../lib/image'
import { todayString } from '../lib/db'
import EstimateList from '../components/EstimateList'
import DateBanner from '../components/DateBanner'
import { useI18n } from '../lib/i18n'

interface Props {
  /** The day the items are logged to */
  date: string
  onDateChange: (date: string) => void
  onDone: () => void
}

export default function CameraScreen({ date, onDateChange, onDone }: Props) {
  const { t, lang } = useI18n()
  const [preview, setPreview] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [hint, setHint] = useState('')
  const [weight, setWeight] = useState('')
  const [estimates, setEstimates] = useState<EditableEstimate[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''   // so picking the same photo again fires a change
    if (!f) return
    if (preview) URL.revokeObjectURL(preview)
    setFile(f)
    setPreview(URL.createObjectURL(f))
    setEstimates([])
    setError('')
  }

  function clearPhoto() {
    if (preview) URL.revokeObjectURL(preview)
    setPreview(null)
    setFile(null)
    setEstimates([])
    setError('')
  }

  async function handleAnalyse() {
    if (!file) return
    setLoading(true)
    setError('')
    try {
      const image = await prepareImage(file)
      const results = await estimateMeal({ image, text: hint.trim() || undefined, totalWeightG: Number(weight) > 0 ? Number(weight) : undefined }, lang)
      if (results.length === 0) setError(t.cam_no_food)
      else setEstimates(results.map(r => ({ ...r, selected: true })))
    } catch (err: unknown) {
      setError(err instanceof MissingKeyError ? t.cam_no_key : err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  async function handleLog() {
    await logEstimates(estimates, date, 'photo')
    onDone()
  }

  const selectedCount = estimates.filter(e => e.selected && e.quantity_g > 0).length

  return (
    <div className="px-4 pt-6 pb-4 space-y-4">
      <div className="flex items-center gap-3">
        <button onClick={onDone} className="text-slate-400 hover:text-white text-2xl">←</button>
        <h1 className="text-xl font-bold">{t.cam_title}</h1>
      </div>

      <DateBanner date={date} onToday={() => onDateChange(todayString())} />

      <p className="text-slate-400 text-sm">{t.cam_subtitle}</p>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileChange}
        className="hidden"
      />

      {!preview ? (
        <button
          onClick={() => fileRef.current?.click()}
          className="w-full bg-slate-800 border-2 border-dashed border-slate-600 hover:border-green-500 rounded-2xl py-12 flex flex-col items-center gap-2 transition"
        >
          <span className="text-4xl">📷</span>
          <span className="font-semibold">{t.cam_pick_button}</span>
          <span className="text-slate-400 text-sm">{t.cam_pick_hint}</span>
        </button>
      ) : (
        <div className="space-y-4">
          <div className="relative">
            <img src={preview} alt="Food preview" className="w-full rounded-2xl object-cover max-h-64" />
            <button
              onClick={clearPhoto}
              className="absolute top-2 right-2 bg-black/60 text-white rounded-full w-8 h-8 flex items-center justify-center"
            >
              ×
            </button>
          </div>

          {estimates.length === 0 && !loading && (
            <>
              <input
                type="text"
                value={hint}
                onChange={e => setHint(e.target.value)}
                placeholder={t.cam_hint_placeholder}
                className="w-full bg-slate-800 rounded-xl px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-green-500"
              />
              <div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    inputMode="numeric"
                    min="1"
                    value={weight}
                    onChange={e => setWeight(e.target.value)}
                    placeholder={t.cam_weight_placeholder}
                    className="flex-1 min-w-0 bg-slate-800 rounded-xl px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-green-500"
                  />
                  <span className="text-slate-400 text-sm">g</span>
                </div>
                <p className="text-xs text-slate-500 mt-1">{t.cam_weight_note}</p>
              </div>
              <button
                onClick={handleAnalyse}
                className="w-full bg-green-600 hover:bg-green-500 py-3 rounded-xl font-semibold transition"
              >
                {t.cam_analyse}
              </button>
            </>
          )}

          {loading && (
            <div className="text-center py-6 space-y-2">
              <p className="text-2xl animate-pulse">🤖</p>
              <p className="text-slate-400">{t.cam_analysing}</p>
            </div>
          )}

          {error && (
            <div className="bg-red-900/30 border border-red-700 rounded-xl px-4 py-3">
              <p className="text-red-300 text-sm break-words">{error}</p>
              <button onClick={() => fileRef.current?.click()} className="text-red-400 underline text-sm mt-1">
                {t.cam_try_again}
              </button>
            </div>
          )}

          {estimates.length > 0 && (
            <div className="space-y-3">
              <p className="font-semibold text-slate-300">{t.cam_review}</p>
              <EstimateList items={estimates} onChange={setEstimates} />

              <button
                onClick={() => fileRef.current?.click()}
                className="w-full bg-slate-700 hover:bg-slate-600 py-3 rounded-xl text-sm transition"
              >
                {t.cam_try_again}
              </button>

              <button
                onClick={handleLog}
                disabled={selectedCount === 0}
                className="w-full bg-green-600 hover:bg-green-500 disabled:opacity-50 py-3 rounded-xl font-semibold transition"
              >
                {t.cam_log_items(selectedCount)}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="bg-slate-800 rounded-xl px-4 py-3">
        <p className="text-xs text-slate-400">{t.cam_disclaimer}</p>
      </div>
    </div>
  )
}
