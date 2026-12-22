# OM6-N44-I00-B-R1 — Persistence and Scope Contract Correction

## Executive disposition

The earlier I00-B package remains preliminary and unchanged. Its supplementary manifest was verified byte-for-byte at the start (`13fdc9e30a08e1a4d966e66ec58c22fcd814576472847073f0aedb81a217964e`). Frozen repository identities, accepted N4.4 custody hashes, and read-only mounts match the assignment. No baseline rerun was needed.

This R1 corrects the campaign-specific digest namespace, exact serialized forms, intent/effect/scope consistency, postconditions evidence, effect transition validation, v2 classification separation, protected-storage roles, shared-root associations, retirement acknowledgment and synthetic discovery bounds. It adds separately identified evidence under `R1/evidence/`. It does not implement successor code or discharge E01–E04.

**Disposition:** proposed prerequisite contract submitted for review. E01–E04 remain open. I03/I09 composed behavior remains unqualified. Decisions in §12 require operator acceptance before implementation; I01–I11 remain unauthorized.

## Authority, identity and preservation

Read/reconciled: N4.4 custody manifest; all eight accepted N4.4 authorities; N4.2 and N4.3 source authorities; especially N4.4.6-R1 and N4.4.2c-R1/D34. Their custody hashes continue to match: custody manifest `4acb2223…da6d22`, N4.4.6-R1 `d45cc23c…defe404d3`, N4.4.2c-R1 `ec57c6e7…14ace560`. Accepted N4.4.6 requires E01–E04 closure before dependent work, makes D34 independent of destination authority, and requires composed journal/recovery gates. N4.4.2c states that v2 recovery currently chooses the asset root through mutable current physical context; generalized v3 must instead carry scope in durable intent.

| Repository | Verified identity | Final state |
|---|---|---|
| Zotero Integration | `main`, `375c1979a2f98a26d7dfd76c1152ad9f55930ead`, tree `60d9d2961831fe507f01dd2d2a8eb09d5717de1e` | clean index/worktree |
| JoelOS | `main`, `c0e4aa5ec0972eca0be83ede85a8edba52bc58c7`, tree `10c6e359a4c94b4aa2e31a96f2149880500b2b22` | same pre-existing dirty state, including tracked edits/deletion, submodule differences and untracked files |

The source and dependency directory are on a read-only Btrfs mount; JoelOS is on read-only `/home`. The designated workspace is on read-write `/tmp`. No canonical write probe was attempted. `baseline/node_modules` remains a symlink to canonical `node_modules`; the symlink itself is not the access control. Existing versions remain Node 26.15.0/npm 12.0.2 and Jest 29.5.0, TypeScript 5.1.6, ESLint 8.44.0, esbuild 0.18.11, Nunjucks 3.2.4, YAML 2.9.1 and Obsidian API package 1.2.8. No dependencies were installed. No production recovery records were accessed.

The earlier baseline remains 155/156 tests with the inherited newline failure; type check, lint and build passed. R1 did not repeat those commands.

## D1 — Exact v3 canonical serialization and digests (E01)

### Parsing and canonical output

V3 input parser requirements: strict UTF-8 decode with fatal errors; reject BOM; exactly one final LF at the record-file layer; no other literal LF in the JSON record; reject malformed JSON, trailing bytes, duplicate object keys, invalid escapes, unpaired high/low surrogates (literal or `\u` escaped), and unknown schema/version. JSON parser accepts only JSON value syntax. Payload validation happens after parsing and enforces exact schemas.

Canonical JSON `CJ(x)` is independent of object insertion order: null and booleans use lowercase JSON literals; strings use JSON quoting/escaping with valid Unicode scalar sequences and preserve exact code points; numbers are safe integers only, base-10 with no leading zero or negative zero; arrays retain order; object keys sort by UTF-16 code-unit lexicographic order. No insignificant whitespace. String newline content is escaped in JSON; it is not normalized. No implicit conversions, floats, undefined, byte objects, non-finite values, or duplicate keys. For persisted records, exact canonical bytes must equal the input bytes excluding the final LF; alternate whitespace/key order is rejected after parsing. For API objects, canonical serialization produces exactly those bytes.

Absent and null are distinct. All schema keys specified below are required except where explicit null is allowed. `target.preimageDigest` is null for create and a SHA-256 string for append. `effect.contentDigest` is null only for directory creation; `preimageDigest` is null except append. `itemKey` may be null or string. No other null is an alias for absence. Unknown and missing keys are rejected at every object level.

### Stable digest namespace

