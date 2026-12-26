/**
 * Benchmark for the food estimation pipeline (src/lib/estimate.ts).
 *
 *   node bench/run.ts --models gemini-3.8-flash,gemini-3.5-flash-lite
 *   node bench/run.ts --provider ollama --models gemma3:4b
 *   node bench/run.ts --retrieval          (BLS shortlist only, no model, no key)
 *   node bench/run.ts --provider mock      (self-test of this script, not a model result)
 *
 * The Gemini key is read from GEMINI_API_KEY or from .env.local (git-ignored).
 * See bench/README.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { estimateFood, totals, type Estimate, type ModelCall, type Usage } from '../src/lib/estimate.ts'
import { findCandidates, type BlsRow } from '../src/lib/bls-match.ts'
import { DEFAULT_MODEL, geminiCall, type ThinkingLevel } from '../src/lib/gemini.ts'

const root = path.resolve(import.meta.dirname, '..')
const readJson = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'))

// ─── Arguments ────────────────────────────────────────────────────────────────

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf('--' + name)
  if (i < 0) return fallback
  const v = process.argv[i + 1]
  return v && !v.startsWith('--') ? v : 'true'
}

const provider = arg('provider', 'gemini')!
const models = (arg('models', provider === 'gemini' ? DEFAULT_MODEL : provider === 'mock' ? 'mock' : '') ?? '').split(',').filter(Boolean)
const runs = Number(arg('runs', '1'))
const only = arg('only')
const perDay = Number(arg('per-day', '10'))
const concurrency = Number(arg('concurrency', '3'))
const ollamaUrl = arg('ollama-url', 'http://localhost:11434')!

// ─── Data ─────────────────────────────────────────────────────────────────────

const bls: BlsRow[] = readJson('public/bls-data.json').foods
const blsByName = new Map(bls.map(r => [r[0], r]))

interface Truth { kcal: number; protein: number; carbs: number; fat: number }
interface Case {
  id: string
  lang: 'de' | 'en'
  kind: 'stated' | 'portion' | 'label' | 'photo'
  text?: string
  image?: string
  components?: { bls: string; g: number }[]
  truth?: Truth
  /** Measured total weight of the meal, if known (photo cases) */
  mass_g?: number
  /** Run first: a balanced sample that fits a small daily quota */
  core?: boolean
}

function truthOf(c: Case): Truth {
  if (c.truth) return c.truth
  const t = { kcal: 0, protein: 0, carbs: 0, fat: 0 }
  for (const comp of c.components ?? []) {
    const row = blsByName.get(comp.bls)
    if (!row) throw new Error(`Case ${c.id}: unknown BLS entry "${comp.bls}"`)
    const f = comp.g / 100
    t.kcal += row[2] * f
    t.protein += row[3] * f
    t.fat += row[4] * f
    t.carbs += row[5] * f
  }
  return t
}

function loadCases(): Case[] {
  const text: Case[] = readJson('bench/cases.json').cases
  const photoFile = path.join(root, 'bench/photos/cases.json')
  const photos: Case[] = fs.existsSync(photoFile)
    ? JSON.parse(fs.readFileSync(photoFile, 'utf8')).cases.map((c: Case) => ({ ...c, kind: 'photo' }))
    : []
  return [...text, ...photos]
    .filter(c => !only || c.kind === only || c.id === only || (only === 'core' && c.core))
    .sort((a, b) => Number(!!b.core) - Number(!!a.core))
}

// ─── Retrieval-only report ────────────────────────────────────────────────────

function retrievalReport(): void {
  const cases: { query: string; expect: string[] }[] = readJson('bench/retrieval-cases.json')
  let top1 = 0
  let top10 = 0
  for (const c of cases) {
    const got = findCandidates(bls, c.query, 10).map(x => x.row[0])
    const rank = got.findIndex(n => c.expect.includes(n))
    if (rank === 0) top1++
    if (rank >= 0) top10++
    else console.log(`  miss: "${c.query}" -> ${got.slice(0, 3).join(' | ') || '(nothing)'}`)
  }
  console.log(`BLS shortlist, ${cases.length} queries: right entry first ${top1} (${pct(top1 / cases.length)}), in the top 10 ${top10} (${pct(top10 / cases.length)})`)
}

// ─── Providers ────────────────────────────────────────────────────────────────

