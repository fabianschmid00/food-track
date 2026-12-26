import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGeminiBody, geminiCall, listModels, toGeminiSchema, GeminiError, MissingKeyError } from '../src/lib/gemini.ts'
import { EXTRACTION_SCHEMA, type ModelRequest } from '../src/lib/estimate.ts'
import { fitWithin } from '../src/lib/image.ts'

const req: ModelRequest = { system: 'sys', user: 'hello', schema: EXTRACTION_SCHEMA }

interface Call { url: string; init: RequestInit }
function fakeFetch(responses: { status: number; body: unknown }[]) {
  const calls: Call[] = []
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const r = responses[Math.min(calls.length - 1, responses.length - 1)]
    return new Response(JSON.stringify(r.body), { status: r.status })
  }) as unknown as typeof fetch
  return { impl, calls }
}

const okBody = {
  candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: '{"items":[]}' }] } }],
  usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 30, thoughtsTokenCount: 70 },
}

test('schema is translated to the Gemini dialect', () => {
  const s = toGeminiSchema(EXTRACTION_SCHEMA) as { type: string; properties: { items: { type: string; items: { type: string; properties: Record<string, { type: string }> } } } }
  assert.equal(s.type, 'OBJECT')
  assert.equal(s.properties.items.type, 'ARRAY')
  assert.equal(s.properties.items.items.properties.quantity_g.type, 'NUMBER')
  assert.equal(s.properties.items.items.properties.lookup_terms.type, 'ARRAY')
})

test('request body: system instruction, JSON schema, image, low thinking', () => {
  const body = buildGeminiBody({ ...req, image: { base64: 'QUJD', mimeType: 'image/jpeg' } }, 'low') as {
    systemInstruction: { parts: { text: string }[] }
    contents: { parts: Record<string, unknown>[] }[]
    generationConfig: { responseMimeType: string; responseSchema: unknown; thinkingConfig?: unknown }
  }
  assert.equal(body.systemInstruction.parts[0].text, 'sys')
  assert.deepEqual(body.contents[0].parts[1], { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } })
  assert.equal(body.generationConfig.responseMimeType, 'application/json')
  assert.ok(body.generationConfig.responseSchema)
  assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'low' })
  assert.equal('thinkingConfig' in (buildGeminiBody(req, false) as { generationConfig: object }).generationConfig, false)
})

test('the key goes in a header, never in the URL', async () => {
  const { impl, calls } = fakeFetch([{ status: 200, body: okBody }])
  const res = await geminiCall('SECRETKEY', 'gemini-x', impl)(req)
  assert.equal(calls.length, 1)
  assert.ok(!calls[0].url.includes('SECRETKEY'))
  assert.ok(!calls[0].url.includes('key='))
  assert.equal((calls[0].init.headers as Record<string, string>)['x-goog-api-key'], 'SECRETKEY')
  assert.ok(calls[0].url.endsWith('/models/gemini-x:generateContent'))
  assert.equal(res.text, '{"items":[]}')                     // thought parts are not part of the answer
  assert.deepEqual(res.usage, { input: 400, output: 100 })   // thinking tokens are billed as output
})

test('a model that rejects the thinking level is asked again without it', async () => {
  const { impl, calls } = fakeFetch([
    { status: 400, body: { error: { message: 'Thinking level is not supported for this model.' } } },
    { status: 200, body: okBody },
  ])
  const res = await geminiCall('k', 'old-model', impl)(req)
  assert.equal(calls.length, 2)
  assert.ok(JSON.parse(String(calls[0].init.body)).generationConfig.thinkingConfig)
  assert.equal(JSON.parse(String(calls[1].init.body)).generationConfig.thinkingConfig, undefined)
  assert.equal(res.text, '{"items":[]}')
})

test('errors carry the status and the API message', async () => {
  const { impl, calls } = fakeFetch([{ status: 429, body: { error: { message: 'Quota exceeded' } } }])
  await assert.rejects(geminiCall('k', 'm', impl)(req), (e: unknown) => e instanceof GeminiError && e.status === 429 && /Quota/.test(e.message))
  assert.equal(calls.length, 1)
  const quota = fakeFetch([{ status: 429, body: { error: { message: 'You exceeded your current quota', details: [{ violations: [
    { quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '20' }] }] } } }])
  await assert.rejects(geminiCall('k', 'm', quota.impl)(req), (e: unknown) => e instanceof GeminiError && e.quota === 'day' && /20 requests per day/.test(e.message))
  const other = fakeFetch([{ status: 400, body: { error: { message: 'API key not valid' } } }])
  await assert.rejects(geminiCall('k', 'm', other.impl)(req), /API key not valid/)
  assert.equal(other.calls.length, 1)                        // no blind retry on other 400s
  await assert.rejects(geminiCall('', 'm', impl)(req), MissingKeyError)
  const empty = fakeFetch([{ status: 200, body: { candidates: [{ finishReason: 'SAFETY' }] } }])
  await assert.rejects(geminiCall('k', 'm', empty.impl)(req), /SAFETY/)
})

test('listModels keeps text models that support generateContent', async () => {
  const { impl, calls } = fakeFetch([{ status: 200, body: { models: [
    { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
    { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3-flash-image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/veo-4', supportedGenerationMethods: ['predict'] },
  ] } }])
  assert.deepEqual(await listModels('KEY', impl), ['gemini-3.8-flash', 'gemini-3.5-flash-lite'])
  assert.ok(!calls[0].url.includes('KEY'))
})

test('fitWithin shrinks large photos and leaves small ones alone', () => {
  assert.deepEqual(fitWithin(4032, 3024, 1024), { width: 1024, height: 768 })
  assert.deepEqual(fitWithin(3024, 4032, 1024), { width: 768, height: 1024 })
  assert.deepEqual(fitWithin(800, 600, 1024), { width: 800, height: 600 })
})
