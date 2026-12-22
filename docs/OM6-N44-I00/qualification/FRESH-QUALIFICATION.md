# Fresh Qualification Record

Date: 2026-12-22. All output files in this directory are fresh and separate from historical measurements under `evidence/`.

## Reference vectors and bounded experiments

Commands were run from the canonical repository root:

```sh
node docs/OM6-N44-I00/evidence/SUPPLEMENT-PERSISTENCE-VECTORS.mjs > docs/OM6-N44-I00/qualification/fresh-persistence-vectors.json
node docs/OM6-N44-I00/evidence/SUPPLEMENT-SCOPE-EXPERIMENT.mjs > docs/OM6-N44-I00/qualification/fresh-scope-experiment.json
node docs/OM6-N44-I00/evidence/R1/evidence/contract-reference.mjs > docs/OM6-N44-I00/qualification/fresh-r1-contract-vectors.json
node docs/OM6-N44-I00/evidence/R1/evidence/discovery-bounds.mjs > docs/OM6-N44-I00/qualification/fresh-r1-discovery.json
node docs/OM6-N44-I00/evidence/R2/evidence/reconciliation-vectors.mjs > docs/OM6-N44-I00/qualification/fresh-r2-reconciliation-vectors.json
node docs/OM6-N44-I00/evidence/R2/evidence/capacity-experiment.mjs > docs/OM6-N44-I00/qualification/fresh-r2-capacity.json
```

All six commands exited 0. The persistence vector record contains 17 cases with expected accepted/rejected outcomes. R1 contract vectors: 40/40 PASS. R2 reconciliation vectors: 19/19 PASS. The scope experiment completed lexical/physical alias, overlap, and symlink observations on synthetic temporary fixtures. R1 discovery and R2 capacity experiments completed and produced the recorded boundary behavior; timing is environment-specific, and both records state their filesystem and cooperative-deadline limitations. All six scripts passed `node --check`.

## Production regression qualification

The canonical evidence contains a frozen baseline source tree beneath `docs/`; running bare Jest causes it to discover duplicate baseline tests. The first command `npm run test -- --runInBand` therefore ran both copies (14 suites, 312 tests) and showed the same newline failure in each. This is a qualification-surface discovery collision, not a production source change. The corrected production-root command is:

```sh
npm run test -- --runInBand --roots src
```

Result: exit 1 as expected from the inherited discrepancy; 7 suites, 6 passed and 1 failed; 156 tests, 155 passed and 1 failed; zero snapshots. The sole failure is `src/bbt/tests/template.env.test.ts:292`, the inherited missing blank-line assertion. No test or source behavior was changed. The accepted historical result (155/156) is reproduced exactly.

Other established commands all exited 0:

```sh
npm run check-types
npm run lint
npm run build
```

## Production preservation and bundle check

`git diff -- src package.json yarn.lock main.js manifest.json` is empty after qualification. Git reports only the new untracked `docs/OM6-N44-I00/` evidence/checkpoint directory. The production build completed successfully. Neither experimental marker path nor qualification path is present in the generated `main.js`; the experimental `.mjs` files are only under `docs/` and are not imported by production source. `main.js` itself is byte-identical to the pre-qualification tracked file.

## Interpretation limits

The synthetic experiments are engineering reference aids, not production validators or Obsidian-host qualification. They do not discharge E01–E04. D9 resource limits remain outstanding. The generated build bundle is a qualification output already present in the baseline tree, not a proposed source change.
