# OM6-N44-I00-B-R2 — Final Persistence and Scope Contract Reconciliation

**Status:** candidate prerequisite specification for independent review. E01–E04 remain open implementation-dependent obligations. No production implementation, baseline rerun, canonical modification, publication, production data access, migration or recovery transaction was performed.

## 1. Disposition and authority

The three prior manifests verified at start and completion. `SUPPLEMENT-R1-SHA256SUMS` has the accepted SHA-256 `b2262db42621e76e65f82b239790cda5c5869f3ec94f5fd6b4401ba565559277`. Both frozen repositories still match the specified branch, commit and tree. Zotero remains clean; JoelOS retains the pre-existing worktree state recorded in R1. Canonical source/dependency and JoelOS mounts remain read-only; workspace `/tmp` is writable. No write probes were made. Baseline qualification was not repeated.

D1–D8 are carried forward without change. D9–D14 are accepted as operator decisions and applied below. N4.4.6-R1, D34 and the accepted N4.4 authorities were not changed or reopened. This candidate is not an authority publication.

## 2. D1–D14 traceability

| Decision | R2 disposition |
|---|---|
| D1 | Preserve deterministic exact schemas, canonical JSON bytes and product-level domain separation. R2 inventory below is the single candidate schema set. |
| D2 | Genuine no-effect outcomes create no journal; incomplete observation, failed preparation, cancellation after intent and unresolved recovery are not empty effects. |
| D3 | Bind logical policy, discovery responsibility, physical observation, planning, admission, and declared effects; persist recoverable historical representations directly. |
| D4 | Interpret v2 only from frozen historical source contract and recorded evidence. Current configuration does not fill historical gaps. |
| D5 | Identity-bearing discovery responsibility may retire only after fresh complete evidence, identity inventory/consequence presentation, no active destination or unresolved transaction dependency, and explicit digest-bound acknowledgment. No note/asset mutation. |
| D6 | Refuse only affected managed operations when hard-link aliasing prevents identity/ownership/mutation-boundary determination. |
| D7 | Apply role-specific storage relationships; derive configuration/plugin identity from runtime interfaces; no promise of external backup/sync behavior. |
| D8 | Configurable operational budgets remain inside the non-bypassable ceilings below; any exceeded applicable budget means incomplete discovery. |
| D9 | Journal payload and aggregate durable-storage limits are deferred to I00-C/I00-D. No number is accepted here. |
| D10 | Overlapping destinations are admissible only if identity resolution, chosen destination, discovery completeness and admission are unambiguous. No arbitrary precedence. |
| D11 | Runtime-derived config and plugin-private physical identity; plugin protects its own recovery integrity. Actual-host verification remains N4.5. |
| D12 | Configurable operational budgets bounded by immutable safety ceilings. Larger operational settings do not relax safety or completeness. |
| D13 | Cooperative deadline/cancellation only; no hard interruption claim. |
| D14 | Product-level stable domains and version separation; v2 behavior remains frozen and unchanged. |

## 3. Authoritative candidate schema inventory

R2 supersedes R1’s root tuple shorthand, flat association list, missing admission object, and R1 intent’s implicit admission digest. R1 `PhysicalIdentity = pid1:device:inode:mount` is superseded because it cannot express component-chain evidence. R1 `root.physicalIdentity` and `associations` are replaced by the structures below. R1 `profileDestinations` remain as policy facts, with their identities linked to discovery root objects. There is no second candidate definition in this package.

### 3.1 Canonical primitive rules

All persisted structures use UTF-8 JSON, no BOM, one JSON object per record followed by exactly LF. Parsing rejects malformed UTF-8, duplicate decoded object keys, unpaired surrogates, non-JSON tokens, trailing bytes, unsafe integers, negative zero, and any key/type/value violation. Canonical serialization sorts object keys by Unicode scalar value; strings must be valid scalar sequences and are emitted as JSON strings without Unicode normalization. Arrays retain specified semantic order. Integers are base-10 with no leading zeros; non-integers are prohibited. Canonical bytes must equal the parsed object’s canonical reserialization byte-for-byte. Digests are lowercase 64-character SHA-256 hex.

Digest input is `UTF8(domain || canonicalJSON(value))`; domains include their final LF separator. Stable product identifiers are those in R1 `contract-vectors.json`; version increments require a new domain suffix and explicit schema transition. No campaign identifier is persisted. Historical v2 digest inputs are unchanged.

