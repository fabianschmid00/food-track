# food-track

Calorie and macro tracker as an installable web app. All data stays in the browser (IndexedDB); the only server is GitHub Pages, which serves the static files.

- **Search:** OpenFoodFacts, USDA (optional key) and the bundled German BLS table.
- **Barcode:** scan with the camera, or type the number.
- **AI:** describe a meal or take a photo. Gemini names the foods and amounts; nutrition values come from the BLS table when it has a matching entry (`src/lib/estimate.ts`). Needs your own Gemini API key, entered in Settings and stored only on the device.
- **Backup:** export and import as JSON in History. API keys are never part of a backup.

## Develop

```sh
npm ci
npm run dev      # local dev server
npm test         # unit tests (Node 24 or newer, no extra dependencies)
npm run build    # type-check and build into dist/
```

Pushing to `main` runs the tests, builds and deploys to GitHub Pages.

## Benchmark

`npm run bench` measures how accurate and how expensive a model is for this app. See [bench/README.md](bench/README.md).