Campaign identifiers are removed. Proposed stable product namespaces (UTF-8 prefix ends in one LF, followed by canonical input bytes):

| Domain | Exact prefix |
|---|---|
| journal record | `org.obsidian-zotero-integration.reconciliation.journal.record.v3\n` |
| full intent | `org.obsidian-zotero-integration.reconciliation.journal.intent.v3\n` |
| effect ID | `org.obsidian-zotero-integration.reconciliation.journal.effect.v3\n` |
| scope snapshot | `org.obsidian-zotero-integration.reconciliation.scope.v1\n` |
| policy snapshot | `org.obsidian-zotero-integration.reconciliation.policy.v1\n` |
| discovery snapshot | `org.obsidian-zotero-integration.reconciliation.discovery.v1\n` |
| physical observation | `org.obsidian-zotero-integration.reconciliation.observation.v1\n` |
| plan binding | `org.obsidian-zotero-integration.reconciliation.plan.v1\n` |
| admission binding | `org.obsidian-zotero-integration.reconciliation.admission.v1\n` |
| recovery diagnosis | `org.obsidian-zotero-integration.reconciliation.diagnosis.v3\n` |

`H(domain,x) = lowercaseHex(SHA-256(UTF8(prefix(domain)) || UTF8(CJ(x))))`. `recordDigest` hashes the exact unsigned record without that field. `intentDigest` hashes the full exact intent payload. Each `effect.id` hashes the effect object without its `id`; each effect includes `scopeDigest=H(scope,binding)`. The record envelope repeats one `intentDigest` throughout the history. `previousDigest` equals the immediately previous `recordDigest`. Recovery diagnosis binds the ordered record digests and current note, asset, directory, scope and private-artifact evidence.

V2 digest calculation is untouched: existing v2 compact `JSON.stringify` field-order encoding, v2 record shape and prior SHA-256 chain remain exactly as frozen. V2 bytes are never rehashed under v3 prefixes or rewritten as v3.

### V3 envelope and exact intent

Record file name remains `<canonical lowercase UUID>.<six decimal sequence>.json`.

```ts
JournalV3Record = {
  schemaVersion: 3, operationId: CanonicalLowercaseUuid,
  sequence: SafeIntegerGE0, previousDigest: Sha256 | null,
  event: V3EventName, timestamp: CanonicalUtcMillis,
  intentDigest: Sha256, payload: ExactEventPayload, recordDigest: Sha256
}
```

Every key is mandatory. `timestamp` syntax is `YYYY-MM-DDTHH:mm:ss.sssZ`, valid calendar instant; it is diagnostic, not ordering evidence. Operation IDs must satisfy the frozen accepted UUID form, lowercase canonical form.

Intent payload has exact keys `{binding,effects,planDigest,sourceDigest,sourceIdentity,target,privateStorage}`:

- `planDigest` hashes the frozen admitted N4.2 plan representation; `sourceDigest` hashes accepted source/retrieval evidence; `sourceIdentity={citekey,uri,itemKey}` with nonempty citekey/URI and string-or-null itemKey.
- `target={action,path,expected,preimage,preimageDigest,intended,intendedDigest}`. `action=create|append`; expected is `absent` for create and `exact-preimage` for append; path is canonical vault-relative path; intended is exact UTF-8 note content and intendedDigest is its SHA-256; preimage and preimageDigest are null for create and exact prior UTF-8 note content/digest for append. Both bytes are preserved directly in durable intent, not represented by a digest alone.
- `privateStorage={recovery,staging}` preserves the exact accepted private paths; both remain nested under protected runtime-derived plugin storage.
- `binding` is the complete direct scope snapshot in §8, not a bare opaque digest. Its canonical digest is repeated on effects and committed by intentDigest.
- `effects` is a nonempty ordered array. Each effect exact keys `{id,ordinal,kind,rootRole,scopeRootId,scopeDigest,path,contentDigest,payloadBase64,preimageDigest,identityRefs}`. `ordinal` is contiguous from zero; identityRefs are sorted unique canonical source/annotation identity strings. Kinds: `note-create`, `note-append`, `asset-create`, `asset-reuse`, `directory-create`. `rootRole` and `scopeRootId` resolve to exactly one root in binding; path must be component-contained under that root; effect scopeDigest equals H(scope,binding). Effect IDs are unique and equal H(effect, fields excluding id). `payloadBase64` is canonical unpadded base64url of exact intended note/asset bytes (null only for directory creation); its decoded bytes hash to contentDigest. Create/append target corresponds to exactly one note effect with identical path/content digest and matching kind. Multiple assets/directories are permitted; every effect has one stable ID and ordinal.