### 3.2 Logical root and association records

```ts
Root = {
  rootId: StableOpaqueId,
  logicalPath: CanonicalVaultRelativePath,
  lifecycle: 'active'|'retained-former'|'retired',
  responsibility: 'required'|'withdrawn',
  associations: Association[],
  physical: PhysicalIdentityEvidence | null
}
Association = {
  associationId: StableOpaqueId,
  profileId: StableOpaqueId,
  role: 'destination'|'discovery',
  lifecycle: 'enabled'|'disabled'|'deleted'|'reconfigured'|'retired',
  profileRevision: UInt64,
  former: boolean
}
```

`rootId` identifies a logical root record, not a path spelling or inode. `associationId` is stable across lifecycle changes; a changed profile/root relation creates a new association and retains the former one. Root records sort by `rootId`; associations sort by `associationId`. Canonical equal paths collapse into one root with multiple associations. Distinct logical paths stay distinct even when they alias physically. A root’s `responsibility` is derived as `required` if any enabled destination/discovery association or unresolved recovery reference requires it; otherwise it remains required until explicit root retirement is complete. Profile disable/delete/reconfiguration changes association state but cannot alone set responsibility withdrawn. Retired roots remain in the revisioned ledger as tombstones; no silent deletion.

Discovery enumeration deduplicates canonical equal roots first, then physical aliases by the full verified component chain while preserving every logical root/association mapping. If alias dedup would conceal distinct note identities or ownership, observation is ambiguous/incomplete. Shared-root retirement of one association cannot withdraw another’s responsibility.

### 3.3 Physical identity evidence

```ts
PhysicalIdentityEvidence = {
  provider: ProviderId,
  providerVersion: string,
  volumeId: string,
  components: Array<{
    logicalPrefix: CanonicalVaultRelativePath,
    objectType: 'directory'|'file',
    deviceId: string,
    objectId: string
  }>,
  terminal: { deviceId: string, objectId: string, objectType: 'directory'|'file' },
  observedNoFollow: true
}
```

Required evidence is a trusted platform provider result for the selected vault root and every component from vault root through each protected/root path, obtained without following an unqualified symlink. Components must match the logical path order; the terminal repeats the final component. Decimal identifiers are canonical strings. `volumeId` is provider-defined stable identity within the provider/version contract. All component and terminal identities are direct data in policy/observation/intent, not only a digest. Alias is derived only when provider/version/volume and the complete component/terminal physical chain establish the same object; path equality alone is insufficient. Continuity requires matching the recorded chain and volume under the same qualified provider semantics. Any differing component/volume is replacement or changed continuity; unavailable/unsupported provider, mount ambiguity, or unqualified link traversal is `unknown`, makes observation incomplete and refuses affected admission. A terminal dev/inode/mount tuple alone does not prove intermediate containment, absence of mount substitution, or provider continuity.

Provider contracts are platform-independent semantically (no-follow, ordered chain, volume plus component identities, explicit unsupported/unknown result); actual evidence acquisition is platform-specific and deferred to actual-host/platform qualification. No assumption is made about `.obsidian`.

### 3.4 Scope, budgets, planning, admission, intent

```ts
PolicySnapshot = {
  revision: UInt64,
  logicalVaultId: StableOpaqueId,
  assetRoot: {rootId, logicalPath},
  profiles: Array<{profileId, revision, destinationRootId, destinationPath, lifecycle}>,
  protectedStorage: Array<{role:'config'|'plugin'|'recovery'|'staging', logicalPath, physical:PhysicalIdentityEvidence}>,
  budget: BudgetConfiguration
}
DiscoverySnapshot = { revision: UInt64, roots: Root[] }
PhysicalObservation = {
  complete: boolean, reason: null|IncompleteReason,
  observedAt: RFC3339Millis, elapsedMs: UInt64,
  budgets: BudgetConfiguration,
  roots: Array<{rootId, state:'present'|'absent'|'unknown', physical:PhysicalIdentityEvidence|null,
    entryCount:UInt64, bytesRead:UInt64, observationDigest:Sha256}>,
  totals:{entryCount:UInt64,bytesRead:UInt64,stateBytes:UInt64}, digest:Sha256
}
PlanBinding = {policyDigest, discoveryDigest, observationDigest, sourceDigest, effects:Effect[]}
Admission = {
  schema:'admission.v1', policyDigest, discoveryDigest, observationDigest,
  planDigest, budgetDigest, complete:true, coordinatorId, logicalVaultId,
  admittedAt:RFC3339Millis, admissionRevision:UInt64
}
IntentPayload = {
  binding:{policy:PolicySnapshot, discovery:DiscoverySnapshot, observation:PhysicalObservation},
  plan:PlanBinding, admission:Admission, admissionDigest:Sha256,
  sourceIdentity:{citekey,uri,itemKey}, sourceDigest:Sha256,
  target:{action,path,expected,preimage,preimageDigest,intended,intendedDigest},
  privateStorage:{recoveryPath,stagingPath}, effects:Effect[]
}
```

