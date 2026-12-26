/** Glue between the settings, the BLS table, Gemini and the log. */
import { addLogEntry, getGeminiKey, getSetting } from './db'
import { estimateFood, type Estimate, type Lang } from './estimate'
import { DEFAULT_MODEL, geminiCall } from './gemini'
import { loadBlsData } from './sources/bls-source'

export type EditableEstimate = Estimate & { selected: boolean }

export async function estimateMeal(
  input: { text?: string; image?: { base64: string; mimeType: string }; totalWeightG?: number },
  lang: Lang
): Promise<Estimate[]> {
  const [apiKey, model, grounding] = await Promise.all([
    getGeminiKey(),
    getSetting('gemini_model').then(v => String(v || DEFAULT_MODEL)),
    getSetting('ai_grounding'),
  ])
  // BLS values are used for text descriptions only. On 150 weighed photos
  // (bench/README.md) they made the result slightly worse, not better: there
  // the error comes from judging the portion, not from the nutrition values.
  // If the table cannot be loaded the estimate still works, on the model's own numbers.
  const bls = grounding === 'off' || input.image ? null : await loadBlsData().catch(() => null)
  const result = await estimateFood({ call: geminiCall(apiKey, model), lang, bls, ...input })
  return result.items
}

export async function logEstimates(items: EditableEstimate[], date: string, kind: 'photo' | 'chat'): Promise<number> {
  const selected = items.filter(e => e.selected && e.quantity_g > 0)
  for (const item of selected) {
    const origin = item.bls_name ? `BLS: ${item.bls_name}` : 'AI estimate'
    await addLogEntry({
      food_name: item.name,
      calories_per_100g: item.calories_per_100g,
      protein_per_100g: item.protein_per_100g,
      carbs_per_100g: item.carbs_per_100g,
      fat_per_100g: item.fat_per_100g,
      quantity_g: item.quantity_g,
      source: 'ai',
      ai_note: `${kind === 'photo' ? 'AI photo' : 'AI chat'}: ${item.quantity_desc} · ${origin}`,
    }, date)
  }
  return selected.length
}
