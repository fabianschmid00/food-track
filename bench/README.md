# Benchmark

Measures how close the AI estimate is to known nutrition values, per model, and what a meal costs. It runs the same code as the app (`src/lib/estimate.ts`).

## Run it

```sh
echo 'GEMINI_API_KEY=...' > .env.local        # git-ignored
npm run bench -- --models gemini-3-flash-preview,gemini-3.8-flash,gemini-3.5-flash-lite
```

Other modes:

| Command | What it does |
|---|---|
| `npm run bench -- --retrieval` | Checks only the BLS shortlist. Needs no key and no model. |
| `npm run bench -- --provider ollama --models gemma3:4b` | Runs a local model through Ollama on this machine. |
| `npm run bench -- --provider mock` | Tests the script itself. The numbers are not a model result. |

On a free-tier key the Flash and Gemini 4 models allow 20 requests a day each, and a meal takes two. The cases marked `core` run first, and a model is stopped as soon as its daily limit is reached, so it still gets a balanced sample. `--only core` runs just those nine.

Options: `--only core|stated|portion|label|photo|<case id>`, `--runs 3`, `--per-day 10` (meals a day for the monthly cost), `--concurrency 3`.

## What it reports

For each model, split by kind of case:

- **median**: the median absolute error of the meal's total kcal.
- **≤10 %, ≤20 %**: the share of meals within that error.
- **bias**: the mean signed error. Negative means the model underestimates.
- The same four numbers twice: for the model's own nutrition values, and after the BLS grounding step. Both come from the same model answer, so the difference is what grounding does.
- Macro error in grams, the share of items matched to a BLS entry, seconds per meal, tokens per meal, and the cost per meal and per month from `prices.json`.

Details per case are written to `bench/results/` (git-ignored).

## The cases

`cases.json` has three kinds:

| Kind | Example | Truth |
|---|---|---|
| `stated` | "200g gekochter Reis mit 150g gebratener Hähnchenbrust" | BLS values of the listed entries. This favours grounding, because the truth and the grounding use the same table. |
| `portion` | "ein Döner" | BLS values at a typical portion size chosen in the file. Portion sizes vary in real life, so expect more spread here. |
| `label` | "ein Snickers (50g)" | The manufacturer's label, independent of BLS. Shows whether grounding hurts on branded food. |

## Photos

```sh
node bench/fetch-photos.ts 150      # downloads 150 weighed plates (about 60 MB)
npm run bench -- --only photo --models gemini-3.5-flash-lite,gemini-3.6-flash
```

The photos come from [Nutrition5k](https://github.com/google-research-datasets/Nutrition5k) (Google Research, CC BY 4.0): overhead pictures of cafeteria plates whose ingredients were weighed one by one. They are 640×480 and show American cafeteria food, so treat the numbers as a guide, not as what your own phone photos will score.

For photos the report also shows how far off the estimated weight of the whole meal was. `model+w` passes the true total weight, as the app does when you fill in the weight field.

To add your own weighed meals, append them to `bench/photos/cases.json`:

```json
{ "id": "lunch1", "lang": "de", "image": "lunch1.jpg", "mass_g": 320,
  "components": [ { "bls": "Reis gekocht", "g": 180 }, { "bls": "Hähnchenbrustfilet gebraten", "g": 140 } ] }
```

Use `"truth": { "kcal": 0, "protein": 0, "carbs": 0, "fat": 0 }` instead of `components` for packaged food. `bench/photos/` is git-ignored.

## Cost of a run

A full text run is 38 meals and a photo run is one request per photo. With a Flash-Lite model that is a few cents. The large models (Gemini 4 neon and carbon, 3.1 Pro) cost 2 to 4 cents per photo: 150 photos on one of them is about 5 USD. Check the per-meal cost in a small run (`--only core`) before starting a big one.

## Findings on 2026-12-26

Text, 38 meals: grounding in BLS cut the median kcal error from 6–7 % to 0–1 % on the two Flash-Lite models that ran the full set.

Photos, 150 plates, median kcal error:

| Setup | Median error | Within 30 % |
|---|---|---|
| Any of 12 models, own values | 19–29 % | 53–77 % |
| `gemini-3.5-flash-lite`, own values | 24 % | 61 % |
| `gemini-3.6-flash`, own values | 23 % | 62 % |
| The same with BLS grounding | 2–3 points worse | |
| `gemini-3.5-flash-lite`, total weight known | 18 % | 72 % |
| `gemini-3.6-flash`, total weight known | 14 % | 82 % |

No model was clearly better than the others on photos (the first twelve were compared on 60 plates). Higher thinking levels, a prompt that reasons about plate size, and taking the median of three answers made no measurable difference. The "total weight known" rows were computed from the stored answers by scaling the item weights to the true total; they were not run through the model with the weight in the prompt.

## Prices

`prices.json` holds USD per million tokens, read from the Gemini pricing page on 2026-12-26. Update it when prices change; the Flash prices double on 2027-01-01.