`asset-create` and `asset-reuse` effects additionally require content digest and source identity refs. `note-create` requires absent precondition. `note-append` requires preimage digest and intended content digest. `directory-create` has no content digest and requires an absent directory precondition. Physical root identity, logical scope, policy/discovery revisions, and exact effect list are direct intent data. Digests bind these representations; they do not replace them.

### Event payload schema

V3 keeps existing event names but associates every effect-specific event with `effectId`. Exact key sets/types:

| Event | Exact keys and constraints |
|---|---|
| `intent` | As above |
| `directory-create-intent` | `{effectId,path}`; exact directory-create effect, path equal effect path, expected absent by effect |
| `directory-created` | `{effectId,dev,ino,path}`; exact pending directory intent, decimal device/inode |
| `staged-asset`, `staged-note` | `{effectId,path,destination,digest,dev,ino}`; exact matching create effect; unique private stage and digest |
| `asset-reused-verified` | `{effectId,path,digest}`; exact reuse effect and byte digest |
| `publication-intent` | `{effectId,stage,destination,digest,kind}`; matching staged effect and authorized target kind/path/digest |
| `published` | `{effectId,destination,digest,dev,ino}`; closes matching publication intent and equals stage identity/digest |
| `append-intent` | `{effectId,path,preimage,preimageDigest,intended,intendedDigest}`; exact append effect and target; exact bytes and digests both match durable intent |
| `append-verified` | `{effectId,path,digest}`; closes exact append intent and matches intended digest |
| `append-runtime-error` | `{effectId,path,error,observedPreimage,observedPostimage}`; exact append effect; booleans; cannot lead to completion |
| `staging-retire-intent` | `{effectId,path,digest}`; exact operation-owned stage |
| `staging-retired` | `{effectId,path}`; closes pending retirement; private stage only |
| `postconditions-verified` | `{evidence}`; evidence is an ordered array exactly matching effect order; each `{effectId,observedDigest,physicalIdentity}`; no missing/duplicate IDs; each digest/identity matches required effect outcome |
| `complete` | `{effectIds}`; ordered exact list of all intent effect IDs; only after valid postconditions |
| `unresolved` | `{reason,permanentTargetsMayHaveChanged}`; nonempty reason, boolean; terminal execution disposition |
| `operator-artifact-retirement` | `{effectId,path,digest,dev,ino,reportDigest,evidenceDigest,rationale}`; nonterminal decision for an exact private stage, current diagnosis digest, nonempty rationale |
| `operator-resolution` | `{decision,reportDigest,evidenceDigest,rationale,artifact}`; final evidence-bound resolution; `artifact` is null except required stage ID for `retire-proven-private-stage`; decisions retain N4.3 allowed values |

Every nested object has exact keys. Event evidence for unknown effect IDs, incompatible event/effect kind, repeated unique evidence, path/digest mismatch, or invalid transition is rejected. Effect evidence lists follow intent ordinal order. An unresolved/invalid/incomplete history cannot be promoted by a later `complete` event.

### Transition table and effect evidence

| Effect kind | Required ordered evidence before postconditions | Completion condition |
|---|---|---|
| `asset-create` | staged asset → publication intent → published exact digest and stage device/inode → stage retirement intent/outcome | All above and postconditions bind final destination physical identity/digest |
| `asset-reuse` | byte-verified reuse | Evidence digest equals intent and current physical observation |
| `note-create` | staged note → publication intent → published exact digest and stage identity → private stage retirement | Postconditions bind exact note bytes and destination identity |
| `note-append` | append intent binds preimage and intended digest → runtime success → append verified | No append-runtime-error; final exact intended bytes observed |
| `directory-create` | create intent → created exact directory device/inode | Physical scope/root transition evidence is included in postconditions |

The single initial intent establishes the operation and scope. Per-effect preparation may only follow intent. Asset creation/reuse must settle before note create/append starts. Events for different effects may interleave only where independent and while preserving global declared effect/publication order. Postconditions require all required transitions and one evidence item per effect. A postconditions record alone does not establish an effect. Complete requires postconditions plus the exact effect ID sequence and terminal invariants. An incomplete nonterminal history is `interrupted`; `unresolved` is terminal but blocks new mutation. Invalid/unreadable evidence is `invalid/indeterminate`, not empty. Operator artifact-retirement records are nonterminal; the separate final resolution cannot rewrite original completion. Existing N4.3 rules against automatic permanent deletion/restoration remain.