function readKey(): string {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY
  // A file named api_key in the repo folder holding just the key (git-ignored).
  const keyFile = path.join(root, 'api_key')
  if (fs.existsSync(keyFile)) {
    const key = fs.readFileSync(keyFile, 'utf8').trim().split('=').pop()!.trim().replace(/^["']|["']$/g, '')
    if (key) return key
  }
  const envFile = path.join(root, '.env.local')
  if (fs.existsSync(envFile)) {
    const m = fs.readFileSync(envFile, 'utf8').match(/^\s*GEMINI_API_KEY\s*=\s*["']?([^"'\s]+)/m)
    if (m) return m[1]
  }
  return ''
}

function ollamaCall(model: string): ModelCall {
  return async req => {
    const res = await fetch(`${ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        format: req.schema,
        options: { temperature: 0.2 },
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user, ...(req.image ? { images: [req.image.base64] } : {}) },
        ],
      }),
    })
    if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const data = await res.json() as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number }
    return { text: data.message?.content ?? '', usage: { input: data.prompt_eval_count ?? 0, output: data.eval_count ?? 0 } }
  }
}

/**
 * Stand-in model for testing this script without a key. It answers from the
 * case's own truth with a fixed error, so its scores say nothing about a real model.
 */
function mockCall(c: Case): ModelCall {
  return async req => {
    if (req.system.startsWith('You match foods')) {
      const questions = JSON.parse(req.user) as { item: number; candidates: { id: number; kcal_per_100g: number }[]; estimated_kcal_per_100g: number }[]
      const picks = questions.map(q => {
        let best = -1
        let bestDiff = Infinity
        for (const cand of q.candidates) {
          const d = Math.abs(cand.kcal_per_100g - q.estimated_kcal_per_100g)
          if (d < bestDiff) { bestDiff = d; best = cand.id }
        }
        return { item: q.item, candidate: best }
      })
      return { text: JSON.stringify({ picks }), usage: { input: 900, output: 60 } }
    }
    const comps = c.components ?? []
    const items = comps.length
      ? comps.map(comp => {
          const row = blsByName.get(comp.bls)!
          return {
            name: row[0], quantity_desc: comp.g + ' g', quantity_g: comp.g,
            calories_per_100g: Math.round(row[2] * 1.1), protein_per_100g: row[3], carbs_per_100g: row[5], fat_per_100g: row[4],
            lookup_terms: [row[0]],
          }
        })
      : [{
          name: c.text ?? c.id, quantity_desc: '1 portion', quantity_g: 100,
          calories_per_100g: Math.round(c.truth!.kcal * 1.1), protein_per_100g: c.truth!.protein, carbs_per_100g: c.truth!.carbs, fat_per_100g: Math.min(100, c.truth!.fat),
          lookup_terms: [],
        }]
    return { text: JSON.stringify({ items }), usage: { input: 600, output: 250 } }
  }
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let delay = 2000
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const status = (err as { status?: number }).status
      const daily = (err as { quota?: string }).quota === 'day'
      const retryable = !daily && (status === 429 || status === 500 || status === 503 || (err as Error).name === 'TypeError')
      if (!retryable || attempt >= 4) throw err
      await new Promise(r => setTimeout(r, delay))
      delay *= 2
    }
  }
}

// ─── Scoring ──────────────────────────────────────────────────────────────────

interface Row {
  id: string
  kind: Case['kind']
  ok: boolean
  error?: string
  ms: number
  usage: Usage
  calls: number
  truthKcal: number
  rawKcal: number
  groundedKcal: number
  rawErr: number        // signed relative kcal error of the model's own numbers
  groundedErr: number   // same after BLS grounding
  macroErr: { raw: number; grounded: number }   // mean absolute error over protein, carbs, fat, in grams
  items: number
  groundedItems: number
  /** Signed relative error of the estimated total weight, when the case states the true weight */
  massErr?: number
  detail: Estimate[]
}

function macroError(items: Estimate[], truth: Truth): number {
  const t = totals(items)
  return (Math.abs(t.protein - truth.protein) + Math.abs(t.carbs - truth.carbs) + Math.abs(t.fat - truth.fat)) / 3
}

/** Set when the model's daily quota is used up; the remaining cases are skipped. */
let quotaGone = ''

interface Variant { weighed?: boolean }

async function runCase(c: Case, call: ModelCall, variant: Variant = {}): Promise<Row> {
  const truth = truthOf(c)
  const base = { id: c.id, kind: c.kind, truthKcal: truth.kcal }
  const started = performance.now()
  try {
    let image: { base64: string; mimeType: string } | undefined
    if (c.image) {
      const file = path.join(root, 'bench/photos', c.image)
      const ext = path.extname(file).toLowerCase()
      image = { base64: fs.readFileSync(file).toString('base64'), mimeType: ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg' }
    }
    const result = await estimateFood({ call: req => withRetry(() => call(req)), lang: c.lang, text: c.text, image, bls: c.image ? null : bls, totalWeightG: variant.weighed ? c.mass_g : undefined })
    const rawKcal = totals(result.raw).calories
    const groundedKcal = totals(result.items).calories
    return {
      ...base, ok: true, ms: performance.now() - started, usage: result.usage, calls: result.calls,
      rawKcal, groundedKcal,
      rawErr: (rawKcal - truth.kcal) / truth.kcal,
      groundedErr: (groundedKcal - truth.kcal) / truth.kcal,
      macroErr: { raw: macroError(result.raw, truth), grounded: macroError(result.items, truth) },
      items: result.items.length,
      groundedItems: result.items.filter(i => i.bls_name).length,
      massErr: c.mass_g ? (result.items.reduce((a, i) => a + i.quantity_g, 0) - c.mass_g) / c.mass_g : undefined,
      detail: result.items,
    }
  } catch (err) {
    if ((err as { quota?: string }).quota === 'day') quotaGone = (err as Error).message
    return {
      ...base, ok: false, error: (err as Error).message.slice(0, 200), ms: performance.now() - started,
      usage: { input: 0, output: 0 }, calls: 0, rawKcal: 0, groundedKcal: 0, rawErr: NaN, groundedErr: NaN,
      macroErr: { raw: NaN, grounded: NaN }, items: 0, groundedItems: 0, detail: [],
    }
  }
}

async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }))
  return out
}

const pct = (x: number) => (Number.isFinite(x) ? (x * 100).toFixed(0) + '%' : 'n/a')
const median = (xs: number[]) => {
  if (xs.length === 0) return NaN
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN)

function summarise(rows: Row[], pick: (r: Row) => number) {
  const errs = rows.filter(r => r.ok).map(r => Math.abs(pick(r)))
  const signed = rows.filter(r => r.ok).map(pick)
  return {
    median: median(errs),
    mean: mean(errs),
    within10: errs.filter(e => e <= 0.1).length / (errs.length || 1),
    within20: errs.filter(e => e <= 0.2).length / (errs.length || 1),
    bias: mean(signed),
  }
}

function report(model: string, rows: Row[], prices: Record<string, { input: number; output: number; from_2027_01_01?: { input: number; output: number } }>) {
  const ok = rows.filter(r => r.ok)
  console.log(`\n=== ${model} === ${ok.length}/${rows.length} cases answered`)
  if (ok.length === 0) return
  for (const r of rows.filter(r => !r.ok)) console.log(`  failed ${r.id}: ${r.error}`)

  console.log('  kcal error by kind              own numbers            with BLS grounding')
  console.log('                             median  ≤10%  ≤20%  bias   median  ≤10%  ≤20%  bias')
  const kinds = [...new Set(rows.map(r => r.kind))]
  for (const kind of [...kinds, 'all']) {
    const sub = kind === 'all' ? rows : rows.filter(r => r.kind === kind)
    if (!sub.some(r => r.ok)) continue
    const raw = summarise(sub, r => r.rawErr)
    const g = summarise(sub, r => r.groundedErr)
    const cell = (s: ReturnType<typeof summarise>) =>
      `${pct(s.median).padStart(6)} ${pct(s.within10).padStart(5)} ${pct(s.within20).padStart(5)} ${((s.bias >= 0 ? '+' : '') + pct(s.bias)).padStart(5)}`
    console.log(`  ${(kind + ' (' + sub.filter(r => r.ok).length + ')').padEnd(24)} ${cell(raw)}   ${cell(g)}`)
  }
  const items = ok.reduce((a, r) => a + r.items, 0)
  const grounded = ok.reduce((a, r) => a + r.groundedItems, 0)
  console.log(`  macro error (mean g over protein, carbs, fat): own ${mean(ok.map(r => r.macroErr.raw)).toFixed(1)} g, grounded ${mean(ok.map(r => r.macroErr.grounded)).toFixed(1)} g`)
  console.log(`  items matched to a BLS entry: ${grounded}/${items} (${pct(grounded / (items || 1))})`)
  const mass = ok.map(r => r.massErr).filter((m): m is number => m !== undefined)
  if (mass.length) console.log(`  estimated weight of the meal (${mass.length} photos): median error ${pct(median(mass.map(Math.abs)))}, bias ${(mean(mass) >= 0 ? '+' : '') + pct(mean(mass))}`)

  const worst = [...ok].sort((a, b) => Math.abs(b.groundedErr) - Math.abs(a.groundedErr)).slice(0, 5)
  console.log('  largest errors after grounding:')
  for (const r of worst) console.log(`    ${r.id.padEnd(24)} truth ${Math.round(r.truthKcal)} kcal, own ${Math.round(r.rawKcal)}, grounded ${Math.round(r.groundedKcal)} (${(r.groundedErr >= 0 ? '+' : '') + pct(r.groundedErr)})`)

  const inTok = mean(ok.map(r => r.usage.input))
  const outTok = mean(ok.map(r => r.usage.output))
  console.log(`  speed: median ${(median(ok.map(r => r.ms)) / 1000).toFixed(1)} s per meal (${mean(ok.map(r => r.calls)).toFixed(1)} requests)`)
  console.log(`  tokens per meal: ${Math.round(inTok)} in, ${Math.round(outTok)} out`)
  const price = prices[model.split(/[@+]/)[0]]
  if (price) {
    const cost = (p: { input: number; output: number }) => (inTok * p.input + outTok * p.output) / 1e6
    const line = (label: string, p: { input: number; output: number }) =>
      `  cost ${label}: $${cost(p).toFixed(4)} per meal, $${(cost(p) * perDay * 30).toFixed(2)} per month at ${perDay} meals a day`
    console.log(line('(paid tier)', price))
    if (price.from_2027_01_01) console.log(line('from 2027-01-01', price.from_2027_01_01))
  } else if (provider === 'ollama') {
    console.log('  cost: none (runs on your own machine)')
  } else if (provider !== 'mock') {
    console.log(`  cost: no price for "${model}" in bench/prices.json`)
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  if (arg('retrieval')) {
    retrievalReport()
    return
  }
  const cases = loadCases()
  for (const c of cases) truthOf(c)   // fail early on a bad case file
  if (cases.length === 0) throw new Error('No cases selected')
  if (models.length === 0) throw new Error('Pass --models a,b')

  let key = ''
  if (provider === 'gemini') {
    key = readKey()
    if (!key) {
      console.error('No Gemini key. Put GEMINI_API_KEY=... into .env.local (it is git-ignored) or export it, then run again.')
      process.exit(2)
    }
  }
  if (provider === 'mock') console.log('MOCK PROVIDER: this checks the benchmark script only. The numbers below are not a model result.')

  const prices = readJson('bench/prices.json').models
  const all: Record<string, Row[]> = {}
  for (const model of models) {
    const jobs = Array.from({ length: runs }, () => cases).flat()
    process.stderr.write(`${model}: ${jobs.length} cases `)
    quotaGone = ''
    let failuresInARow = 0
    const done = await pool(jobs, provider === 'ollama' ? 1 : concurrency, async c => {
      if (quotaGone) return null
      // "model@high" uses another thinking level than the app; "model+w" also passes the
      // weighed total of the meal (photo cases that state mass_g).
      const [spec, ...flags] = model.split('+')
      const [modelId, level] = spec.split('@')
      const variant: Variant = { weighed: flags.includes('w') }
      const call = provider === 'mock' ? mockCall(c) : provider === 'ollama' ? ollamaCall(model)
        : level ? geminiCall(key, modelId, fetch, level as ThinkingLevel) : geminiCall(key, modelId)
      const row = await runCase(c, call, variant)
      process.stderr.write(row.ok ? '.' : 'x')
      failuresInARow = row.ok ? 0 : failuresInARow + 1
      if (failuresInARow >= 5 && !quotaGone) quotaGone = `Stopped after 5 failures in a row: ${row.error}`
      return row
    })
    process.stderr.write('\n')
    const rows = done.filter((r): r is Row => r !== null && !(r.error && r.error === quotaGone.slice(0, 200)))
    if (quotaGone) console.log(`\n${model}: stopped after ${rows.length} of ${jobs.length} cases. ${quotaGone}`)
    all[model] = rows
    report(model, rows, prices)
  }

  if (provider !== 'mock') {
    const dir = path.join(root, 'bench/results')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '-' + models.join('+').replace(/[^\w.+-]/g, '_').slice(0, 80) + '.json')
    fs.writeFileSync(file, JSON.stringify({ provider, runs, results: all }, null, 1))
    console.log(`\nDetails per case: ${path.relative(root, file)}`)
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
