/**
 * Food estimation pipeline, independent of the model provider and of the DOM.
 * The app (gemini.ts), the unit tests and the benchmark all run this code.
 *
 *   1. The model lists the foods with amounts, its own per-100 g estimate and
 *      a few German lookup terms.
 *   2. For each food we shortlist entries from the BLS table (bls-match.ts).
 *   3. The model picks the matching entry, or none. Picked entries replace the
 *      model's remembered nutrition values with the database values.
 *
 * Steps 2 and 3 are skipped when no BLS data is passed. Any failure in them
 * falls back to the model's own numbers.
 */
import { findCandidates, type BlsRow } from './bls-match.ts'

export type Lang = 'en' | 'de'

export interface Estimate {
  name: string
  quantity_desc: string
  quantity_g: number
  calories_per_100g: number
  protein_per_100g: number
  carbs_per_100g: number
  fat_per_100g: number
  /** BLS entry the nutrition values were taken from, if any */
  bls_name?: string
}

/** Standard JSON Schema; providers translate it to their own dialect. */
export type JsonSchema = Record<string, unknown>

export interface ModelRequest {
  system: string
  user: string
  image?: { base64: string; mimeType: string }
  schema: JsonSchema
}

export interface Usage {
  input: number
  /** Output tokens including any thinking tokens (they are billed alike) */
  output: number
}

export interface ModelResponse {
  text: string
  usage?: Usage
}

export type ModelCall = (req: ModelRequest) => Promise<ModelResponse>

export interface EstimateResult {
  /** Final items (grounded where a BLS entry was picked) */
  items: Estimate[]
  /** The model's own numbers before grounding, same order as items */
  raw: Estimate[]
  usage: Usage
  calls: number
}

// ─── Step 1: extraction ───────────────────────────────────────────────────────

const LANG_NAME: Record<Lang, string> = { en: 'English', de: 'German' }

export function extractionPrompt(lang: Lang, mode: 'text' | 'image'): string {
  const source = mode === 'image'
    ? 'Look at the photo and list every food and drink that is visible.'
    : 'The user describes what they ate or drank. List every food and drink they mention.'
  const amount = mode === 'image'
    ? 'Estimate the weight in grams from what you see: use the plate, cutlery, packaging and typical serving sizes as scale.'
    : 'Use the amount the user states. Convert units to grams (1 tbsp = 15 g, 1 tsp = 5 g, 1 ml of a drink = 1 g, pieces and slices by their typical weight). If no amount is given, assume one typical serving.'
  return `You are a nutritionist who logs meals for a calorie tracker.
${source}

Rules:
- One item per distinct food. Split a meal into its main components when they are separately identifiable (for example rice, chicken and sauce). Keep a mixed dish that cannot be separated (lasagne, stew, pizza) as one item.
- Include cooking fat, sauces, dressings, spreads and sugary or alcoholic drinks; they often carry most of the calories. Leave out water, plain tea and plain black coffee.
- quantity_g: the weight as eaten. ${amount}
- The per-100 g values describe the food in the state it was eaten: cooked rice is about 130 kcal per 100 g, dry rice about 350. Give realistic values from standard food composition tables, not rounded guesses.
- name and quantity_desc: write them in ${LANG_NAME[lang]}. quantity_desc is a short portion description such as "1 medium apple" or "200 g cooked rice".
- lookup_terms: one to three German search phrases for a German food composition table (Bundeslebensmittelschlüssel). Start each phrase with the generic food noun, then the preparation state (roh, gekocht, gebraten, gegrillt, gebacken, frittiert). Give a more generic alternative as well, for example ["Spaghetti gekocht", "Teigwaren gekocht"], ["Hähnchenbrustfilet gebraten"], ["Haferflocken"], ["Vollmilch 3,5 % Fett"]. Never put brand names in them.
- If there is no food, return an empty list.`
}

export const EXTRACTION_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          quantity_desc: { type: 'string' },
          quantity_g: { type: 'number' },
          calories_per_100g: { type: 'number' },
          protein_per_100g: { type: 'number' },
          carbs_per_100g: { type: 'number' },
          fat_per_100g: { type: 'number' },
          lookup_terms: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'quantity_desc', 'quantity_g', 'calories_per_100g', 'protein_per_100g', 'carbs_per_100g', 'fat_per_100g', 'lookup_terms'],
      },
    },
  },
  required: ['items'],
}

interface ExtractedItem extends Estimate {
  lookup_terms: string[]
}

