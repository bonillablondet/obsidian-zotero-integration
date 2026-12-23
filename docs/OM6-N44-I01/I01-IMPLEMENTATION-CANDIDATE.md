# OM6-N44-I01 — Implementation Qualification Candidate

**Status:** implementation candidate; I01 remains open for independent review and operator acceptance. **Date:** 2026-12-22.

## Repository and authority verification

- Zotero Integration: `origin` is `git@github.com:bonillablondet/obsidian-zotero-integration.git`; branch `main`; starting commit `246e15879ec50e357aca7969769e1c4dbfbfb842`; starting tree `2c45f98b1bcc9471069c3c72e3f7b82ab6e3d7b6`. It was clean before implementation. No dependency was installed or upgraded.
- JoelOS: `origin` is `git@github.com:bonillablondet/joelos.git`; branch `main`; commit `52cb08c398a9373340ccdeca59a4540abd8a4344`; tree `568631a99b64fa9a34783b7aa23b2426ce76f8cc`. Its pre-existing working-tree changes were observed and preserved.
- I00: `docs/OM6-N44-I00/CANONICAL-SHA256SUMS` still has SHA-256 `9d085e851661016ff75892cb24e6c0e5f16a2f4eabb647f0ea7b34110ce053c5`; all files named by that manifest verified at the end of this work. No I00 file was modified.
- The governing set consulted was the JoelOS Knowledge Architecture, Obsidian Modernization roadmap and Controlled Modernization operations record; plugin authorities N4.4.1, N4.4.2/upstream inventory, N4.4.2c, N4.4.3, N4.4.4, N4.4.5, N4.4.6-R1 and custody; I00-C/D corrected candidate, R1/R2, and accepted D1–D14. I01 records are D01–D06, D14–D15, D33, C02/C03, E03 and the E04 policy precursor. No accepted decision was reopened.

## Implemented behavior

`src/reconciliation/policy.ts` defines versioned configuration, stable opaque profile/root/association identities, one global asset root, per-profile destination and import policy, shared discovery roots, monotonic policy/discovery revisions, and operational discovery budgets. Validation requires exact schema fields, canonical vault-relative paths, safe integer budgets inside the R2 ceilings, unique root/association identities, current profile-to-root associations and a valid enabled default. Unsupported saved schemas are retained unchanged and return explicit validation failure.

Canonical JSON uses UTF-8 JSON and ECMAScript UTF-16 code-unit object-key ordering, safe integers only, no Unicode rewriting and rejection of unpaired surrogates. Regression vectors cover supplementary-plane versus BMP keys, nested keys, unpaired surrogates, safe-integer bounds and the accepted I00 material digest. The policy/discovery digest functions use the accepted product domains. A policy digest is withheld until runtime-derived protected storage has complete physical identity evidence. Display-name rename preserves profile identity and material policy digest; destination, lifecycle, import-policy and budget changes advance the relevant semantic revisions.

The settings load boundary migrates the actual legacy settings shape. It persists the versioned representation once through the mocked `loadData`/`saveData` boundary in product code. The default profile is established with a stable ID. `noteImportFolder` stays in the original settings object and is not guessed to be a reference-note destination. Legacy export formats are retained in full, assigned deterministic IDs, and represented as disabled candidates with diagnostics until their mappings are explicitly resolved. Unknown keys, malformed export-format collections and invalid original values remain inspectable. Repeated migration preserves IDs. No note, template, attachment or journal API is called by migration.

`main.ts` exposes the policy snapshot entry point and derives protected logical paths from Obsidian’s runtime `vault.configDir` and plugin manifest directory. Missing or unsupported physical evidence blocks an authoritative policy snapshot. Saving a versioned config rejects invalid schemas explicitly. Existing legacy import commands and writing behavior are unchanged.

`src/reconciliation/sharedDiscovery.ts` implements one cross-profile discovery pass through an explicit bounded streaming provider interface. The legacy pre-materialized `getAllLoadedFiles()` interface is reported as unsupported acquisition and is never claimed to be bounded. Authoritative Markdown observation requires provider-reported size, provider-enforced bounded reads, actual encoded byte agreement, and explicit regular-file link-count evidence. Directory link counts are not treated as regular-file hard-link ambiguity; directory physical chains remain fully qualified. Each retained entry binds path, kind, byte count, content SHA-256, citekey/URI evidence, physical chain, applicable link-count evidence and root memberships; Markdown content is discarded after inspection. A bounded physical-object index replaces per-entry full scans. Every entry chain must continue the qualified physical chain of each associated root, including common-prefix identity continuity. Repeated paths validate type, physical evidence, link-count evidence, size and material identity/content digest before deduplication. Without provider-equivalent material evidence, repeated Markdown observations are bounded-read and compared. Root and aggregate digests bind deterministic entry sets, completeness, identity conflicts and governing revisions. Incidental observation time/elapsed metadata is outside root material evidence. State accounting includes entry rows, all entry kinds, serialized physical/index/root-membership state and the final encoded observation. Incomplete enumeration, unsupported physical evidence, aliases, missing regular-file hard-link evidence, inaccessible entries, budget exhaustion, unsafe paths, identity conflicts and stale revisions prevent absence. Logical and physical completeness are exposed separately.