**Empty effects (D2):** genuine no-effect outcomes (authoritative noop, pre-intent refusal/cancellation, preview) create no transaction journal. A directory creation is an effect. Empty *known* effects cannot be confused with failed preparation: journal creation is reached only after complete observations and admitted effects are known. Incomplete observation, missing effect computation, cancellation after intent, or unresolved recovery is not an empty-effects result; it is incomplete/refused/blocked/unresolved and cannot authorize identity absence or creation.

## E02 — V2 historical interpretation

V2 intent nested physical evidence is exact `{root,rootDevice,rootInode,filesystemType,mount,scopes}`; `scopes` maps relative root paths to `device:inode:mountIdentity` or null when trusted absent. Intent separately carries exact asset path/digest/bytes, target path/preimage/intended bytes, directory states, private storage paths and publication order. Later `directory-created` records establish exact authorized creation transitions. Frozen N4.3 hard-coded the asset root as `998-Media`; therefore that historical root is derivable only from v2 schema/source identity and all recorded asset paths conforming to that root, plus required recorded `scopes["998-Media"]` evidence. Current setting never supplies missing evidence. No-asset intents do not need or invent an asset root.

Classify three independent axes:

| Axis | Values/rule |
|---|---|
| Historical transaction completion | `completed` only for schema-valid chain with terminal `complete`; `operator-resolved` only when original chain plus distinct valid resolution; valid missing terminal is interrupted; malformed is invalid. Later ordinary operator edit/relocation never rewrites this historical fact. |
| Present physical continuity | `continuous`, `not-applicable` for no asset effect, `changed`, or `indeterminate`; requires the original physical scope pin or one exact authorized absent→created transition, consistent vault/mount/path identities and safe current observation. User relocation or root replacement may make continuity changed/indeterminate without changing completion. |
| Present mutation eligibility | Separate shared gate over all histories, current complete policy/discovery observations, scope continuity, unresolved histories, invalid evidence and private artifacts. Completed history alone never grants eligibility. Current settings do not reconstruct historical intent; changes may independently invalidate a new plan/admission. |

For assets: (a) every path must be strictly beneath `998-Media` under the accepted v2 path policy; (b) recorded root pin must match fresh physical evidence, or recorded null must have exactly one ordered directory-created event for that root and matching current device/inode under same vault/mount; (c) asset bytes/digests and publication identity must match where applicable. Missing scope key, paths outside root, multiple contradictory transitions, replaced root, inaccessible evidence or ambiguous aliases are indeterminate/invalid and block. For no-asset histories, validate vault/literature/private storage fields, target and event chain; do not require `scopes[998-Media]` solely because current configuration has assets enabled.

Existing synthetic repository cases: complete history; intent-only interrupted; malformed completion; unsupported v1; unavailable historical directory observation; missing publication identity; root identity change; later note edit after completion. New v2 model vectors cover complete and interrupted with assets, complete no-asset, ambiguous/missing pin, replacement, unreadability, changed current config, later operator edit and relocation. They are synthetic model cases, not actual v2 recovery records. Source evidence resides in `journal.ts` exact v2 intent and validator, `physical.ts::trustedScopeEvidence`, `transaction.ts` intent assembly, `recovery.ts::classifyOperation`, and `persistence.test.ts` synthetic fixtures. No production journal was read or processed.

## E03/D34 — Root identity, roles, lifecycle and retirement

### Canonical representation

One logical root object per canonical path has `{rootId,canonicalPath,lifecycle,profileAssociations,formerAssociations}`. Canonical path is NFC, vault-relative `/` components, no empty/dot/dotdot/control/absolute/scheme/drive components, and the stored spelling must already be canonical. `rootId` is a stable opaque ID for the root association record; path change creates a new root ID and retains the former root record. Profile associations are separate records sorted by stable profile ID, each `{profileId,role:destination|discovery,lifecycle:enabled|disabled|deleted,profileRevision}`. Multiple profiles may associate with one canonical root; that root is enumerated once per operation, with all associations preserved. A shared root’s responsibility remains while any association requires it.

Logical identity is canonical path plus logical root ID in the selected vault. Physical identity is the trusted observer tuple of vault identity, component device/inode chain, final device/inode, filesystem and mount identity. Text path equality is not physical identity. Aliases that resolve to one object are represented as logical aliases pointing to one observed physical identity; alias ambiguity or inconsistent identity blocks affected mutations. Scope revision is a safe monotonic integer incremented exactly once for every semantic change to association/lifecycle/path/root membership. UI label rename does not increment. Observation completeness is an explicit boolean with structured reason/counters; any cap/read/permission/symlink/mount/identity error sets false, and false never means absent.

