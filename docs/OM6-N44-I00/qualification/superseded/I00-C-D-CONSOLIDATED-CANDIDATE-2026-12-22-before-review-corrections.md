# OM6-N44-I00-C/D — Consolidated prerequisite qualification candidate

**Status:** integrated review candidate; I00 remains open. This record does not authorize I01–I11, change accepted decisions, or claim production implementation or actual-host behavior. Date: 2026-12-22.

## 1. Baseline and authority custody

The canonical Zotero workspace is `/workspace/obsidian-zotero-integration`, remote `origin git@github.com:bonillablondet/obsidian-zotero-integration.git`, branch `main`, commit `a0c3b8e4660e3029bb89993682ed8dfd94c4938b`. Its initial index and worktree were clean. JoelOS is `/home/joel/G-Drive/JoelOS`, remote `origin git@github.com:bonillablondet/joelos.git`, branch `main`, commit `d426fcfb1088ed2d48f96e0bcfd4cea7ab6425b2`, tree `7e09fc27109505059437ef6400f85aeb93dddb90`. Its pre-existing changes were inventoried and left untouched; JoelOS is read-only.

The pinned canonical checkpoint manifest hashes to `581ec133aaac477e281bc7c676d8f37762d9f81691746543a2330478ef6156e7`; its R2 evidence manifest hashes to `965ed4abf20551f26a3af158361e9a10bae28f57e9c99cf2aed8d0313ba627a8`. The original checkpoint manifest and every accepted evidence manifest/file remain byte-for-byte preserved. The live GitHub remote identity could not be independently queried: local SSH rejected `/etc/ssh/ssh_config.d/20-systemd-ssh-proxy.conf`. The pinned local repository identity is verified; no remote substitution was made.

Governing authorities recovered from the frozen evidence are the eight accepted architecture records: N4.4 acceptance/custody; N4.4.1 native import; N4.4.2 configuration/compatibility and upstream inventory; N4.4.2c asset scope; N4.4.3 rendering/templates; N4.4.4 Explorer; N4.4.5 feedback/recovery; and N4.4.6-R1 integration campaign. Also controlling are accepted I00-A/I00-B `PASS_BOUNDED`, D1–D14, Q-B01–Q-B04, R2 persistence/scope supplement, N4.2 identity/fingerprint invariants, and N4.3 admission/persistence/recovery invariants. JoelOS Knowledge Architecture, Obsidian Modernization roadmap, Controlled Modernization operations record and current masters were located and read in their pinned read-only checkout. No JoelOS record was changed.

## 2. Disposition summary

| Prerequisite | Result | Reason / qualification |
|---|---|---|
| R01 execution and resource bounds | PASS_BOUNDED candidate | Same-thread execution is prohibited for native rendering. A dedicated terminable worker is a normative requirement; a local Node worker interruption probe demonstrates the isolation primitive, while actual Obsidian renderer worker/bundle behavior remains N4.5. |
| R02 asset identity and lineage | Candidate contract complete | Exact source bytes remain authoritative; derived bytes cannot replace them. See §3. |
| D9 journal/storage limits | Candidate contract complete | Exact encoded-byte accounting and admission points specified in §4. Operational values are proposed safety ceilings, not host/storage-capacity claims. |
| R04a material snapshot | Candidate contract complete | Canonical schema/domain/dependency rules in §5. |
| R03 opaque references/finalization | Candidate contract complete | Types, occurrence accounting, resolution and refusal rules in §6. |
| R04b materiality/review | Candidate contract complete | Binding/invalidation rules in §7. |
| R05 structural rendering | Bounded source/fixture contract; host qualification open | Nunjucks source and existing regex marker handling inspected. No safe YAML parser-context inserter exists in baseline source. Exact byte-preserving rules and vectors are normative candidates (§8). |
| I00-D picker | Source-backed interface contract complete; host qualification open | Existing CAYW wire request and lossy wrappers inspected. Preserve CAYW; wrapper ambiguity is represented explicitly (§9). |
| Integrated composition | PASS_BOUNDED candidate | Contract chain and resource caps compose; worker enforcement and actual filesystem/host behavior remain implementation/N4.5 qualification obligations. See §10. |

## 3. R02 — asset identity and lineage

An authoritative source asset is identified by the exact owning Zotero attachment identity plus attachment role and the exact fetched byte sequence. `sourceAssetDigest = SHA-256(authoritativeSourceBytes)` is calculated before any transformation. Retrieval records include source item identity, attachment key, declared and observed MIME/format, byte length, digest, retrieval outcome, and the source adapter/version. A claimed digest that does not equal the observed bytes is a refusal; inaccessible or missing required bytes are typed failures, never empty bytes.

