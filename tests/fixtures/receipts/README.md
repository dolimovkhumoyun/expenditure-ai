# Receipt eval fixtures

Phase 5 acceptance (docs/phases.md): **≥ 8/10 real receipt photos extract total + date + merchant.**

Real receipt photos are **not** committed (privacy + repo weight) — `*.jpg/*.png/…` are gitignored
here. `manifest.ts` (the labels) and this README are tracked.

## Running the gate

1. Drop ~10 real Uzbek/Russian receipt photos into this directory.
2. Describe each in `manifest.ts` (`file`, expected `total`, `date`, `merchant`).
3. Run:

   ```sh
   GEMINI_API_KEY=… pnpm eval:receipts
   ```

The runner (`scripts/eval-receipts.ts`) calls Gemini 2.5 Flash with the production receipt prompt,
validates against `ExtractionSchema`, and scores each receipt on **total + date + merchant** all
matching. It exits non-zero if the pass rate is below 80% (the Phase 5 gate). With no `GEMINI_API_KEY`
or an empty manifest it prints a skip notice and exits 0, so CI and contributors are unaffected.