### Role-specific relationship matrix

Paths compare by equality and component ancestor/descendant, never string prefix. Case/NFC collision checks follow the accepted N4.3 supported behavior but are not a universal filesystem equivalence guarantee.

| Roles | Equal | Ancestor/descendant | Rule |
|---|---|---|---|
| Vault root ↔ discovery root | Refuse equality | Vault containing discovery root is required; discovery root containing/escaping vault is refused | Discovery root must be strictly inside selected vault |
| Profile destination ↔ corresponding discovery root | Permitted and expected | A containing discovery scope can enumerate destination only if complete/deduplicated; non-equal nested relation needs qualification | Keep profile association; no duplicate responsibility |
| Multiple discovery roots | One canonical root with merged associations | Permit only if complete deterministic enumeration deduplicates physical observations and retains aliases/associations | Any ambiguous physical mapping/incomplete child blocks |
| Profile destination roots | Follow accepted destination-policy/collision constraints | Existing accepted authorities do not fully specify arbitrary parent/child sharing; use exact planner path collision and containment rules, and request decision for configuration-level overlap that those rules do not settle | Never silently merge profile namespaces |
| Asset root ↔ any reference destination | Refuse | Refuse either direction | Accepted N4.4.2c requires disjoint roots |
| Asset root ↔ discovery root | Refuse | Refuse either direction | Prevent asset bytes from being enumerated as managed reference notes or vice versa |
| Any user-configured root ↔ protected storage | Refuse | Refuse either direction | Protected roles below |
| User root ↔ vault escape | Refuse | Refuse | No absolute, alias, traversal or mount escape |

### Protected storage

The actual Obsidian configuration directory comes from the runtime’s authoritative host configuration path and is physically verified; it is not assumed to be named `.obsidian`. The plugin-private directory is derived from the active plugin’s trusted runtime directory within that actual config root. Recovery and staging are exact children under plugin-private storage. Establish each role from host-supplied path plus no-follow lstat/realpath, component device/inode, mount identity and containment under selected vault; compare paths and physical identity. If host config path, plugin identity, root ancestry, or physical/mount observation cannot be established, block affected managed mutations. Do not substitute a user setting or a guessed directory.

Required containment: vault contains config directory; config directory contains plugin-private directory; plugin-private contains recovery and staging. Recovery and staging are distinct siblings and must not overlap. User asset, discovery and profile roots are disjoint from all protected paths by equality and ancestor/descendant checks. This preserves legitimate config→plugin→private containment without allowing configurable roots into that tree. Git ignore/exclusion does not establish cloud synchronization, backup, retention or disaster recovery. This investigation has no evidence for those properties; any product claim or backup policy needs separate operator decision.

### Lifecycle

- Enable/create profile: destination association becomes enabled; destination validated; discovery root association added or merged; one scope revision increment.
- Disable profile: destination authority withdrawn; discovery association retained with lifecycle disabled; same canonical root remains observed.
- Delete profile: destination authority withdrawn; deleted/retained-former associations remain; no silent scope shrink.
- Reconfigure destination: new root association added/enabled; previous association becomes retained-former; both remain discovery responsibilities until explicit retirement.
- Shared root: disabling/deleting/reconfiguring one profile retires only that profile association; root responsibility remains for every remaining association.
- Explicit association retirement: removes one association only after that profile has no active destination or unresolved transaction responsibility. If another association remains, root discovery continues unchanged.
- Root-level retirement: only when no enabled/disabled/former association still requires it and no unresolved operation binds it.

### Evidence-bound acknowledged retirement (D5)

Identity-bearing root retirement is permitted only after a complete, safe bounded inventory. Inventory records root ID/path/revision/physical identity, every managed source/annotation identity with note path and identity evidence, aliases, and inventory digest. Verify no active destination or unresolved transaction/recovery relies on the root. Present affected identity list and explicit consequence: future imports may not see those identities and may create duplicate references under remaining discovery scope. User acknowledgment is a distinct durable decision binding the exact root ID, scope revision, physical identity, identity inventory digest, consequences version and text digest, review digest, and explicit boolean acknowledgment. A timestamp is informational only.

At confirmation, under the same-vault coordinator, recompute the complete inventory and require exact equality of root identity, revisions, identity list/digest, alias set, completeness and transaction-gate state. Any change invalidates acknowledgment and requires fresh review. Only after validation persist removal of that association/root and increment revision once. Cancellation before write leaves old responsibility; partial settings-write outcome is unresolved and blocks dependent mutations until observed/reconciled. No note/asset delete, move, rewrite, migration or recovery-resolution bypass occurs. An incomplete, inaccessible, unsafe or ambiguous root cannot be retired under acknowledgment. This is not an emergency override. Implementation/settings/UI and atomic config update remain later authorized work.