Every derived representation carries `{sourceAssetDigest, transformId, transformVersion, inputDigest, outputDigest, outputLength, outcome}`. OCR text, thumbnails, converted images and extracted text have distinct product-level digest domains and never satisfy an authoritative-original-byte requirement. A transform must be deterministic for a fixed input/version/configuration or record its nondeterministic inputs and output digest as material snapshot inputs. Transform failure never overwrites or substitutes the authoritative source.

Candidate publication bytes are separately hashed and bound to the finalized effect. Exact identity mapping is `source attachment identity → authoritative bytes/digest → zero or more versioned derived outputs → candidate output digest/length → finalized effect → persisted path/reference and post-write digest`. Byte-equivalent reuse remains limited to the accepted current authorized scope; it does not merge annotation identities. Before persistence, source digest and candidate digest are rechecked. After publication, observed persisted bytes must match the intended digest; mismatch is unresolved recovery, not success. If authoritative bytes change between preparation and admission, invalidate candidate/review and repeat observation/preparation. If they disappear or become inaccessible, refuse affected required effects. Never silently source publication bytes from OCR or another derivative.

Baseline source inspection: `src/bbt/extractAnnotations.ts`, `src/bbt/export.ts`, and `src/bbt/helpers.ts`; accepted identity/fingerprint requirements: frozen N4.4.3 §§1, 8.3 and N4.2. Actual Zotero attachment behavior remains N4.5.

### R01 execution and resource contract

Native template evaluation MUST run in a dedicated worker that can be terminated by its coordinator. No Nunjucks render, helper, parser or extraction transform may execute on the Obsidian UI thread. A cooperative timer is advisory only. The coordinator owns an absolute wall deadline and terminates the worker at deadline/cancellation; pending host I/O is never delegated to an uninterruptible renderer worker. Workers receive only immutable serialized snapshot/input bytes and return bounded serialized output. No Obsidian globals, vault handles, network, filesystem or process APIs cross the boundary. Dynamic includes are prohibited; every static include is pre-resolved, hashed and counted before worker start.

Candidate native ceilings: source/material bytes 1 MiB; template/include bytes 1 MiB total and 64 files; include depth 16; static dependency edges 256; render output 4 MiB; helper invocations 100,000; recursion depth 32; transform output 16 MiB per representation; extraction output 16 MiB per operation unless D9’s lower aggregate asset cap applies; worker deadline 5 seconds default, configurable 100–60,000 ms but absolute 60 seconds; serialized worker input 8 MiB and output 4 MiB; worker memory 128 MiB old-generation heap, 32 MiB young generation, 16 MiB stack, with fixed product ceilings not user-expandable. Every counter increments before allocation/retention; exceedance terminates worker, discards partial output and returns typed `budget_exceeded`/`cancelled`. No truncation is allowed. D9’s 16 MiB asset and 64 MiB operation asset ceilings still apply to extraction/publication bytes; worker output caps do not increase them.

Source-backed: current `renderTemplate` calls Nunjucks `renderString` in the plugin process; its Promise callback and same-thread elapsed checks cannot interrupt synchronous evaluation. The standalone Node probe is recorded in evidence JSON: a dedicated `node:worker_threads` worker running an infinite synchronous loop was terminated in 1 ms on Node v26.15.0 with exit code 1 and 16 MiB old-generation limit. This demonstrates a local isolation primitive only. It does not prove Web Worker availability, termination latency, worker memory enforcement, bundling, or Obsidian host compatibility. These are explicit N4.5 actual-host qualification obligations. I05 must implement the worker boundary and fail closed if unavailable; falling back to same-thread rendering is prohibited. This bounded qualification is sufficient to fix the contract, not to claim its implementation.

## 4. D9 — durable payload and storage bounds

All caps below apply to exact serialized UTF-8 bytes, not JavaScript string length. Measure after canonical serialization and before admission. Base64 expansion for `n` bytes is `4 × ceil(n/3)` bytes before JSON quoting; JSON escaping is measured from actual canonical bytes and is not approximated. Each record’s complete envelope, repeated binding objects, checksums, newline and encoding are included. Raw assets are counted once per distinct staged/published payload; every repeated journal representation is counted again.

Candidate absolute ceilings per managed operation:

