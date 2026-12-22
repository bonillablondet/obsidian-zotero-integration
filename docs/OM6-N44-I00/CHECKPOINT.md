# OM6-N44-I00 Integration Checkpoint

Date: 2026-12-22. Candidate status: ready for operator review; not staged, committed, or published.

## Authority and boundary

Accepted: I00-A `PASS_BOUNDED`; I00-B `PASS_BOUNDED`; operator decisions D1–D14; qualifications Q-B01–Q-B04. I00 remains open. E01–E04 remain implementation-dependent and open. I01–I11 remain unauthorized. No successor implementation or production data operation is represented here.

D1–D8 and D10–D14 are recorded in the retained R2 decision table. The corrected consolidated I00-C/D candidate at `qualification/I00-C-D-CONSOLIDATED-CANDIDATE.md` resolves R01, R02, D9, R04a, R03, R04b, R05 and picker contracts in dependency order. The prior candidate, evidence, regression record and prior manifest are preserved byte-for-byte under `qualification/superseded/`; they are non-normative. D9 now reconciles unpadded base64url, complete transition history, effective payload ceilings and refusal when atomic capacity reservation is unsupported. R01 distinguishes instrumented logical budgets and V8 heap thresholds from total memory containment; same-thread rendering remains prohibited. R04b uses forward-only separate bindings and an explicit journal intent v4 for new reviewed operations while retaining v3 history unchanged. Actual Obsidian and storage-provider behavior remain unqualified. I02 owns journal schemas and historical interpretation; I03 owns composed generalized persistence; I09 owns integrated qualification. Correct R04b qualification responsibility remains I05 renderer-side frozen-contract binding and I06 actual finalized payload/effect binding. No prerequisite specification implies production implementation completion.

## Source identity and integrity

The source workspace was `/tmp/om6-n44-i00.rTlOsbRn`. Its four original manifests all passed `sha256sum -c` before relocation. Accepted R2 manifest digest: `965ed4abf20551f26a3af158361e9a10bae28f57e9c99cf2aed8d0313ba627a8`. The source remained available after copying. Canonical destination is `docs/OM6-N44-I00/evidence/`; all source regular files were copied without content transformation. Original manifests are retained unchanged. A relocation-aware `CANONICAL-SHA256SUMS` is supplied separately.

The frozen baseline source export is preserved in full as `evidence/baseline/`, with exact commit and tree files and historical qualification logs. It is not duplicated elsewhere in production source. The only omitted source entry was `baseline/node_modules`, an external symlink to canonical `node_modules`; no target dependency files were copied.

## Source-to-destination inventory

| Source item | Canonical destination | Treatment |
|---|---|---|
| `STOP-REPORT.md`, `REVIEW-PACKAGE.md` | `evidence/` same names | Original bytes retained; initial stop is superseded by review package and later supplements |
| `PERSISTENCE-SCOPE-SUPPLEMENT.md`, `SUPPLEMENT-PERSISTENCE-VECTORS.mjs`, `persistence-vectors.json`, `SUPPLEMENT-SCOPE-EXPERIMENT.mjs`, `scope-experiment.json`, `preservation-verification.txt` | `evidence/` same names | Original bytes retained |
| `SUPPLEMENT-SHA256SUMS`, `SHA256SUMS` | `evidence/` same names | Original manifests retained unchanged |
| `PERSISTENCE-SCOPE-SUPPLEMENT-R1.md`, all `R1/evidence/*`, `SUPPLEMENT-R1-SHA256SUMS` | `evidence/` same relative paths | Original bytes retained; historical R1 retained with R2 supersession |
| `PERSISTENCE-SCOPE-SUPPLEMENT-R2.md`, all `R2/evidence/*`, `SUPPLEMENT-R2-SHA256SUMS` | `evidence/` same relative paths | Original bytes retained; accepted reconciliation and evidence |
| `baseline/` regular files, including source export, provenance, environment and fixtures | `evidence/baseline/` same relative paths | Retained byte-for-byte as frozen source provenance and baseline evidence |
| `baseline-test.log`, `baseline-types.log`, `baseline-lint.log`, `baseline-build.log` | `evidence/` same names | Historical baseline outputs retained |
| Original `baseline/node_modules` symlink | No destination | Excluded: external installed dependency directory link; not source evidence and unsafe to carry as dependency custody |
| All source directories and regular files not listed individually above | `evidence/` same relative paths | Complete inventory is represented by all original manifests and `CANONICAL-SHA256SUMS` |

No other exclusions were made. The historical original manifests use their original relative path conventions and remain byte-identical. The canonical manifest uses paths relative to this checkpoint and is regenerated after adding each new qualification record.

## Canonical permissions and production source

Before integration, canonical repository identity matched branch `main`, commit `375c1979a2f98a26d7dfd76c1152ad9f55930ead`, tree `60d9d2961831fe507f01dd2d2a8eb09d5717de1e`, with clean index and worktree. Integration adds documentation/evidence only; no tracked production source, dependency manifest, lockfile, plugin configuration, or test file is changed. At checkpoint inspection, `/tmp` (including the investigative source) was mounted read-only, the canonical repository was mounted read-write under the workspace write policy, and JoelOS was mounted read-only. This differs from the historical R2 mount observation, which recorded canonical read-only and `/tmp` read-write; this session’s observed state is authoritative for this integration. JoelOS matched branch `main`, commit `c0e4aa5ec0972eca0be83ede85a8edba52bc58c7` and tree `10c6e359a4c94b4aa2e31a96f2149880500b2b22`; its pre-existing unrelated changes remain untouched. JoelOS is read-only for this assignment.

## JoelOS documentary follow-up

No JoelOS edit is included. The governing operations master, roadmap master, controlled-modernization document, and Zotero custody manifest require a separately controlled documentary integration of the I00-A/I00-B `PASS_BOUNDED` acceptance, D1–D14/Q-B01–Q-B04, canonical repository custody location, D9 outstanding dependencies, and continuing I00/E01–E04/I01–I11 boundaries. Update the applicable OM-6/N4.4 checkpoint entries and custody manifest digest/path only after this candidate is reviewed and published. Preserve JoelOS's current unrelated worktree state during that separate operation.

## Outstanding qualifications

- Corrected I00-C/D disposition is recommended `PASS_BOUNDED`, subject to integrated operator acceptance and the explicit host/storage limitations in the candidate.
- D9 is specified as a numerical candidate in the consolidated I00-C/D record; implementation-boundary and actual-storage qualification remain downstream obligations.
- E01–E04 remain open and implementation-dependent.
- I00 remains open pending integrated review and explicit operator acceptance. I00-C/I00-D source-backed prerequisite qualification was performed under this authorization; implementation qualification remains future work.
- I01–I11, N4.5, N5, and N6 remain outside this authorization.
- Historical v2 corpus behavior, protected-storage retirement, supported platform identity providers, host behavior, and integrated composed qualification still require their assigned downstream work.
- Fresh checkpoint qualification commands and results are recorded in `qualification/FRESH-QUALIFICATION.md`.
