/**
 * Candidate retrieval over the bundled BLS table. Pure (no DOM, no fetch) so the
 * app, the unit tests and the benchmark all run the same code.
 *
 * It is deliberately lenient: it only has to get the right entry into the
 * shortlist. The model then picks from that shortlist (see estimate.ts).
 */
import { editDistance, normalize, tokenize } from './fuzzy.ts'

/** [name_de, name_en, kcal, protein, fat, carbs] per 100 g */
export type BlsRow = [string, string, number, number, number, number]

export interface BlsCandidate {
  row: BlsRow
  score: number
}

interface IndexedRow {
  row: BlsRow
  tokens: string[]
  /** Tokens that say something about the food (not "mind. 45 % Fett i. Tr.") */
  significant: boolean[]
}

const STOPWORDS = new Set(['mit', 'und', 'in', 'aus', 'von', 'vom', 'der', 'die', 'das', 'ein', 'eine', 'im', 'a', 'of', 'with', 'and', 'the'])

/** Qualifiers that should not count against an entry: fat grades, and "raw" as the default state. */
const QUALIFIERS = new Set(['mind', 'fett', 'i', 'tr', 'roh', 'frisch', 'pasteurisiert', 'eifrei'])

/** Everyday words that the BLS table files under a different name (normalised forms). */
const SYNONYMS: Record<string, string> = {
  spaghetti: 'teigwaren', nudeln: 'teigwaren', nudel: 'teigwaren', pasta: 'teigwaren', penne: 'teigwaren',
  fusilli: 'teigwaren', makkaroni: 'teigwaren', tagliatelle: 'teigwaren',
  naturjoghurt: 'joghurt', quark: 'speisequark', sahne: 'schlagsahne', toast: 'weizentoastbrot', toastbrot: 'weizentoastbrot',
  ei: 'huhnerei', eier: 'huhnerei',
}

const indexCache = new WeakMap<BlsRow[], { de: IndexedRow[]; en: IndexedRow[] }>()

function cleanTokens(s: string): string[] {
  return tokenize(normalize(s))
    .map(t => t.replace(/[.%<>]/g, ''))
    .filter(t => t.length > 0 && !STOPWORDS.has(t))
}

function buildIndex(rows: BlsRow[], nameIdx: 0 | 1): IndexedRow[] {
  return rows.map(row => {
    const tokens = cleanTokens(row[nameIdx] ?? '')
    return { row, tokens, significant: tokens.map(t => !QUALIFIERS.has(t) && !/^[\d,]+$/.test(t)) }
  })
}

function getIndex(rows: BlsRow[], lang: 'de' | 'en'): IndexedRow[] {
  let entry = indexCache.get(rows)
  if (!entry) {
    entry = { de: buildIndex(rows, 0), en: buildIndex(rows, 1) }
    indexCache.set(rows, entry)
  }
  return entry[lang]
}

/** How well one query token matches one name token, 0..1. */
function tokenMatch(q: string, n: string): number {
  if (q === n) return 1
  const short = Math.min(q.length, n.length)
  const diff = Math.abs(q.length - n.length)
  // Inflection: Kartoffeln/Kartoffel, gekochter/gekocht, Mandeln/Mandel
  if (short >= 4 && diff <= 2 && (q.startsWith(n) || n.startsWith(q))) return 0.97
  if (n.startsWith(q)) return q.length >= 3 ? 0.8 : 0.4          // Banane -> Bananenquark
  if (q.startsWith(n) && n.length >= 4) return 0.7                // Hähnchenbrust -> Hähnchen
  if (q.length >= 4 && n.includes(q)) return 0.5                  // Reis -> Butterreis
  if (short >= 5 && diff <= 1) {                                  // Brokkoli -> Broccoli
    const d = editDistance(q, n, 2)
    if (d === 1) return 0.75
    if (d === 2 && short >= 7) return 0.65
  }
  return 0
}

function scoreRow(qTokens: string[], entry: IndexedRow): number {
  let total = 0
  let weightSum = 0
  const used = new Set<number>()
  let firstOnFirst = false
  for (let i = 0; i < qTokens.length; i++) {
    const q = qTokens[i]
    const weight = i === 0 ? 2 : 1   // the first word is the base food
    let best = 0
    let bestIdx = -1
    for (let j = 0; j < entry.tokens.length; j++) {
      const s = tokenMatch(q, entry.tokens[j])
      if (s > best) { best = s; bestIdx = j }
    }
    // Compound words: "Haferflocken" vs "Hafer Flocken", "Rinderhackfleisch"
    // vs "Rind Hackfleisch". Count how much of the query word the name's
    // words cover.
    if (best < 0.95 && q.length >= 8) {
      let covered = 0
      const parts: number[] = []
      for (let j = 0; j < entry.tokens.length; j++) {
        const n = entry.tokens[j]
        if (n.length >= 4 && n.length < q.length && q.includes(n)) { covered += n.length; parts.push(j) }
      }
      const coverage = Math.min(1, covered / q.length)
      if (parts.length >= 2 && coverage >= 0.7) {
        const s = 0.6 + 0.4 * coverage
        if (s > best) {
          best = s
          bestIdx = -1
          for (const j of parts) used.add(j)
          if (i === 0 && parts.includes(0)) firstOnFirst = true
        }
      }
    }
    if (i === 0 && best === 0) return 0
    if (bestIdx >= 0) used.add(bestIdx)
    if (i === 0 && bestIdx === 0 && best >= 0.9) firstOnFirst = true
    total += weight * best
    weightSum += weight
  }
  let score = total / weightSum
  // BLS names lead with the base food ("Mandel süß", "Reis gekocht").
  if (firstOnFirst) score += 0.05
  // Prefer the plain entry over elaborate dishes that merely contain the word.
  let extra = 0
  for (let j = 0; j < entry.tokens.length; j++) if (!used.has(j) && entry.significant[j]) extra++
  return score - Math.min(0.3, extra * 0.04)
}

function variants(qTokens: string[]): string[][] {
  const swapped = qTokens.map(t => SYNONYMS[t] ?? t)
  return swapped.some((t, i) => t !== qTokens[i]) ? [qTokens, swapped] : [qTokens]
}

/**
 * Shortlist of BLS entries for a food description such as "Reis gekocht".
 * Put the base food first; preparation words after it.
 */
export function findCandidates(rows: BlsRow[], query: string, limit = 10, lang: 'de' | 'en' = 'de'): BlsCandidate[] {
  const qTokens = cleanTokens(query)
  if (qTokens.length === 0) return []
  const queries = variants(qTokens)

  const scored: BlsCandidate[] = []
  for (const entry of getIndex(rows, lang)) {
    let score = 0
    for (const q of queries) score = Math.max(score, scoreRow(q, entry))
    if (score >= 0.35) scored.push({ row: entry.row, score })
  }
  scored.sort((a, b) => b.score - a.score || a.row[0].length - b.row[0].length)
  return scored.slice(0, limit)
}