Identity resolution requires a mandatory current policy/discovery binding and both citekey and Zotero URI. A match on either identifier cannot override contradictory evidence from the other; malformed identity evidence and partial/missing identifiers return conflict. Stale bindings return incomplete before identity resolution.

Profile disablement, deletion, rename and destination replacement retain old association/root records. Shared roots remain one root with multiple associations. Equal path duplicates and NFC/case ambiguity are rejected. Bounded profile destination overlaps are represented for downstream unique-ownership resolution. Asset/reference and user/protected logical overlap checks are enforced. Retirement requires complete matching observation, current revisions, an explicit consequence digest and an unforgeable transaction-dependency evidence boundary; I01 has no issuer for that downstream evidence, so retirement is refused.

## Scope and physical boundary

Physical evidence uses the R2 component-chain type and is included in discovery digests. Validation checks no-follow ordered chains, directory intermediates, terminal identity, requested logical path binding, compatible shared prefixes, containment and protected-storage separation. Physical object equivalence is not treated as path continuity. Root aliases without object-to-entry mapping and hard-link ownership ambiguity remain unsafe. This does not claim physical qualification from Obsidian’s loaded-file list. The current runtime has no qualified provider for those facts; the main entry point therefore remains blocked for authoritative persistence use. The shared adapter is synthetic-tested and has no active legacy writer caller.

The retirement token boundary intentionally cannot be satisfied within I01. I03/I09 composition must issue authoritative transaction-dependency evidence and qualify retirement before it can proceed. No journal, admission, publication, persistence, note migration or writer cutover was added.

## Changed paths

- `src/main.ts`
- `src/types.ts`
- `src/reconciliation/discovery.ts`
- `src/reconciliation/policy.ts`
- `src/reconciliation/sharedDiscovery.ts`
- `src/reconciliation/tests/policy.test.ts`
- `docs/OM6-N44-I01/I01-IMPLEMENTATION-CANDIDATE.md`
- `docs/OM6-N44-I01/SHA256SUMS`

## Qualification

Environment: Node `v26.15.0`, npm `12.0.2`, Linux x86_64 (`7.3.8-arch1-1`), existing local dependencies. No actual Obsidian host, Zotero instance, production settings or vault was accessed.

| Command | Result |
|---|---|
| `npm run test -- --runInBand` | 8 suites: 7 passed, 1 failed. 177 tests: 176 passed, 1 failed. The sole failure is the inherited `src/bbt/tests/template.env.test.ts:292` “sanely handles new lines” missing-blank-line assertion, matching accepted I00 baseline behavior. All 21 I01 synthetic policy/discovery tests passed. |
| `npm run check-types` | Pass, exit 0. |
| `npm run lint` | Pass, exit 0, no warnings. |
| `npm run build` | Pass, exit 0. Generated ignored `main.js` bundle SHA-256: `e872c4dfe4952a52d4931026434dd16b2257082ea9f2f682420833c870aece08`. This artifact digest is recorded here only; the canonical tracked source/evidence manifest does not depend on the ignored bundle. |

The baseline I00 record had 7 suites and 156 tests (155 pass, the same one failure). I01 adds one 21-test suite; no new failures appeared. Existing expected error/warning logs from negative BBT and queue tests are emitted while their suites pass.

## Remaining limitations and downstream obligations

- The native Settings experience is not implemented; that belongs to I08. I01 only preserves compatibility and exposes typed policy/snapshot boundaries.
- The current Obsidian adapter cannot provide qualified no-follow physical component chains, complete directory enumeration semantics, mount/alias continuity or hard-link ownership. Such evidence is typed and required; no successful physical qualification is claimed.
- Root alias enumeration cannot be deduplicated without a qualified object-to-entry map and therefore refuses. Transaction dependency composition cannot authorize retirement.
- I03/I06/I09 still own composed persistence, transaction admission, recovery binding and E04. I01 does not discharge E03/E04 as system obligations.
- Qualification was synthetic. No actual-host claim is made. I02–I11 were not initiated.

## Evidence and disposition

Tracked source and candidate checksums are listed in `SHA256SUMS`; that manifest contains no ignored build artifact and can be checked after a clean checkout. Accepted I00 checksum and integrity result are recorded above. The implementation is presented as a **PASS_BOUNDED candidate for independent review**, with the stated provider and composition gates. I01 remains **OPEN** until independent review and operator acceptance.

Proposed commit message: `feat: add versioned policy migration and shared discovery foundation`