Arrays use deterministic order: profiles by profileId, protected roles `config,plugin,recovery,staging`, roots by rootId, associations by associationId, observation roots by rootId, effects by contiguous ordinal. Every referenced ID/path/revision must cross-match. Policy, discovery and observation digests use their product v1 domains; plan and admission use their product v1 domains. The observation digest covers budget values and completeness/reason, totals, all per-root observations and provider evidence. Budget-only setting changes increment policy revision and budget digest but do not change logical scope identity. They invalidate observation/admission if any captured budget differs; a new observation/plan/admission is required. Semantic policy/root/association changes increment relevant revision and invalidate all downstream evidence.

Intent persists the full policy, discovery and physical observation representations, plan effect list, admission object and digests. `admissionDigest` is H(admission, admission.v1); exact bindings must equal intent’s embedded digests and effect IDs. No digest substitutes for historical interpretation material. Before intent, admission is accepted only when fresh complete observations, revision, vault/coordinator identity and budget match the plan and current validated snapshots. A change causes stale refusal/replan, never rebasing. Durable intent binds all effects to its exact scope digest and their resolved root IDs. Recovery uses the persisted intent contract, not mutable current settings. Current physical observation can compare continuity only.

E01 record envelope, effect payload and transition rules remain as corrected in R1, with these changes: intent payload is the above exact object; `intentDigest` hashes it under stable `journal.intent.v3`; record digest remains `journal.record.v3`; effect IDs bind exact effect object excluding `id` under `journal.effect.v3`. Effects are nonempty. No-effect outcome creates no journal. R1’s exact v3 base64 payload size is unresolved under D9; these schemas do not imply an accepted maximum.

### 3.5 E02 historical v2

R1 E02 rules remain unchanged: historical completion is based on valid frozen v2 chain/terminal evidence; present physical continuity and present mutation eligibility are separate classifications. The fixed historical `998-Media` root is used only for asset-effect histories where v2 source and recorded scope evidence establish it. No-asset histories do not invent an asset root. Changed current configuration cannot fill missing v2 data. Operator edits/relocation do not retroactively change completion; continuity or eligibility can change. Replacement, unreadability or ambiguity blocks present eligibility. No actual records were accessed.

## 4. Role-specific relationship matrix

Containment/overlap uses canonical component paths plus qualified physical-chain evidence; textual prefix alone never proves containment. For paths A and B: equality is same canonical path; ancestor/descendant is component-boundary containment; overlap means either contains the other or verified physical aliasing. Unqualified symlink/mount traversal is refusal/incomplete.

| Roles | Equality | Ancestor/descendant | Physical alias | Rule |
|---|---|---|---|---|
| Vault / discovery | Refuse | Discovery must be inside vault | Refuse/unknown | Every discovery root is a strict descendant under verified chain. |
| Profile destination / discovery | Permit and expected | Permit | Permit only with unambiguous ownership | Destination may equal/overlap responsibility roots. |
| Profile destination / profile destination | Permit if identity/destination resolution is unique | Permit under D10 if destination selection and mutation boundary remain unambiguous | Same | If competing candidates or ownership cannot be resolved under accepted architecture, refuse affected operation; no precedence rule. |
| Discovery / discovery | Collapse equal logical roots | Permit | Permit only with complete deduplicated observation preserving aliases | Ambiguous mapping makes observation incomplete. |
| Asset / reference destination or discovery | Refuse equality | Refuse ancestor or descendant | Refuse | Asset and reference scopes remain distinct. |
| Config / plugin-private | Plugin must be within runtime-derived config | Legitimate containment | Must match runtime identities | Config identity comes from runtime interface, not `.obsidian` convention. |
| Plugin / recovery, staging | Recovery/staging strictly inside plugin | Legitimate containment | Must match plugin identity chain | Plugin controls private paths and integrity. Recovery and staging are distinct and non-overlapping. |
| Any user root / config, plugin, recovery, staging | Refuse | Refuse either direction | Refuse | If protected identity cannot be established, affected operations refuse/incomplete. |