## D6 — Hard-link ambiguity

The accepted N4.3 publication itself uses a temporary two-link private stage/destination state and classifies it only with exact recorded inode, bytes, link count and publication intent. Therefore do not globally ban all hard links. For a managed reference note affected by discovery/admission, if `nlink > 1`, distinct paths share `(dev,ino,mount)`, or link ownership cannot be attributed to the exact accepted N4.3 transient publication state, mark observation ambiguous and refuse the affected managed mutation. Repeated observations of the same canonical path/root association deduplicate to one path/object. Distinct paths with same inode remain aliases and cannot be treated as independent notes. Unrelated hard links outside the affected operation are not enumerated or blocked globally. The R1 synthetic fixture observed two distinct paths with the same inode/link count 2, repeated same path resolving identically, and unrelated one-link file; exact output is `R1/evidence/discovery-bounds.json`. Broader support is not claimed.

## D8 — Discovery resource bounds

Measured on Node 26.15.0, one Linux Btrfs temporary filesystem, using `R1/evidence/discovery-bounds.mjs`. A synthetic 5,000-file tree, 4,096 bytes/file (20,480,000 bytes), completed in 1.84 s in the retained run; serialized JSON observation-state proxy was 340,001 bytes. Counts and times are single-run workload observations, not production-vault measurements. Bounds below are policy proposals with boundary evidence:

| Bound | Proposed value | Measurement/rationale | Enforcement and boundary |
|---|---:|---|---|
| Entries | 5,000 total directory entries across all roots | 5,000 synthetic notes completed; 5,001 returned incomplete | Increment before classifying each entry; over limit yields incomplete |
| Directory depth | 48 components below root | File at depth 48 completed; depth 49 incomplete | Check before descending and before classifying child; over limit incomplete |
| Individual note size | 262,144 bytes | Exact size completed; 262,145 incomplete | Stat before read, then verify bytes actually read; over limit incomplete |
| Aggregate bytes read | 33,554,432 bytes per operation | 20,480,000-byte representative tree completed; 129 × 262,144 (33,816,576) returned incomplete | Account actual bytes before retain; over limit incomplete |
| Retained observation state | 1,048,576 serialized bytes | 5,000 files produced 340,001; 320,000 limit returned incomplete | Estimate canonical serialized observation size incrementally; over limit discard completeness and return incomplete |
| Elapsed deadline | 5,000 ms cooperative budget | Representative synthetic traversal 1.84 s; zero-budget fixture refused | Use monotonic clock checks before/after each async call and per-entry; cancel/discard late results. **Not a hard interrupt:** stuck syscall may exceed budget. If a hard wall-clock requirement is imposed, worker/process cancellation needs separate host qualification; until then do not claim it. |

These are initial bounded settings, not universal capacities. All relevant cap overflows produce typed incomplete observation, never empty scope or proven absence. Cancellation sets incomplete and discards partial identity conclusions; no new identity/create admission may use partial results. Observation state proxy is not actual process heap. The iterative harness itself spends 3.64 s on its 5,000-entry state-cap case because it serializes accumulated state each step; a production implementation must avoid that repeated O(n²) work and qualify actual retained bytes. Synthetic boundary results also include a 129 × 256 KiB aggregate overrun, exact and over-limit note sizes, depth 48/49, entry 5,000/5,001, 320 KB and 1 MiB state bounds, and cooperative zero deadline. See raw output and source.

## E04 — Exact generalized scope binding

One canonical direct snapshot is taken from validated settings, then carried unchanged through policy → discovery → plan → fresh admission → durable intent → execution/recovery:

