# OM6-N44-I00 Canonical Integration and Checkpoint

Status: canonical custody checkpoint for accepted bounded investigation. I00 remains open. E01–E04 remain implementation-dependent and open. I01–I11 remain unauthorized. Nothing in this directory is production implementation or a claim that an obligation is discharged.

## Accepted authority

The operator accepts I00-A and I00-B as `PASS_BOUNDED`, decisions D1–D14, and qualifications Q-B01–Q-B04. The full substantive investigative record and original bytes are retained in [`evidence/`](evidence/), including the initial stop report, review package, three supplements, four historical checksum manifests, executable aids, fixtures, baseline records, and historical measurements. R2 is the accepted persistence/scope reconciliation; R1 and earlier reports remain historical and are superseded where R2 says so.

The R2 manifest was verified before integration at SHA-256 `965ed4abf20551f26a3af158361e9a10bae28f57e9c99cf2aed8d0313ba627a8`. Original manifest files are unchanged. `CANONICAL-SHA256SUMS` is an additional relocation-aware inventory for every regular file in this directory except itself. It uses paths relative to this directory and includes this README and fresh qualification records. The historical baseline export has source commit `375c1979a2f98a26d7dfd76c1152ad9f55930ead` and tree `60d9d2961831fe507f01dd2d2a8eb09d5717de1e`; source provenance is also recorded in `evidence/baseline/source-commit.txt` and `source-tree.txt`.

## Contract consolidation

The complete accepted candidate schema and R2 reconciliation are preserved verbatim in [`evidence/PERSISTENCE-SCOPE-SUPPLEMENT-R2.md`](evidence/PERSISTENCE-SCOPE-SUPPLEMENT-R2.md). This specification incorporates D1–D14 and the R1 history. In particular:

- Journal v3 schemas and historical v2 interpretation belong to I02; composed generalized persistence belongs to I03; integrated qualification belongs to I09.
- Discovery capacity defaults and ceilings are the R2 values in section 5. They remain candidate bounds requiring downstream qualification.
- Historical v2 remains frozen and is interpreted only from its original evidence; no rewrite or migration is authorized.
- Discovery responsibility, retirement, protected-storage relationships, and scope/effects binding follow R2 sections 3–5.
- The corrected consolidated I00-C/D candidate specifies D9 encoded-storage caps, forward-only R04b bindings and canonical R04a serialization, and records R01–R05 and picker contracts. I00 remains open pending integrated acceptance.
- E01–E04 remain open. The accepted prerequisite specification is not completed production implementation.

Acceptance qualifications Q-B01–Q-B04, I00-A/I00-B dispositions, and decision traceability are documented in the checkpoint. I00-C/D source-backed qualification is recorded in `qualification/I00-C-D-CONSOLIDATED-CANDIDATE.md`; it does not discharge E01–E04 or authorize implementation increments.

## Reproduction from the canonical repository

Run from repository root. These are isolated engineering aids, not production validators:

```sh
node docs/OM6-N44-I00/evidence/SUPPLEMENT-PERSISTENCE-VECTORS.mjs
node docs/OM6-N44-I00/evidence/SUPPLEMENT-SCOPE-EXPERIMENT.mjs
node docs/OM6-N44-I00/evidence/R1/evidence/contract-reference.mjs
node docs/OM6-N44-I00/evidence/R1/evidence/discovery-bounds.mjs
node docs/OM6-N44-I00/evidence/R2/evidence/reconciliation-vectors.mjs
node docs/OM6-N44-I00/evidence/R2/evidence/capacity-experiment.mjs
```

The reference-vector scripts are deterministic and print their result JSON to stdout. The two discovery/capacity scripts create bounded synthetic filesystem fixtures under the OS temporary directory and clean them in `finally`; they do not access production data or the frozen export. Use fresh output paths under `qualification/` for new measurements. Historical JSON and logs under `evidence/` must not be overwritten.

The frozen baseline export is retained as unique provenance and reproducibility evidence, but its original `baseline/node_modules` symlink was excluded. For baseline requalification, create a fresh `git archive` of the recorded commit, provide the already available dependencies without installing/upgrading them, and run the exact scripts recorded in `evidence/baseline-*.log` and `evidence/REVIEW-PACKAGE.md`. Do not run build or mutating scripts inside this preserved export.

## Custody exclusions

`evidence/baseline/node_modules` was a symlink to `/workspace/obsidian-zotero-integration/node_modules`; it is excluded from canonical evidence as an external dependency link. No installed dependency files, credentials, private production data, disposable caches, or incidental build outputs were imported. Every original source regular file was copied byte-for-byte. See the checkpoint record for complete source-to-destination and exclusion inventories.
