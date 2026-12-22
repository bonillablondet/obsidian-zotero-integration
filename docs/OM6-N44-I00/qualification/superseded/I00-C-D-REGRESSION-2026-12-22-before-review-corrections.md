# I00-C/D regression qualification record

Date: 2026-12-22. Repository `a0c3b8e4660e3029bb89993682ed8dfd94c4938b`, Node/npm versions recorded in `evidence/baseline/toolchain.txt` (current executable versions also captured in `I00-C-D-EVIDENCE.json`). Commands ran in the canonical repository with existing dependencies; no install or upgrade occurred.

| Command | Result |
|---|---|
| `npm run test -- --runInBand` | 7 suites; 6 pass, 1 fail; 156 tests, 155 pass, 1 fail. The inherited failure is `src/bbt/tests/template.env.test.ts:292`, “sanely handles new lines”, same missing blank line documented in the accepted baseline. No new failures. |
| `npm run check-types` | Pass, exit 0. |
| `npm run lint` | Pass, exit 0. |
| `npm run build` | Pass, exit 0. The baseline `main.js` was saved and restored byte-for-byte after this required build command so the qualification output did not alter the production bundle. |

The test command also logged expected error/warning paths from existing safety and queue ownership tests; their suites passed. Regression qualification covers the unchanged baseline only; this documentary candidate adds no production source or tests.

Post-qualification checks: production `src/`, `package.json`, lockfile, `esbuild.config.mjs`, manifest and `main.js` remain unchanged from baseline. No dependencies, caches, generated fixtures, vault data or Zotero data were added to the candidate. Historical evidence manifests and files remain unchanged. I00-C/D synthetic structural vectors are specified as future implementation qualification inputs; they are not reported as executed production tests.
