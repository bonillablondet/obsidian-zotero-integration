# CP1-R1 Corrective Qualification Record

Date: 2026-12-22. This record is separate from and preserves `FRESH-QUALIFICATION.md`, which documents the initial duplicate test discovery and the temporary `--roots src` workaround. No historical evidence or qualification output was overwritten.

## Correction

Added root `jest.config.js`:

```js
module.exports = {
  roots: ['<rootDir>/src'],
};
```

This is the smallest persistent boundary for Jest’s active test root. It excludes historical tests nested in `docs/OM6-N44-I00/evidence/` without changing those files or requiring command-line workarounds.

Boundary inspection found TypeScript already includes only `./src/**/*.ts` and `./src/**/*.tsx`; lint already targets `./src`; and esbuild has only `./src/main.ts` as its entry point. Release packaging uploads only `main.js`, `manifest.json`, and `styles.css`. No analogous evidence inclusion defect was found, so those boundaries were left unchanged.

## Fresh qualification

Commands were run from the repository root:

```sh
npm run test -- --runInBand
npm run check-types
npm run lint
npm run build
```

Test discovery reports exactly seven active suites and 156 tests. Six suites and 155 tests pass. The sole failure remains the inherited newline assertion at `src/bbt/tests/template.env.test.ts:292`; this corrective work did not change production source or test behavior. Type checking, lint, and build all exited 0.

## Preservation and bundle checks

All four original manifests in `evidence/` pass. The 127 regular investigative source files remain present, with the original historical files unmodified; the existing `FRESH-QUALIFICATION.md` and its outputs are retained. Only the previously documented external `baseline/node_modules` symlink is excluded.

Production bundle check after build: `main.js` contains no OM6 evidence, experimental reference-script, or qualification path marker. `git diff --exit-code -- src package.json yarn.lock main.js manifest.json` is empty. No production implementation source, dependency version, or lockfile changed.

## Inventory review and manifest

The complete addition inventory was checked for symlinks, installed dependency directories, generated build outputs, and likely credential/private-key material. No such unintended material was found. The source export under `evidence/baseline/` is retained historical source provenance, not active production input. Fresh test/build output did not create files inside the evidence directory beyond this corrective record.

`CANONICAL-SHA256SUMS` is regenerated after this record and covers every regular file in the integrated checkpoint except the manifest itself. The final manifest digest is recorded in the operator-facing checkpoint response. A candidate-wide whitespace audit checked 124 text files and found 1,004 existing trailing-whitespace lines inside preserved historical evidence (chiefly the frozen baseline `yarn-error.log` and prior supplements). Those bytes were not edited. The two new text files, `jest.config.js` and this corrective record, have zero trailing-whitespace lines. `git diff --check` passes for tracked changes.