Git ignore/exclusion does not establish backup, synchronization or recovery safety. The plugin may enforce its own path, no-follow, digest and journal integrity rules; it does not guarantee third-party storage behavior.

## 5. Discovery capacity contract (D8, D12, D13)

Operational settings are per-vault configurable within these candidate ranges. Defaults are policy-selected starting budgets, not supported-collection claims. Ceilings are conservative candidates requiring downstream qualification; the experiment did not exercise ceiling boundaries.

| Resource | Default | Configurable interval; hard ceiling | Accounting/enforcement |
|---|---:|---:|---|
| Directory entries | 5,000 | 1–100,000 | Count every observed child entry across deduplicated roots before classification. |
| Depth | 48 | 1–256 components | Check before descending and classifying. Vault root is depth 0. |
| Individual note bytes | 262,144 | 1–4,194,304 | No-follow stat before read and count actual bytes; size mismatch/replacement restarts or incomplete. |
| Aggregate bytes read | 33,554,432 | 1–1,073,741,824 | Actual bytes returned by reads, across all roots, before retaining content. |
| Observation state bytes | 1,048,576 | 1,024–67,108,864 | Incremental canonical encoded retained-row bytes plus separators and fixed envelope; count before retain. Does not claim JS heap bound. |
| Cooperative deadline | 5,000 ms | 100–60,000 ms | Monotonic checks before/after each awaited operation and per entry. Cannot preempt a blocked call. |

Settings must be safe integers in range, exact schema, no unknown fields. Invalid values refuse configuration/admission. Product safety ceilings cannot be raised by settings, environment overrides or UI. All active configured budgets apply simultaneously; first exceeded limit aborts the observation as incomplete and discards absence/identity conclusions. Cancellation has the same incomplete result, clears partial evidence from admission, and is never represented as successful empty scope. No new identity creation or managed mutation may use partial observations. Configured budget changes increment budget/policy revision and invalidate any observation/plan/admission carrying different values; a fresh observation is required. Raising an operational budget within ceilings permits a new bounded observation but weakens none of the other gates.

The deadline is cooperative. Checks run before/after each asynchronous filesystem action and between entries. A cancellation token is checked at those same points. A pending read/readdir/lstat cannot be forcibly interrupted by this contract; a late result is discarded and observation remains incomplete when control returns. No hard deadline or same-thread timer guarantee is claimed.

### Measurement reconciliation and targeted experiment

R1 prose says 1.84 s and 3.64 s; retained `R1/evidence/discovery-bounds.json` records 1.468 s representative traversal and 1.195 s state-boundary run. There is no second execution attached to those prose figures; treat them as transcription errors. They are not overwritten. Retained JSON is authoritative for the earlier run.

New bounded synthetic run (`R2/evidence/capacity-experiment.mjs`, Node v26.15.0/Linux, one temporary Btrfs filesystem): 8,000 × 1 KiB completed in 222.956 ms, 8,192,000 bytes read and 280,001 encoded row-state bytes; 3,000 × 16 KiB completed in 50.513 ms, 49,152,000 bytes and 108,001 state bytes. 1,001 entries against an operational 1,000 returned incomplete; a zero-ms cooperative deadline returned incomplete. Row-state accounting is incremental and avoids serializing accumulated rows repeatedly. These one-run synthetic timings do not qualify Obsidian or research collections, filesystem cache, I/O contention, process heap or maximum ceilings. No ceiling boundary was tested. Experiments use synthetic temporary files and clean them in `finally`; no network/production data.

## 6. Retirement and hard links

Retirement requires a fresh complete safe observation under the current scope revision and budgets; zero active destination dependencies; zero unresolved transaction/recovery responsibility; established affected identity inventory and digest; presentation of identities and explicit consequence that later imports may create references to identities invisible in the narrowed discovery scope; acknowledgment bound to exact scope revision, observation digest, inventory digest and retirement proposal digest; single-use/fresh acknowledgment immediately before commit. Any setting/root/association/physical identity/observation/recovery change, expiry, cancellation or changed inventory invalidates acknowledgment. A stale acknowledgment refuses. Incomplete, ambiguous, inaccessible, aliased ownership or unresolved recovery prohibits retirement. Shared-root association retirement leaves root responsibility required if another association/dependency remains. Root revision increments on completed retirement; fresh observation and plan/admission are required. Retirement mutates no note or asset. Downstream I03/I09 must show restart-safe acknowledgment binding, stale refusal, cancellation, shared root and no-content-mutation evidence.