| Quantity | Ceiling | Admission measurement |
|---|---:|---|
| One authoritative source asset | 16 MiB | Actual no-follow read bytes and verified digest before transform |
| One derived representation | 16 MiB | Actual output bytes before retaining/publishing |
| One note/material input | 1 MiB | Exact UTF-8 bytes, before template evaluation |
| Rendered/finalized note | 4 MiB | Exact final candidate bytes after R03 finalization |
| Distinct assets in one operation | 64 MiB aggregate | Sum actual distinct candidate/staging bytes; reuse contributes zero new bytes |
| Canonical durable intent payload | 32 MiB | Complete canonical bytes, including embedded R2 policy/discovery/observation, effects and encoded asset payloads |
| One journal record including envelope | 40 MiB | Complete encoded record bytes including base64/JSON/newline |
| Operation-private staging + recovery peak | 192 MiB | Reservation covers simultaneous stage, intent, journal and recovery copies before first write |
| Retained unresolved recovery evidence per vault | 1 GiB | Inventory all retained unresolved evidence before admitting another operation |
| Total journal/recovery input per recovery pass | 256 MiB | Count bytes before each read; refuse and preserve evidence if exceeded |

Operational settings may lower these ceilings but cannot raise them. The initial operational default is 8 MiB per asset, 32 MiB aggregate assets, 512 KiB note/material input, 2 MiB finalized note, 16 MiB durable intent, and 96 MiB private peak. Invalid, absent, non-integer or out-of-range settings refuse managed mutation; they do not silently reset to defaults. A deployment may select different lower budgets only through a versioned policy snapshot.

Admission sequence is mandatory: (1) establish source/transform/output byte counts and hashes; (2) finalize references and exact bytes; (3) construct complete canonical intent and measure its actual encoded size; (4) calculate peak using exact bytes of every private copy plus journal/envelope overhead and filesystem allocation rounding; (5) verify configured and absolute limits and reserve/check capacity for peak plus a 25% filesystem metadata/rounding margin; (6) only then permit durable intent. If reliable capacity reservation is unavailable, capacity cannot be established, or free space changes before staging, refuse before intent. The 25% margin is not a hard guarantee against unrelated writers or device failure. A failed/partial journal write remains recoverable evidence and is never automatically deleted. Recovery reads are capped before allocation; oversize/unknown records are preserved and flagged for operator recovery.

Candidate size formulas are accounting rules, not substitutes for measurement: `base64(n)=4 ceil(n/3)`; `recordBytes = UTF8(canonicalJSON(record)) + LF`; `operationPeak = distinct staged source/derived/final payload bytes + exact intent bytes + exact record bytes + recovery copy bytes + measured allocation margin`. Repeated source/effect/policy fields embedded by the accepted R2 intent are charged each time they occur. No compression benefit is assumed. Journal v2 historical records retain their accepted interpretation and are bounded by the recovery-read cap; an oversized historical record is preserved and makes recovery unresolved, never truncated or reinterpreted.

Contract correction is limited to resolving R2 §8’s explicit D9 open numbers with the ceilings/defaults and measurement order above. It does not alter journal v3 schemas/domains, v2 interpretation, no-effect behavior, retention policy, or recovery semantics. These numerical candidates need implementation-boundary vectors in I02/I03/I09; no storage provider or actual host has been qualified here.

## 5. R04a — canonical material-input snapshot

Canonical bytes are UTF-8 JSON without BOM, followed by no implicit newline for the digest input. Reject duplicate decoded keys, invalid UTF-8, unpaired surrogates, unsafe integers, negative zero, unknown schema fields and noncanonical input. Object keys sort by Unicode scalar value; arrays have specified stable order; strings are not Unicode-normalized. Digests are lowercase SHA-256 hex over `UTF8(domain-with-final-LF || canonicalJSON(value))`.

```ts
MaterialSnapshot = {
  schema: 'material.v1',
  source: { itemKey: string, libraryId: string, uri: string,
    sourceDigest: Sha256, sourceAdapter: { id: string, version: string } },
  dependencies: Array<{ role: 'template'|'helper'|'asset'|'extraction'|'configuration',
    id: string, version: string, digest: Sha256, byteLength: UInt64 }>,
  context: { locale: string, timezone: string, clock: null|RFC3339Millis,
    extractionPolicyDigest: Sha256, configurationDigest: Sha256 },
  normalization: { id: string, version: string },
  digest: Sha256
}
```

