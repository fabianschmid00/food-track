import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../lib/i18n'

interface Props {
  onCode: (code: string) => void
  onCancel: () => void
}

/**
 * Live barcode scanner. The decoder (ZXing, plain JavaScript, works in Safari
 * on iPhone) is loaded only when the scanner opens. If the camera is not
 * available the number can be typed instead.
 */
export default function BarcodeScanner({ onCode, onCancel }: Props) {
  const { t } = useI18n()
  const videoRef = useRef<HTMLVideoElement>(null)
  const onCodeRef = useRef(onCode)
  onCodeRef.current = onCode
  const [cameraError, setCameraError] = useState(false)
  const [starting, setStarting] = useState(true)
  const [manual, setManual] = useState('')

  useEffect(() => {
    let stopped = false
    let stop: (() => void) | undefined

    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('no-camera')
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import('@zxing/browser'),
          import('@zxing/library'),
        ])
        if (stopped || !videoRef.current) return
        const hints = new Map<unknown, unknown>([
          [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E]],
        ])
        const reader = new BrowserMultiFormatReader(hints as never, { delayBetweenScanAttempts: 150 })
        const controls = await reader.decodeFromConstraints(
          { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
          videoRef.current,
          (result, _error, scanControls) => {
            if (!result || stopped) return
            const text = result.getText().trim()
            if (!/^\d{8,14}$/.test(text)) return
            stopped = true
            // Use the controls passed to the callback: a code can be read
            // before decodeFromConstraints has returned its own handle.
            scanControls.stop()
            navigator.vibrate?.(60)
            onCodeRef.current(text)
          }
        )
        stop = () => controls.stop()
        if (stopped) controls.stop()
        else setStarting(false)
      } catch {
        if (!stopped) { setCameraError(true); setStarting(false) }
      }
    }

    start()
    return () => {
      stopped = true
      stop?.()
    }
  }, [])

  function submitManual() {
    const code = manual.replace(/\D/g, '')
    if (code.length >= 8) onCode(code)
  }

  return (
    <div className="fixed inset-0 bg-black/80 z-[100] flex items-end justify-center" onClick={onCancel}>
      <div
        className="w-full max-w-lg bg-slate-800 rounded-t-2xl p-6 space-y-4"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 1.5rem)' }}
        onClick={e => e.stopPropagation()}
      >
        <h3 className="font-bold text-lg">{t.scan_title}</h3>

        {cameraError ? (
          <p className="text-sm text-yellow-400">{t.scan_no_camera}</p>
        ) : (
          <div className="relative rounded-xl overflow-hidden bg-black aspect-[4/3]">
            <video ref={videoRef} className="w-full h-full object-cover" muted playsInline autoPlay />
            <div className="absolute inset-x-8 top-1/2 h-0.5 bg-red-500/80" />
            <p className="absolute bottom-2 inset-x-0 text-center text-xs text-white/80">
              {starting ? t.scan_starting : t.scan_hint}
            </p>
          </div>
        )}

        <div className="flex gap-2">
          <input
            type="text"
            inputMode="numeric"
            placeholder={t.scan_manual}
            value={manual}
            onChange={e => setManual(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && submitManual()}
            className="flex-1 min-w-0 bg-slate-700 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-green-500"
          />
          <button
            onClick={submitManual}
            disabled={manual.replace(/\D/g, '').length < 8}
            className="bg-green-600 hover:bg-green-500 disabled:opacity-50 px-4 rounded-xl font-semibold transition"
          >
            {t.scan_lookup}
          </button>
        </div>

        <button onClick={onCancel} className="w-full bg-slate-700 py-3 rounded-xl font-semibold">{t.log_cancel}</button>
      </div>
    </div>
  )
}