/** Models sometimes wrap JSON in a code fence or add a sentence around it. */
export function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    // continue
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenced) {
    try {
      return JSON.parse(fenced[1])
    } catch {
      // continue
    }
  }
  const start = trimmed.search(/[[{]/)
  const end = Math.max(trimmed.lastIndexOf(']'), trimmed.lastIndexOf('}'))
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      // continue
    }
  }
  throw new Error('Could not parse the model response as JSON')
}

function toNumber(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN
  return Number.isFinite(n) ? n : NaN
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

const round1 = (n: number) => Math.round(n * 10) / 10

/**
 * Turns whatever the model returned into clean items. Items without a name, a
 * positive weight or a calorie value are dropped; numbers are clamped to what
 * is physically possible (pure fat is 900 kcal per 100 g).
 */
export function parseExtraction(text: string): ExtractedItem[] {
  const json = parseJsonLoose(text)
  const list = Array.isArray(json)
    ? json
    : json && typeof json === 'object' && Array.isArray((json as { items?: unknown }).items)
      ? (json as { items: unknown[] }).items
      : []
  const out: ExtractedItem[] = []
  for (const raw of list.slice(0, 30)) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const name = typeof r.name === 'string' ? r.name.trim() : ''
    const qty = toNumber(r.quantity_g)
    const kcal = toNumber(r.calories_per_100g)
    if (!name || !(qty > 0) || !(kcal >= 0)) continue
    const macro = (v: unknown) => {
      const n = toNumber(v)
      return Number.isNaN(n) ? 0 : round1(clamp(n, 0, 100))
    }
    const terms = Array.isArray(r.lookup_terms)
      ? r.lookup_terms.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map(t => t.trim()).slice(0, 3)
      : []
    out.push({
      name,
      quantity_desc: typeof r.quantity_desc === 'string' ? r.quantity_desc.trim() : '',
      quantity_g: Math.round(clamp(qty, 1, 5000)),
      calories_per_100g: Math.round(clamp(kcal, 0, 900)),
      protein_per_100g: macro(r.protein_per_100g),
      carbs_per_100g: macro(r.carbs_per_100g),
      fat_per_100g: macro(r.fat_per_100g),
      lookup_terms: terms,
    })
  }
  return out
}

// ─── Steps 2 and 3: grounding in BLS ──────────────────────────────────────────

const MAX_CANDIDATES = 10

/** Merged shortlist for all lookup terms of one item, best first, no duplicates. */
export function shortlist(rows: BlsRow[], terms: string[], limit = MAX_CANDIDATES): BlsRow[] {
  const best = new Map<BlsRow, number>()
  for (const term of terms) {
    for (const c of findCandidates(rows, term, limit)) {
      best.set(c.row, Math.max(best.get(c.row) ?? 0, c.score))
    }
  }
  return [...best.entries()]
    .sort((a, b) => b[1] - a[1] || a[0][0].length - b[0][0].length)
    .slice(0, limit)
    .map(([row]) => row)
}

export const PICK_PROMPT = `You match foods from a meal log to entries of a German food composition table.
For every item you get the food as it was eaten, an estimated energy value and a numbered list of candidate entries with their kcal per 100 g.

Choose the candidate that is the same food in the same state (raw, cooked, fried and so on). Raw versus cooked matters: grains, pasta and legumes have about three times the calories per 100 g when dry.
Prefer the plain, generic entry over a variant with extra ingredients the user did not mention.
A mixed dish may only be matched to an entry for that same dish.
Answer -1 when no candidate fits. A wrong match is worse than no match.`

export const PICK_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item: { type: 'integer' },
          candidate: { type: 'integer' },
        },
        required: ['item', 'candidate'],
      },
    },
  },
  required: ['picks'],
}

export function parsePicks(text: string): Map<number, number> {
  const json = parseJsonLoose(text)
  const list = json && typeof json === 'object' && Array.isArray((json as { picks?: unknown }).picks)
    ? (json as { picks: unknown[] }).picks
    : Array.isArray(json) ? json : []
  const picks = new Map<number, number>()
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const item = toNumber(r.item)
    const candidate = toNumber(r.candidate)
    if (Number.isInteger(item) && Number.isInteger(candidate)) picks.set(item, candidate)
  }
  return picks
}

/**
 * A picked entry is only used if its energy is in the same range as the
 * model's own estimate. This catches the costly mistakes (dry instead of
 * cooked, a plated dish instead of an ingredient) and keeps the model's
 * number in those cases.
 */