The snapshot covers all values that can change candidate content, membership, identity, asset effects, collision outcomes or scope: exact material source data; template bytes and transitive include/import dependencies; helper implementation/version; authoritative and derived asset digests; extraction/OCR tool identity/version/options/output; locale/timezone/clock where exposed to helpers; validated settings/profile/template configuration; and normalization schema/version. Dependencies sort by `(role,id,version,digest)`. Duplicate identities with different digests refuse. Helpers permitted in candidate rendering are pure, bounded, deterministic functions over explicit snapshot values. File/network/process access, ambient time/randomness, mutation, dynamic include resolution and undeclared global state are prohibited. Existing Nunjucks helpers that mutate via `setAttribute`, access host globals, or read dynamic Obsidian files are not implicitly permitted by this contract.

Incidental execution metadata (PID, UI window, elapsed time, queue token, log text) is excluded unless it changes candidate output or effects. Missing required source/dependency, unsupported transform/helper, unresolved locale/timezone, or an ambient dependency that cannot be captured causes refusal. A digest mismatch or any material dependency change invalidates preparation, render, finalization, review, admission and intent; reprepare from the changed source.

## 6. R03 — opaque references and finalization

Use an in-memory candidate reference with an unguessable operation nonce and monotonically assigned occurrence identifier. Its canonical identity tuple is `(operationId, nonce, occurrenceId, sourceAnnotationIdentity, assetRole, sourceAssetDigest, candidateAssetDigest, candidatePathId)`. Serialized presentation is `zref1.` plus unpadded base64url of canonical JSON; parser accepts only canonical encoding and exact schema. It is a presentation token, not a path or capability. It grants no filesystem access or publication authority. Scope, policy, source and candidate digest bindings are checked against the active operation registry.

Every occurrence is recorded when emitted by the render adapter, including template output location and exact token bytes. Occurrences are not inferred by searching arbitrary prose after rendering. Finalization scans the complete rendered bytes and requires each issued token to occur exactly once in an allowed Markdown link-target position or in an explicit engine-owned structured field; zero occurrences mean omission, more than one means duplicate, and token-like unknown/altered/foreign-nonce values refuse. Omission is allowed only for optional presentation and removes its corresponding publication effect. Required presentation omission refuses. Repeated use requires separately issued occurrence IDs. Many occurrences may resolve to one verified same-scope asset; effect cardinality is by unique finalized publication effect, not token count.

Finalized candidate is immutable `{materialDigest, renderedDigest, finalizedBytesDigest, finalizedByteLength, references[], effects[]}`. Finalization resolves only registered references, verifies exact candidate digests and permitted destinations, and derives the complete effect set. It must not write files, mutate vault/configuration, create permanent assets, call Zotero, or modify existing notes. Unknown, duplicate, malformed, unresolved, out-of-scope, digest-mismatched, or malformed destination references refuse the whole affected candidate. Fresh N4.3 admission subsequently reobserves destination state and binds the finalized effects into R2 plan/admission/intent; finalization itself is not admission.

## 7. R04b — finalized materiality and review binding

Review binding is `H(materialSnapshotDigest, renderedDigest, finalizedBytesDigest, finalizedEffectDigest, declaredEffectDigest, presentationDigest, operatorAuthorization, freshAdmissionDigest, durableIntentDigest)` using separate versioned domain suffixes for each aggregate. Review displays the exact finalized bytes and every effect (note create/append/no-op, asset create/reuse, digest, destination, precondition and recovery consequence). Authorization is single-use and bound to those exact digests and the selected operation. Admission must be fresh after review where the accepted coordinator requires it; durable intent embeds exact scope, plan, admission and effects under the accepted R2 contract.

Any source, template/helper, material setting, extraction result, asset byte, rendered byte, finalization outcome, effect set, destination/preimage, scope or budget change invalidates review and authorization. Fresh physical observation, collision/preimage change or admission digest change requires replan and renewed review/authorization. A UI-only layout change that leaves the presentation digest unchanged does not invalidate. A changed presentation digest does. No review action can itself persist or authorize effects omitted from the displayed candidate. I05 qualifies renderer-side frozen binding; I06 qualifies actual finalized payload/effect binding; I09 demonstrates their composition with fresh admission and durable intent. This does not move R04b ownership solely to I05.

## 8. R05 — structural rendering and identity insertion

Baseline `src/bbt/template.env.ts` constructs one Nunjucks `Environment` with `autoescape:false`, a dynamic Obsidian Markdown loader, mutable `setAttribute`, custom filters and a `PersistExtension`; `renderTemplate` delegates to `renderString` and resolves a Promise after callback. This establishes same-thread behavior and dynamic dependency surfaces. `src/bbt/template.helpers.ts` uses regex for legacy annotation boundaries and returns trimmed extracted content; this is not a structural parser and cannot qualify identity insertion.

