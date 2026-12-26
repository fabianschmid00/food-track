import fs from 'node:fs'
import path from 'node:path'
/**
 * Downloads a fixed sample of weighed meal photos from Nutrition5k (Google
 * Research, CC BY 4.0) into bench/photos/ and writes bench/photos/cases.json.
 *
 *   node bench/fetch-photos.ts 150
 *
 * Only plates from the dataset's official RGB test split with 200 to 1200 kcal,
 * at least 150 g and three or more real ingredients are used. The sample is
 * the same on every run. About 0.4 MB per photo; the folder is git-ignored.
 */
const OUT = path.resolve(import.meta.dirname, 'photos')
const DS = path.join(OUT, '.metadata')
const B = 'https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset'
const N = Number(process.argv[2] ?? 60)
fs.mkdirSync(DS, { recursive: true })
for (const f of ['metadata/dish_metadata_cafe1.csv', 'metadata/dish_metadata_cafe2.csv', 'dish_ids/splits/rgb_test_ids.txt']) {
  const dest = path.join(DS, path.basename(f))
  if (fs.existsSync(dest)) continue
  const res = await fetch(`${B}/${f}`)
  if (!res.ok) throw new Error(`Could not download ${f}: ${res.status}`)
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()))
}
const test = new Set(fs.readFileSync(DS + '/rgb_test_ids.txt', 'utf8').split('\n').map(s => s.trim()).filter(Boolean))
interface Dish { id: string; kcal: number; mass: number; fat: number; carb: number; protein: number; ingredients: { name: string; g: number }[] }
const dishes: Dish[] = []
for (const f of ['dish_metadata_cafe1.csv', 'dish_metadata_cafe2.csv']) {
  for (const line of fs.readFileSync(DS + '/' + f, 'utf8').split('\n')) {
    const c = line.split(',')
    if (c.length < 13) continue
    const ingredients = []
    for (let i = 6; i + 6 < c.length + 1; i += 7) ingredients.push({ name: c[i + 1], g: Number(c[i + 2]) })
    dishes.push({ id: c[0], kcal: Number(c[1]), mass: Number(c[2]), fat: Number(c[3]), carb: Number(c[4]), protein: Number(c[5]), ingredients })
  }
}
const pool = dishes.filter(d => test.has(d.id) && d.kcal >= 200 && d.kcal <= 1200 && d.mass >= 150 && d.ingredients.filter(i => i.g >= 10).length >= 3)
// deterministic shuffle
let seed = 20261226
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296
const shuffled = pool.map(d => [rnd(), d] as const).sort((a, b) => a[0] - b[0]).map(x => x[1])
const cases = []
for (const d of shuffled) {
  if (cases.length >= N) break
  const file = d.id + '.png'
  const dest = path.join(OUT, file)
  if (!fs.existsSync(dest)) {
    const res = await fetch(`${B}/imagery/realsense_overhead/${d.id}/rgb.png`)
    if (!res.ok) continue
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 20000 || buf.subarray(1, 4).toString() !== 'PNG') continue
    fs.writeFileSync(dest, buf)
  }
  cases.push({
    id: 'n5k-' + d.id.replace('dish_', ''), lang: 'de', image: file,
    truth: { kcal: Math.round(d.kcal), protein: +d.protein.toFixed(1), carbs: +d.carb.toFixed(1), fat: +d.fat.toFixed(1) },
    mass_g: Math.round(d.mass),
    ingredients: d.ingredients.filter(i => i.g >= 5).sort((a, b) => b.g - a.g).map(i => i.name + ' ' + Math.round(i.g) + ' g').join(', '),
  })
}
fs.writeFileSync(path.join(OUT, 'cases.json'), JSON.stringify({
  source: 'Nutrition5k (Google Research, CC BY 4.0), https://github.com/google-research-datasets/Nutrition5k. Overhead photos of weighed cafeteria plates from the official RGB test split; truth is the dataset\'s measured weight times its nutrition table.',
  cases,
}, null, 1) + '\n')
const k = cases.map(c => c.truth.kcal).sort((a, b) => a - b)
console.log('pool', pool.length, 'selected', cases.length, 'kcal min/median/max', k[0], k[k.length >> 1], k[k.length - 1])
console.log(cases.slice(0, 4).map(c => c.id + ': ' + c.truth.kcal + ' kcal, ' + c.mass_g + ' g: ' + c.ingredients.slice(0, 150)).join('\n'))