For relevant note candidates, multiple paths to one physical object, `nlink > 1` outside an exact accepted transient publication, or conflicting identity/ownership means affected mutation admission refuses. Same canonical observation deduplicates. Unrelated hard links outside affected operation do not impose a vault-wide ban.

## 7. Supplementary vectors and evidence scope

R1’s 40-vector package remains unchanged and verified. R2 adds 19 separately identified scalar/reference vectors in `R2/evidence/reconciliation-vectors.json`, source `.mjs`. They cover shared/former associations, retirement gates, component-chain representation, changed/unavailable identity, admission binding and staleness, overlapping destinations, protected conflict, budgets, incomplete overflow, cooperative deadline/cancellation. All 19 pass. They exercise exact R2-shaped records/predicates but are reference examples, not production code, exhaustive schema validators or composed qualification. Limitations are recorded in the source/evidence. Capacity source/results are retained alongside them.

## 8. I00-C/I00-D dependency register (D9)

No numerical journal or durable-storage limit is accepted here.

| Dependency | Owner | Required acceptance evidence |
|---|---|---|
| Maximum canonical journal record size and parser read bound | I00-C rendering/materiality plus I00-D integrated review | Exact encoded-byte limit, oversize refusal vectors, bounded parser allocation and recovery-read behavior. |
| Maximum individual and aggregate durable payload | I00-C and I00-D | Numeric limits aligned with source asset/note bytes, all effects and recovery; admission proof of available durable storage. |
| Base64/canonical JSON expansion | I00-C/I00-D | Worst-case formula and boundary vectors including UTF-8 and escaping; limits apply to serialized bytes, not raw bytes alone. |
| Asset-byte retention and fingerprint lineage | I00-C | Original source bytes retained or evidence sufficient to recover exact intended bytes; derived forms distinguished; digest lineage vectors. |
| Rendering/extraction output limits | I00-C | Bounded extraction/render output and deterministic refusal evidence; no silent truncation that changes materiality. |
| Aggregate transaction effects and durable intent | I00-D | Total serialized intent/journal estimate and admission rejection before durable intent when limits/storage unavailable. |
| Durable storage availability and recovery-read limits | I00-D | Bounded free-space/storage reservation policy, unreadable/partial journal handling, recovery resource limits and fail-closed vectors. |
| Rendering vs persistence consistency | I00-C/I00-D | Composed vectors proving every admitted output fits persistence caps and exact rendered bytes are those durably intended. |

## 9. Blockers and downstream gates

No authority conflict or repository divergence was found. Candidate decisions still require operator acceptance. Platform provider semantics and actual runtime config path require N4.5 actual-host qualification. R2 does not discharge E01–E04. I03 must implement exact schemas/transitions and exhaustive adversarial vectors; I09 must establish composed policy→discovery→plan→admission→intent→recovery evidence. I00-C/I00-D must resolve D9 before any final integrated resource contract. No I01–I11 work is authorized here.

## 10. Reproduction and inventory

From `/tmp/om6-n44-i00.rTlOsbRn`:

```sh
node R2/evidence/capacity-experiment.mjs > R2/evidence/capacity-results.json
node R2/evidence/reconciliation-vectors.mjs > R2/evidence/reconciliation-vectors.json
node --check R2/evidence/capacity-experiment.mjs
node --check R2/evidence/reconciliation-vectors.mjs
sha256sum -c SHA256SUMS
sha256sum -c SUPPLEMENT-SHA256SUMS
sha256sum -c SUPPLEMENT-R1-SHA256SUMS
sha256sum -c SUPPLEMENT-R2-SHA256SUMS
```

R2 evidence inventory: `capacity-experiment.mjs`, `capacity-results.json`, `reconciliation-vectors.mjs`, `reconciliation-vectors.json`, and `commands-and-preservation.txt`. Prior evidence remains intact. The R2 manifest covers this report and all R2 evidence plus preceding manifests and control/evidence reports; it does not contain itself.
