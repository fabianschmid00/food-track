/**
 * Google Gemini client. Everything that decides what is asked and how the
 * answer is interpreted lives in estimate.ts; this file only talks HTTP.
 */
import type { JsonSchema, ModelCall, ModelRequest, ModelResponse } from './estimate.ts'

// Chosen with bench/run.ts on 2026-12-26: as accurate on the text cases as the
// larger Flash models once grounded, about 3 s per meal, the cheapest, and on
// the free tier it is the only one not capped at 20 requests a day.
export const DEFAULT_MODEL = 'gemini-3.5-flash-lite'
export const DEFAULT_THINKING: ThinkingLevel = 'low'
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta'

export class GeminiError extends Error {
  status: number
  /** Set when a free-tier or billing quota was hit: per minute (wait a little) or per day (wait until tomorrow) */
  quota?: 'minute' | 'day'
  constructor(status: number, message: string, quota?: 'minute' | 'day') {
    super(message)
    this.name = 'GeminiError'
    this.status = status
    this.quota = quota
  }
}

export class MissingKeyError extends Error {
  constructor() {
    super('No Gemini API key configured. Add it in Settings.')
    this.name = 'MissingKeyError'
  }
}

/** Gemini's responseSchema is the OpenAPI flavour: same shape, upper-case type names. */
export function toGeminiSchema(schema: JsonSchema): JsonSchema {
  const out: JsonSchema = {}
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'type' && typeof value === 'string') out.type = value.toUpperCase()
    else if (key === 'properties' && value && typeof value === 'object') {
      // Keep the order the schema was written in, so reasoning fields come first.
      out.propertyOrdering = Object.keys(value)
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, JsonSchema>).map(([k, v]) => [k, toGeminiSchema(v)])
      )
    } else if (key === 'items' && value && typeof value === 'object') out.items = toGeminiSchema(value as JsonSchema)
    else out[key] = value
  }
  return out
}

export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high'

export function buildGeminiBody(req: ModelRequest, thinking: ThinkingLevel | false): Record<string, unknown> {
  const parts: Record<string, unknown>[] = [{ text: req.user }]
  if (req.image) parts.push({ inlineData: { mimeType: req.image.mimeType, data: req.image.base64 } })
  const generationConfig: Record<string, unknown> = {
    temperature: 0.2,
    responseMimeType: 'application/json',
    responseSchema: toGeminiSchema(req.schema),
  }
  // Reading a meal needs no long deliberation; "low" is accepted by every
  // current Flash model and keeps answers fast and cheap.
  if (thinking) generationConfig.thinkingConfig = { thinkingLevel: thinking }
  return {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: 'user', parts }],
    generationConfig,
  }
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number }
  error?: { message?: string }
}

async function post(apiKey: string, model: string, body: unknown, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(`${API_BASE}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    // The key travels in a header, not in the URL, so it stays out of logs and history.
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  })
}

interface QuotaViolation { quotaId?: string; quotaValue?: string }

/** Reads the API's error body into a short message; for quota errors it names the limit. */
async function toError(res: Response): Promise<GeminiError> {
  const text = await res.text()
  try {
    const json = JSON.parse(text) as GeminiResponse & { error?: { details?: Array<{ violations?: QuotaViolation[] }> } }
    if (json.error?.message) {
      const violations = (json.error.details ?? []).flatMap(d => d.violations ?? [])
      if (res.status === 429 && violations.length) {
        const daily = violations.find(v => /PerDay/.test(v.quotaId ?? ''))
        const v = daily ?? violations[0]
        const limit = v.quotaValue ? `${v.quotaValue} ` : ''
        const free = violations.some(x => /FreeTier/.test(x.quotaId ?? '')) ? 'free-tier ' : ''
        return daily
          ? new GeminiError(429, `Daily ${free}limit reached for this model (${limit}requests per day). Try another model in Settings or wait until tomorrow.`, 'day')
          : new GeminiError(429, `Too many requests (${free}limit of ${limit}per minute). Wait a moment and try again.`, 'minute')
      }
      return new GeminiError(res.status, json.error.message.split('\n')[0].slice(0, 300))
    }
  } catch {
    // not JSON
  }
  return new GeminiError(res.status, text.slice(0, 300) || res.statusText)
}

export function geminiCall(apiKey: string, model: string = DEFAULT_MODEL, fetchImpl: typeof fetch = fetch, thinking: ThinkingLevel = DEFAULT_THINKING): ModelCall {
  return async (req: ModelRequest): Promise<ModelResponse> => {
    if (!apiKey) throw new MissingKeyError()

    let res = await post(apiKey, model, buildGeminiBody(req, thinking), fetchImpl)
    if (res.status === 400) {
      // Older models reject the thinking level; ask again without it.
      const first = await toError(res)
      if (/think/i.test(first.message)) res = await post(apiKey, model, buildGeminiBody(req, false), fetchImpl)
      else throw first
    }
    if (!res.ok) throw await toError(res)

    const data = await res.json() as GeminiResponse
    if (data.error?.message) throw new GeminiError(res.status, data.error.message)
    const parts = data.candidates?.[0]?.content?.parts ?? []
    const text = parts.filter(p => !p.thought).map(p => p.text ?? '').join('')
    if (!text) throw new GeminiError(res.status, `Empty response (${data.candidates?.[0]?.finishReason ?? 'no candidates'})`)
    const u = data.usageMetadata
    return {
      text,
      usage: u
        ? { input: u.promptTokenCount ?? 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) }
        : undefined,
    }
  }
}

/** Model ids this key can use for generateContent, newest-looking first. */
export async function listModels(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  if (!apiKey) throw new MissingKeyError()
  const res = await fetchImpl(`${API_BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': apiKey } })
  if (!res.ok) throw await toError(res)
  const data = await res.json() as { models?: Array<{ name?: string; supportedGenerationMethods?: string[] }> }
  return (data.models ?? [])
    .filter(m => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
    .map(m => (m.name ?? '').replace(/^models\//, ''))
    .filter(id => id.startsWith('gemini') && !/(image|tts|audio|live|embedding|robotics|computer-use|transcribe|omni|banana|customtools)/.test(id))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
}