export function plausibleMatch(estimateKcal: number, blsKcal: number): boolean {
  if (estimateKcal < 25 || blsKcal < 25) return Math.abs(estimateKcal - blsKcal) <= 30
  const ratio = blsKcal / estimateKcal
  return ratio >= 0.5 && ratio <= 2
}

export function applyPick(item: Estimate, row: BlsRow, lang: Lang): Estimate {
  const [name_de, name_en, kcal, protein, fat, carbs] = row
  return {
    ...item,
    calories_per_100g: kcal,
    protein_per_100g: protein,
    carbs_per_100g: carbs,
    fat_per_100g: fat,
    bls_name: lang === 'en' && name_en ? name_en : name_de,
  }
}

// ─── Pipeline ─────────────────────────────────────────────────────────────────

export interface EstimateOptions {
  call: ModelCall
  lang: Lang
  /** Free-text description of the meal (text mode) */
  text?: string
  /** Photo of the meal (image mode) */
  image?: { base64: string; mimeType: string }
  /** BLS rows; pass null or omit to skip grounding */
  bls?: BlsRow[] | null
  /** Weight of the whole meal in grams, if the user weighed it. The item weights are scaled to add up to it. */
  totalWeightG?: number
}

/** Makes the item weights add up to a weighed total, keeping their proportions. */
export function scaleToTotal<T extends { quantity_g: number }>(items: T[], total: number): T[] {
  const sum = items.reduce((a, i) => a + i.quantity_g, 0)
  if (!(total > 0) || !(sum > 0)) return items
  return items.map(i => ({ ...i, quantity_g: Math.max(1, Math.round(i.quantity_g * total / sum)) }))
}

function stripTerms(item: ExtractedItem): Estimate {
  const { lookup_terms: _terms, ...rest } = item
  return rest
}

export async function estimateFood(opts: EstimateOptions): Promise<EstimateResult> {
  const mode = opts.image ? 'image' : 'text'
  const usage: Usage = { input: 0, output: 0 }
  const add = (u?: Usage) => { if (u) { usage.input += u.input; usage.output += u.output } }

  const total = opts.totalWeightG && opts.totalWeightG > 0 ? opts.totalWeightG : 0
  const weightNote = total ? `\nThe whole meal was weighed: ${Math.round(total)} g in total, without plate or packaging. Split exactly this weight between the items.` : ''
  const first = await opts.call({
    system: extractionPrompt(opts.lang, mode),
    user: (mode === 'image' ? (opts.text?.trim() || 'Photo of the meal.') : (opts.text ?? '')) + weightNote,
    image: opts.image,
    schema: EXTRACTION_SCHEMA,
  })
  add(first.usage)
  const extracted = scaleToTotal(parseExtraction(first.text), total)
  const raw = extracted.map(stripTerms)
  let calls = 1

  if (!opts.bls || extracted.length === 0) return { items: raw, raw, usage, calls }

  const lists = extracted.map(item => shortlist(opts.bls!, item.lookup_terms.length ? item.lookup_terms : [item.name]))
  const questions = extracted
    .map((item, i) => ({
      item: i,
      food: item.name,
      portion: item.quantity_desc,
      estimated_kcal_per_100g: item.calories_per_100g,
      candidates: lists[i].map((row, id) => ({ id, name: row[0], kcal_per_100g: row[2] })),
    }))
    .filter(q => q.candidates.length > 0)
  if (questions.length === 0) return { items: raw, raw, usage, calls }

  let picks: Map<number, number>
  try {
    const second = await opts.call({ system: PICK_PROMPT, user: JSON.stringify(questions), schema: PICK_SCHEMA })
    calls++
    add(second.usage)
    picks = parsePicks(second.text)
  } catch {
    return { items: raw, raw, usage, calls }
  }

  const items = raw.map((item, i) => {
    const row = lists[i][picks.get(i) ?? -1]
    if (!row || !plausibleMatch(item.calories_per_100g, row[2])) return item
    return applyPick(item, row, opts.lang)
  })
  return { items, raw, usage, calls }
}

export function totals(items: Estimate[]) {
  const t = { calories: 0, protein: 0, carbs: 0, fat: 0 }
  for (const i of items) {
    const f = i.quantity_g / 100
    t.calories += i.calories_per_100g * f
    t.protein += i.protein_per_100g * f
    t.carbs += i.carbs_per_100g * f
    t.fat += i.fat_per_100g * f
  }
  return t
}