1. **Policy snapshot:** exact policy revision; global asset root ID/path; enabled profile destination profile IDs/root IDs/paths; actual protected-storage role paths/physical identities. Sort profiles by stable ID and protected roles by fixed order. Hash with product policy.v1 domain. Settings changes invalidate snapshots.
2. **Discovery snapshot:** monotonic discovery revision; root IDs/canonical paths/lifecycle; sorted profile association IDs including disabled/deleted/retained former; aliases. Equal canonical roots share one record and associations. Hash with discovery.v1.
3. **Fresh physical observation:** complete flag; root identities/physical identities; stable counts/bytes/state size; per-root states and observation digest. Recheck every relevant root using trusted no-follow observer. Any cap/read/identity error sets incomplete. Hash with observation.v1. Observation time is not material unless required for staleness; monotonic budget is separate diagnostic.
4. **Plan binding:** policy, discovery and observation digests, exact target/effect list, source/repository digests. Hash with plan.v1. Any changed binding invalidates, not rebases.
5. **Admission binding:** exact plan digest plus freshly recomputed policy/discovery/observation digests and coordinator/vault lifecycle identity. Hash with admission.v1. Before intent, revisions and physical observations must still match; a changed profile destination or root means stale refusal/replan before consequential intent.
6. **Durable intent:** persist the full direct policy/discovery/physical scope snapshot (not just a digest), exact effect list and effect ordering, all physical root IDs and aliases required to resolve paths. `intentDigest` binds all. Each effect repeats scope digest and exact root ID; effect ID binds it. This supports historical root interpretation if later settings differ.
7. **Recovery:** v3 uses recorded intent and its direct roots/revisions to interpret operation. Current settings are not used to invent missing scope. Current physical observations may establish continuity of recorded identities; they cannot replace or rebind the original logical contract. Missing original representation, mismatch/replacement or incomplete evidence yields indeterminate and blocks. New operations separately use current snapshot.

Exact v3 `binding` representation used by the synthetic vectors:

```ts
binding = {
  logicalVaultId: string,
  policySnapshot: {
    revision: string,
    assetRoot: { rootId: string, logicalPath: CanonicalVaultRelativePath },
    profileDestinations: Array<{ profileId: string, rootId: string, logicalPath: CanonicalVaultRelativePath }>,
    protectedStorage: Array<{ role: 'config'|'plugin'|'recovery'|'staging', logicalPath: CanonicalVaultRelativePath, physicalIdentity: PhysicalIdentity }>
  },
  discoverySnapshot: {
    revision: string,
    roots: Array<{ rootId: string, logicalPath: CanonicalVaultRelativePath,
      associations: Array<{ profileId: string, role: 'destination'|'discovery',
        lifecycle: 'enabled'|'disabled'|'deleted', profileRevision: string }>,
      physicalIdentity: PhysicalIdentity }>
  },
  physicalObservation: {
    complete: boolean, entryCount: SafeIntegerGE0, bytesRead: SafeIntegerGE0,
    stateBytes: SafeIntegerGE0,
    roots: Array<{ rootId: string, logicalPath: CanonicalVaultRelativePath,
      physicalIdentity: PhysicalIdentity | null, state: 'present'|'absent',
      entryCount: SafeIntegerGE0, bytesRead: SafeIntegerGE0 }>,
    digest: Sha256
  }
}
```

`PhysicalIdentity` has exact canonical text `pid1:<device-decimal>:<inode-decimal>:<base64url-mount-identity>`; selected vault identity is separately carried as `logicalVaultId` and in root observation. Policy destinations sort by profileId; protected storage uses fixed role order config, plugin, recovery, staging; discovery roots sort by rootId; each root's associations sort by `(profileId,role)`; observation roots sort by rootId. Duplicate keys/IDs reject. The physical observation digest is H(observation, exact observation object excluding digest). `scopeDigest` is H(scope, all exact binding fields). The full binding is persisted in intent. A root observation has a physical identity exactly when present; absent has null identity. Root state incomplete/unknown is not encoded as absent; observation has `complete=false` and cannot be admitted. Disabled/deleted/former associations remain separate from root identity, allowing active and disabled profile associations to share one root without duplicate discovery responsibility. Aliases remain distinct logical root records when path differs, sharing physical identity only when actually observed; associations are retained and physical enumeration is deduplicated by exact object/path identity.

Cross-contract synthetic vectors exercise stable snapshots; profile destination change; discovery responsibility change; physical root replacement; incomplete observation; stale plan; retirement-induced discovery revision; current policy change not rewriting saved historical binding; effect change invalidating intent digest; inconsistent scope/effect digest; and v2/v3 separation. They demonstrate deterministic reference behavior only. Actual I03/I09 component integration is not qualified.

**Reference-aid limit:** the executable aid validates exact record/payload key sets, canonical bytes, digest construction, key effect prerequisites, scope/effect digests, and the listed synthetic cases. It is not a complete formal validator for every permutation in the proposed transition table: notably full cross-effect ordering constraints, every role-specific effect restriction, and all physical-identity postcondition comparisons remain specification-level requirements. The aid is therefore a set of executable reference vectors, not proof that all stated rules are implemented or discharged. Downstream I03 must add exhaustive transition and adversarial schema coverage before relying on the contract.