The native candidate uses one parsed Markdown/YAML document model with byte-offset spans into original UTF-8 bytes. Recognize frontmatter only when the document begins with the exact accepted delimiter line; require one closing delimiter; reject invalid UTF-8, duplicate mapping keys, aliases/merge ambiguity, duplicate identity fields, malformed YAML, or parser spans that cannot map to original byte offsets. The single `{% annotations %}` slot must be a top-level template token in ordinary Markdown text, outside frontmatter, fenced/indented code, inline code, HTML comments, links and raw HTML. Exactly one is required for initial create; zero or multiple refuse. The token must not be generated by an include or appear inside an annotation/citation template. Any literal reserved engine token prefix from source/template content is escaped in the appropriate context or rejected; it is never interpreted as an issued reference.

Identity insertion targets only the permitted frontmatter mapping body and inserts exact engine-owned key/value lines at one proven byte boundary. Existing correct values remain byte-identical. Missing fields are inserted without reserializing other YAML bytes; conflicts, duplicate keys, ambiguous flow-style structures or unavailable safe insertion spans refuse. Append operations never touch frontmatter. Unrelated raw YAML and Markdown bytes must compare equal before/after excluding the explicitly inserted identity lines and engine-owned annotation insertion range. No whole-document YAML serialization, normalization, repair or newline conversion is allowed.

Required synthetic vectors: plain frontmatter with comments/CRLF and Unicode preservation; no-frontmatter create; one valid slot; slot inside frontmatter/fence/comment/inline code/raw HTML; missing/duplicate slot; malformed/unclosed frontmatter; duplicate/conflicting identity keys; flow YAML with missing identity; token-like user text; reserved reference prefix in template/source; exact references repeated or altered; unrelated bytes containing unusual spacing and mixed line endings. Expected outcomes are exact byte equality outside authorized spans or refusal with zero effects. These are qualification vectors to add/run in I05/I09; this candidate does not claim they ran against production code. Obsidian parser/editor behavior remains N4.5.

## 9. I00-D picker contract

Preserve BBT CAYW picker/search and the existing single-library boundary. The source request is GET `127.0.0.1:<configured port>/better-bibtex/cayw?format=translate&translator=36a3b0b5-bad0-4a04-b79b-441c7cef77db&exportNotes=false`. `getCAYWJSON` parses JSON then returns `items || []`; `getCiteKeys` maps `citekey` or `citationKey` plus optional `libraryID` and catches all failures as `[]`. This wrapper cannot distinguish successful empty selection, cancellation, malformed response and transport/retrieval failure. Source inspection does not justify collapsing those outcomes.

Native adapter result is a tagged union: `selected {items:[{citekey,libraryId?,itemKey?}], rawResponseDigest}`; `empty {evidence}`; `cancelled {evidence}`; `unavailable {reason}`; `failed {phase,code}`; `malformed {responseDigest,reason}`; `incomplete {expected?,received?,reason}`. Selected requires nonempty items, nonempty opaque citekey strings, no duplicate `(libraryId,citekey)` identities, supported single library, and preservation of stable picker order. Empty/cancelled can be emitted only when the underlying BBT interface provides affirmative evidence for that state. Existing `null`, empty wrapper result, thrown request, parse failure or missing `items` maps to failed/malformed/incomplete as evidence permits, never quiet cancellation. Multiple items are preserved where selected; no replacement library selector is introduced. Each selection is resolved by the authoritative native retrieval adapter to exact Zotero item identity before native import preparation; citekey alone is not an authorization or source-completeness proof. No import starts on picker open, and Explorer does not interpose on the ordinary picker.

Demonstrated: source request shape, queue use, response parsing, citekey mapping, current null/empty conflation. Synthetic result cases are specified above but no actual Zotero/Obsidian host was contacted. Host cancellation semantics, response schema versions and retrieval completeness remain N4.5.

## 10. Integrated consistency and traceability

Composition order: picker tagged result → exact item resolution → authoritative source/asset retrieval → R04a snapshot → isolated bounded renderer → R03 finalization → R04b exact review → fresh N4.3 physical observation/admission → measured durable intent → controlled persistence → evidence-preserving recovery. Each arrow passes immutable digests and exact bytes; no earlier stage grants later authority. R2 intent continues to bind policy, discovery, physical observation, plan effects and admission. Review binds the finalized effects but does not replace fresh admission. Persistence uses the exact finalized payload. Recovery interprets persisted intent rather than mutable settings.