## D1–D8 operator decision traceability

| Decision | R1 disposition |
|---|---|
| D1 | Product-level stable v1/v3 domains; exact parsing, canonical bytes, types and fields proposed; vectors execute subset covering journal/effects/scope. Full independent schema review required. |
| D2 | Genuine known no-effect outcomes have no WAL; incomplete/failed/indeterminate outcomes are not empty effects. |
| D3 | Direct full logical policy/discovery and physical observation in intent; exact effect set; plan/admission digest binding. |
| D4 | V2 interpreted only under frozen N4.3 contract and recorded fields. Current config cannot fill missing historical data. |
| D5 | Identity-bearing retirement allowed only with fresh complete evidence, presented inventory/consequence and explicit digest-bound acknowledgment; no content mutation. |
| D6 | Refuse only affected managed mutation on relevant hard-link ownership/identity ambiguity; unrelated hard links do not globally block. |
| D7 | Role matrix §E03; legitimate vault/config/plugin/private containment retained; user-root overlaps are role-specific. |
| D8 | Initial measured bounds in §D8; all exceeded limits produce incomplete; deadline explicitly cooperative, not hard. |

## Qualification matrix and remaining decisions

| Obligation | R1 specification status | Required downstream qualification |
|---|---|---|
| E01 | Exact v3 proposal and vectors; independent review required | I03 journal v3 validator/transition tests, all event/effect permutations, duplicate/UTF-8/canonical bytes, mixed v2/v3, crash points; I09 full composed recovery and independent review |
| E02 | Historical fields and separate axes specified; model vectors only | I03 synthetic historical cases against actual persisted schema; I09 restart/recovery mixed history/root-change gates; no migration |
| E03 | D34 root associations/lifecycle/retirement proposed | I01 settings representation and revisions; I03 dedup/completeness, sharing/retirement/hardlink scope fixtures; I09 composed gates; later I11 host/filesystem qualification |
| E04 | Binding stages and direct/digest responsibilities proposed | I03 policy→discovery→plan→admission→intent→recovery; I06 effect/payload binding; I09 complete composed evidence and source preservation; I10 post-cutover separately authorized |

Open decisions: profile destination root overlap where accepted planner constraints do not specify configuration-level ancestor/descendant policy; exact runtime API provenance for actual Obsidian config directory; whether backup/sync properties are product requirements; possible hard-link handling beyond refusal; acceptance of resource caps and cooperative deadline; adoption of product-level digest prefixes and v3 exact schemas. No substantive conflict with accepted authority was found. Product backup/sync guarantees cannot be inferred from Git exclusion or this local filesystem.

## R1 evidence and reproduction

Evidence directory: `/tmp/om6-n44-i00.rTlOsbRn/R1/evidence/`.

- `contract-reference.mjs` — synthetic exact serialization/schema/effect/scope reference model.
- `contract-vectors.json` — 40 executable positive/negative vectors and computed domain values; all 40 passed in the retained run.
- `discovery-bounds.mjs` — bounded synthetic tree, limits and hard-link experiment.
- `discovery-bounds.json` — measured output; each run deletes its generated fixture in `finally`.
- `preservation.txt` — frozen identities, final working-tree status and mounts.
- `commands.log` — exact commands, environment and result summaries.

From the existing workspace, reproduce with:

```sh
node R1/evidence/contract-reference.mjs > R1/evidence/contract-vectors.json
node R1/evidence/discovery-bounds.mjs > R1/evidence/discovery-bounds.json
```

The second command may take several seconds and generates only synthetic files beneath system temp, removing them at exit. Toolchain: Node 26.15.0; no installed/updated dependencies. Filesystem limits: one local Linux Btrfs temp subvolume, not Obsidian or production. `SUPPLEMENT-R1-SHA256SUMS` covers all substantive R1 files under this workspace and retained supplementary/predecessor custody references; the manifest excludes itself. Verify with `sha256sum -c SUPPLEMENT-R1-SHA256SUMS`. Its SHA-256 is provided in the handoff.

## Final preservation

Prior evidence files and manifests were preserved, not overwritten. The prior supplementary manifest was verified at start and is reverified at completion. Canonical Zotero remains frozen and clean; JoelOS remains frozen with the exact previously observed dirty entries. No baseline was rerun; no canonical/dependency write was attempted. No production data, journal, settings, vault, migration or recovery transaction was accessed or executed. No source/control document changed; no stage/commit/push/publication occurred. R1 package is for independent review only. It does not declare I00-B or I00 accepted and does not discharge E01–E04.