No contradictory digest domain was found in the proposed chain; implementation must add separate domains without changing accepted `zotero-source-v1`, journal v2 or R2 v3 domains. D9 limits align with material/output limits by measuring actual encoded size after finalization and before intent. R02 prevents derivative substitution. R04a captures dynamic template/helper/extraction/time inputs. R03 separates presentation references from executable effects. R04b places actual payload/effect qualification at I05 and I06 respectively. Picker ambiguity is explicit and cannot become an empty successful import. Remaining unqualified assumptions are actual Obsidian worker capability, actual filesystem/storage/provider behavior and BBT host response semantics; these remain N4.5/implementation qualifications, not claimed results here.

| Contract | Implementation owner(s) | Component qualification | Composition qualification |
|---|---|---|---|
| R01 budgets, cancellation, isolation | I04 extraction; I05 renderer; I06 coordinator/admission | I04/I05 bounded adversarial budget, cleanup and isolation vectors | I09; I11 actual host |
| R02 authoritative bytes/lineage | I04 retrieval/preparation; I05 renderer; I06 asset effects | I04 transformation and digest vectors; I06 publication byte checks | I09 end-to-end source-to-persisted digest; I11 host |
| D9 encoded payload/peak/retention bounds | I02 journal; I03 persistence; I04/I05 outputs; I06 admission | I02 parser/record boundary; I03 peak/refusal/recovery vectors | I09 aggregate multi-effect and recovery bounds; I11 storage host |
| R04a material snapshot | I01 policy; I04 source; I05 renderer | I01/I04/I05 canonical digest and invalidation vectors | I09 dependency mutation/reprepare vectors |
| R03 opaque refs/finalization | I05 renderer; I06 finalized effects | I05 reference occurrence vectors; I06 no-write/finalization vectors | I09 malicious, omission, duplicate and effect-composition vectors |
| R04b review binding | I05 renderer-side frozen binding; I06 actual final payload/effect binding | I05 and I06 respective invalidation/review vectors | I09 fresh admission→authorization→intent binding |
| R05 parser/byte insertion | I05 | I05 parser-context, token and byte-preservation fixtures | I09 append/create plus persistence; I11 Obsidian host |
| Picker tagged result | I04 retrieval adapter; I07 orchestration/UI | I04 typed wire/result fixtures | I09 ordinary/Explorer routing and multi-item vectors; I11 BBT/Zotero host |

E01–E04 remain implementation obligations. I09 must qualify the composed synthetic system; I10 the post-cutover system; I11 actual host. This candidate discharges none of them.

## 11. Decisions and unresolved blocker

Delegated engineering choices recorded here: exact canonical `material.v1` shape and digest ordering; occurrence-specific `zref1` representation; exact D9 candidate sizes and measurement sequence; tagged picker result distinctions; byte-span structural insertion rules. These choices preserve accepted authority boundaries and make refusal explicit. Their operational values are candidate contracts for operator review, not measured universal host capacities.

The remaining R01 question is actual-host implementation capability, not missing contract: same-thread execution is prohibited and the worker contract is exact. A local Node worker terminates a synchronous infinite loop in 1 ms, but this does not demonstrate an Obsidian renderer worker or bundled template execution. I05 must implement with fail-closed behavior; N4.5 must qualify host worker creation, termination, memory/output bounds and cancellation. No host success is inferred. This is an explicit PASS_BOUNDED qualification, not a release claim.

## 12. Recommended disposition and inventory

Recommended disposition: **PASS_BOUNDED candidate for I00-C/D prerequisite specification, subject to operator acceptance and the explicit N4.5 worker-host qualification.** The source-backed same-thread hazard is addressed by a mandatory terminable-worker contract and a locally demonstrated Node interruption primitive; actual Obsidian worker execution is unqualified and must be demonstrated before release or activation. D9 capacities remain conservative contract ceilings, not claims of universal storage capacity. No production implementation behavior is claimed. I00 stays open until operator acceptance; I01–I11 remain unauthorized. No production source or behavior is changed.

Candidate inventory additions under `docs/OM6-N44-I00/qualification/`: this document, `I00-C-D-EVIDENCE.json`, and `I00-C-D-REGRESSION.md`. Original accepted evidence stays intact. Proposed commit message if accepted after blocker resolution: `docs: complete OM6 N4.4 I00 prerequisite qualification`.
