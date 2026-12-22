# OM6-N44-I00 Persistence and Scope Contract Investigation

Supplement ID: `OM6-N44-I00-SUPP-E01-E04-D34-01`  
Status: proposed contract for independent review; not I00 acceptance. The prior `REVIEW-PACKAGE.md`, `STOP-REPORT.md`, baseline export, logs and original `SHA256SUMS` remain retained and unchanged. This supplement concentrates on E01–E04 and D34. Rendering, materiality and picker work is outside scope.

## 1. Baseline evidence supplement

No baseline command was repeated. The prior 155/156 full-suite result, type check, lint and build remain the baseline evidence; no substantive discrepancy was found.

Observed dependency identity:

- Canonical dependency path: `/workspace/obsidian-zotero-integration/node_modules`
- `realpath` resolves to that path; filesystem device `33`, inode `980850`, mode `0755`, owner `joel:joel`, directory.
- The prior export contains a symlink `baseline/node_modules` → `/workspace/obsidian-zotero-integration/node_modules`. The symlink itself is mode `0777`; it does not copy dependencies or make the target writable.
- `node_modules` and the plugin checkout are on the root Btrfs mount, reported `ro,nosuid,nodev,...`. JoelOS is on `/home`, also reported read-only. `/tmp/om6-n44-i00.rTlOsbRn` is on a separate Btrfs subvolume reported read-write.
- These observations distinguish the temporary symlink from effective target access. The canonical paths were not write-tested. Their owner mode bits are `0755`, which would permit owner writes on a writable mount, but the observed canonical mounts are read-only; sandbox policy also independently limits writable paths. No claim is made that Unix mode bits alone provide the restriction.

Installed versions observed by reading package metadata without installation: Jest 29.5.0; TypeScript 5.1.6; ESLint 8.44.0; esbuild 0.18.11; Nunjucks 3.2.4; YAML 2.9.1; Obsidian API package 1.2.8. They match the exact versions in the frozen `package.json`. Baseline environment was Node 26.15.0/npm 12.0.2, Yarn absent. No dependency command was run and no package files changed.

## 2. Existing N4.3 evidence and gaps

At the frozen tree, `src/reconciliation/journal.ts` is the sole shared v2 contract used by transaction and recovery. It validates exact top-level keys, event payload key sets, digest chain, sequence, initial intent, duplicate intent, terminal ordering, payload-to-intent consistency, asset-before-note order, postconditions, and completion. It writes compact `JSON.stringify` UTF-8 with one final LF, exclusive/no-follow mode-0600 creation and readback verification. Its record digest is SHA-256 of compact JSON over the unsigned record in fixed top-level insertion order. It is integrity evidence, not authentication.

V2 has 18 event names: `intent`, `staged-asset`, `staged-note`, `directory-create-intent`, `directory-created`, `asset-reused-verified`, `publication-intent`, `published`, `staging-retire-intent`, `staging-retired`, `append-intent`, `append-runtime-error`, `append-verified`, `postconditions-verified`, `unresolved`, `complete`, `operator-artifact-retirement`, and `operator-resolution`. Its payload fields are exact:

| Event | Exact v2 payload keys |
|---|---|
| `intent` | `planDigest, sourceDigest, sourceIdentity, vaultAndStorageScope, target, assets, directories, publicationSequence, privateStorage` |
| `staged-asset`, `staged-note` | `path, destination, digest, dev, ino` |
| `directory-create-intent` | `path, expected` |
| `directory-created` | `path, dev, ino` |
| `asset-reused-verified` | `path, digest` |
| `publication-intent` | `stage, destination, digest, kind` |
| `published` | `destination, digest, dev, ino` |
| `staging-retire-intent` | `path, digest` |
| `staging-retired` | `path` |
| `append-intent` | `path, preimage, preimageDigest, intended, intendedDigest` |
| `append-runtime-error` | `path, error, observedPostimage, observedPreimage` |
| `append-verified` | `path, digest` |
| `postconditions-verified` | `note, digest, assetCount` |
| `unresolved` | `error, permanentTargetsMayHaveChanged` |
| `complete` | `note, digest` |
| `operator-artifact-retirement` | `path, digest, dev, ino, reportDigest, evidenceDigest, rationale` |
| `operator-resolution` | `decision, reportDigest, evidenceDigest, rationale`, with optional `artifact` only for `retire-proven-private-stage` |

V2 intent nested exact shapes: source identity `{citekey, uri, itemKey}`; target `{path, action, expected, preimage, preimageDigest, intended, intendedDigest, planPreimageDigest}`; asset `{path, expected, digest, bytesBase64}`; directory `{path, state, identity}` where state is `{kind:'directory-state', path, root, state}`; trusted scope `{root, rootDevice, rootInode, filesystemType, mount, scopes}`; private storage `{recovery, staging}`. Assets include exact authorized bytes. The source enforces create/append target equations and validates publication ordering.

Existing recovery fixtures already distinguish: valid intent-only as `interrupted/no-permanent-effects`; validated complete as `completed/confirmed-complete`; completion without effects/postconditions as invalid; v1/unsupported schema as invalid; missing directory observation as historically completed plus incomplete current observation and global mutation block; matching content without operation ownership as unreadable/indeterminate; and changed root evidence as indeterminate. These are synthetic fixture results, not observations of production journals. No production recovery record was read.

## 3. Proposed exact v3 schema

### 3.1 Envelope and canonical bytes

One record is one UTF-8 JSON text with exactly one final LF and no other raw LF. Reject UTF-8 BOM, invalid UTF-8, duplicate JSON object keys, unknown keys, unsupported values, noncanonical numeric forms, unpaired surrogates, and records above a separately qualified byte cap. `schemaVersion` is integer `3`; do not parse v2 with the v3 validator. Filename remains `<lowercase UUID>.<six-digit sequence>.json`.

Canonical JSON `CJ(v)` is defined recursively: null/boolean/string use JSON scalar escaping; integer numbers must be safe integers and use base-10 without leading zero; objects sort keys by lexicographic UTF-16 code-unit order and emit `CJ(key):CJ(value)` without spaces; arrays preserve order. V3 does not admit floats, negative zero, `undefined`, byte objects, NaN, infinities, or implicit coercion. Binary payload bytes are canonical unpadded base64url with round-trip check; their exact SHA-256 is stored separately. Strings preserve code points and line endings; canonicalization does not normalize Unicode or newlines. Duplicate keys are rejected before conversion to a JavaScript object.

Exact record keys and types:

```ts
interface JournalV3Record {
  schemaVersion: 3;
  operationId: LowercaseCanonicalUuid;
  sequence: SafeIntegerGE0;
  previousDigest: Sha256 | null;
  event: EventNameV3;
  timestamp: CanonicalUtcInstant; // YYYY-MM-DDTHH:mm:ss.sssZ
  intentDigest: Sha256;
  payload: ExactEventPayload;
  recordDigest: Sha256;
}
```

Every field is mandatory. `intentDigest` is the same on every record and equals `H("intent", full intent payload)`. Sequence starts at zero and increments by one; first event is intent with null previous digest; later records reference the immediately preceding record digest. A UTC timestamp is diagnostic and is not trusted for ordering or materiality.

### 3.2 V3 intent and other payload schemas

V3 retains the event names and operational meaning above, with these exact payload key sets. Shared v2 payload shapes are reused without weakening their v2 validations. Any type/value refinement must be identical or stricter and explicitly represented by v3.

`intent` keys: `{planDigest, sourceDigest, sourceIdentity, vaultAndStorageScope, target, assets, directories, publicationSequence, privateStorage, scopeBinding, effects}`. The first nine fields retain the exact v2 nested shapes and constraints. `scopeBinding` is exactly `{contractVersion, logicalVaultId, policyRevision, discoveryRevision, assetScope, profileDestinationScopes, physical}`. `contractVersion` is `1`; revisions are nonempty canonical opaque revision strings; `logicalVaultId` is an opaque selected-vault identifier; `assetScope` is exactly `{logicalRoot, policyDigest, physicalIdentity}`; `profileDestinationScopes` is an array sorted by profile stable ID, each exactly `{profileId, logicalRoot, policyDigest, physicalIdentity}`; `physical` is the v2 trusted vault scope plus a sorted `rootObservations` array. Root observations each have exact `{role, logicalPath, state, device, inode, filesystem, mountIdentity}` keys; `state` is `present | absent`, and device/inode/filesystem/mount identity are explicit strings or null as constrained by state. No root alias is silently collapsed; aliases share one physical identity but preserve all logical role associations.

`effects` is an ordered exact array of unique effect records. Effect keys are `{effectId, kind, logicalRoot, path, contentDigest, expectedState, annotationIdentities}`. `effectId` is the domain-separated hash of the other canonical fields; `kind` is `asset-create | asset-reuse | note-create | note-append | directory-create`; `expectedState` is `absent | exact-digest | exact-preimage`; content digest is SHA-256 or null only for directory creation; identities are a sorted array of stable identities. Every legacy v2 `assets`, `directories`, `target` and `publicationSequence` entry must bijectively correspond to the effects permitted for that operation. V3 requires all representations to agree; there is no “best effort” reconciliation.

Other v3 payload exact keys/types:

| Event | V3 payload contract |
|---|---|
| `staged-asset`, `staged-note` | v2 keys; path and destination canonical vault-relative/private-relative paths as applicable; digest SHA-256; device/inode canonical unsigned decimal strings |
| `directory-create-intent` | v2 keys; `expected` exactly `absent`; path must equal a declared directory effect |
| `directory-created` | v2 keys; identity must be the recorded transition for its declared scope root |
| `asset-reused-verified` | v2 keys; digest equals one `asset-reuse` effect |
| `publication-intent` | v2 keys; kind is asset/note; destination, digest and stage must match a unique create effect and staged record |
| `published` | v2 keys; exact matching pending publication and staged object device/inode/digest |
| `staging-retire-intent` | v2 keys; exact owned stage path/digest; one pending retirement per stage |
| `staging-retired` | v2 key; must close an exact pending retirement |
| `append-intent` | v2 keys; exact target path, preimage, intended payload and their SHA-256 values |
| `append-runtime-error` | v2 keys; booleans required; can only follow append intent and prevents completion |
| `append-verified` | v2 keys; exact append target and intended digest; unique |
| `postconditions-verified` | v2 keys; note/digest equal intent; assetCount equals effect count for asset effects; all declared effects established and no pending transitions |
| `unresolved` | v2 keys; error nonempty and boolean permanent-change flag; terminal for operation execution |
| `complete` | v2 keys; only after valid postconditions; all effects established in publication order; no pending transitions or earlier unresolved |
| `operator-artifact-retirement` | v2 keys; exact owned private stage identity plus current report/evidence digests and rationale of at least 8 trimmed characters |
| `operator-resolution` | v2 keys plus optional `artifact` only for `retire-proven-private-stage`; decisions and digests match current report; distinct final record, never rewrites history |

### 3.3 Transitions and empty effects

Every history starts with `intent`. After that, append only a v2-compatible event that is justified by a unique intent effect and current state. Directory creation intent must precede its matching created event. Stage must precede publication intent, which precedes published. Reuse must be verified before dependent note operation. All required assets establish before note publication/append. Append intent precedes exactly one verified or runtime-error outcome. All effects settle before postconditions. `complete` follows postconditions and is terminal. `unresolved` may terminate at any failure point and cannot be followed by completion. Interrupted nonterminal histories remain interrupted; they are never promoted by current observation. Operator artifact retirement is nonterminal and tied to a stage; operator resolution is the only accepted final resolution after per-artifact decisions are accounted for. No event can be repeated where its effect is unique; event multiplicity is bounded by declared effects.

**Empty effects recommendation:** an operation with zero permanent filesystem effects (authoritative noop, preview, refusal or cancellation before intent) writes no journal record. It may still have an in-memory plan digest and outcome. V3 `intent.effects` must therefore be nonempty; a directory creation counts as an effect. This avoids meaningless intent/complete histories and keeps `managedMutationEligible` semantics tied to consequential operations. If future requirements need durable audit of no-effect operations, use a separate non-WAL audit record/schema; do not overload the transaction journal. Operator decision requested: accept this explicit non-journal semantics.

### 3.4 Digest domains

Let `H(d,x) = lowercaseHex(SHA256(UTF8("OM6-N44-I00/" + d + "/v3\\n") || CJ(x)))`.

| Domain | Input |
|---|---|
| `record` | Exact unsigned envelope excluding `recordDigest` |
| `intent` | Entire exact intent payload including scopeBinding and effects |
| `effect` | Effect object excluding effectId |
| `scope` | Exact scopeBinding excluding no fields |
| `source` | Canonical accepted source digest input and retrieval completeness evidence |
| `payload` | Exact final note/asset bytes digest records; bytes hashed raw before representing as text |
| `diagnosis` | Ordered record digests plus complete current note, asset, directory, scope, private-artifact observations |
| `root-set` | Sorted logical root roles, policy revisions, canonical paths and physical identities |

`previousDigest` links the prior `record` digest. The hash chain detects accidental/inconsistent changes and binds the record sequence; it does not authenticate an operator or defend against an attacker able to rewrite all records. Filesystem identity is separately observed and never inferred from a hash.

Executable synthetic golden values are in `persistence-vectors.json`; source is `SUPPLEMENT-PERSISTENCE-VECTORS.mjs`. This is a small executable contract probe, not a production validator and not a substitute for full event transition qualification.

## 4. Historical v2 classification (E02)

V2 scope evidence is `intent.vaultAndStorageScope` with exact keys `{root, rootDevice, rootInode, filesystemType, mount, scopes}`. N4.3 records physical pins as `scopes[relativeScopePath] = "device:inode:mountIdentity"` or null for a trusted absent root. `directory-created` events can evidence an authorized absent-to-present transition, with device/inode. The journal intent separately carries exact relative asset paths and note/directory paths. V2 does **not** contain a generalized configuration revision, scope policy digest, logical aliases, or explicit asset-root contract version.

For the accepted N4.3 frozen implementation, an old v2 asset root is derivable as `998-Media` only if every asset path is exactly under that root and the accepted N4.3 path policy confirms that convention. This is not a guess from current settings: it is the historical implementation contract. For a record with assets, reconstruct physical root evidence only if `scopes["998-Media"]` is present and either (a) its recorded pin matches current observed root identity, or (b) it is null and one validated, ordered `directory-created` transition establishes the same root's current device/inode, with vault/mount and all path evidence consistent. Later v2 asset paths may not point outside that historical root. For no-asset histories, do not invent an asset root; scope is limited to the recorded vault/literature/private-storage observations.

| Synthetic/history shape | Classification rule | State/result |
|---|---|---|
| Schema-valid terminal `complete`; all required record/digest/effect history valid | Historical completion is retained even if later ordinary note bytes change; current observation incompleteness separately blocks new mutation | `completed`; `confirmed-complete` only if scope identity remains valid, else `indeterminate` |
| Valid nonterminal intent or effects, no `complete` | Compare only recorded preimage/postimage and operation-owned device/inode/stage evidence | `interrupted`; classify no/partial/intended/divergent/indeterminate; never infer completion |
| Terminal `unresolved` | Same evidence classification, retained unresolved state | `unresolved`; blocks new managed mutation |
| V2 asset paths within `998-Media`, scope key present and matching pin | Reconstructable historical root under accepted v2 source convention | Classify according to terminal and object evidence |
| V2 `998-Media` recorded null, matching ordered `directory-created` transition | Reconstructable absent→present root transition if no replacement/substitution and mount/vault agree | Classify; incomplete independent directory observation still blocks mutation |
| Assets path outside `998-Media`; missing root key; no matching transition; multiple contradictory transitions | Root contract cannot be reconstructed | `invalid-or-unsupported` or `indeterminate`; block |
| Scope pin differs, root is replaced, alias/physical identity is ambiguous, relevant object unreadable | Evidence cannot establish same historical object/scope | `indeterminate`; no resolution/unblock |
| Bad chain, duplicate/sequence gap, wrong digest, wrong operation filename, unknown schema/event, malformed payload | Unsupported or malformed record | `invalid-or-unsupported`; preserve bytes, block |
| Valid completed history but later root settings differ | Preserve historical completion; do not use old record to authorize new-root writes. New operation needs current scope | historical status retained; current operation independently blocked until fresh admission |

No production recovery directory was enumerated. Existing repository fixtures cover the first, second, malformed, unsupported, unreadable and changed-root categories above. Additional synthetic vectors cover a missing root scope, replacement, ambiguous alias, unreadable evidence and completed-versus-interrupted distinction in `persistence-vectors.json`; these are model-level vectors only. Operator decision: accept `998-Media` as the sole v2 historical logical asset root, with all missing or contradictory physical scope evidence fail-closed, or specify a separately evidenced legacy exception. No v2 rewrite/migration is authorized.

## 5. D34 lifecycle and scope contract (E03)

### 5.1 Proposed representation

Persistent discovery configuration is an ordered canonical map of logical scope entries:

```ts
interface DiscoveryScopeV1 {
  contractVersion: 1;
  logicalVaultId: string;
  revision: string; // monotonic safe integer serialized decimal, increment on any semantic change
  roots: Array<{
    rootId: string; // stable opaque UUID, retained across rename
    logicalPath: string; // canonical vault-relative NFC path
    lifecycle: 'active-profile' | 'disabled-profile' | 'retained-former';
    profileId: string | null;
    policyRevision: string;
  }>;
}
```

Store `roots` sorted by `rootId`; reject duplicate rootId and noncanonical spelling. Revision increments exactly once for each accepted semantic transition (add/remove/retire/path/lifecycle/profile association); UI label-only rename does not increment. Destination-policy changes increment policy revision and the discovery revision if they change discovery membership. Revision is a concurrency token, not a security primitive. Physical observations are ephemeral operation evidence, not persisted as authority.

Per-operation `ObservedScopeV1` is derived from the stored scope plus trusted filesystem observations. It contains scope digest, revision, roots in canonical order, and for each root: lexical path, resolved canonical path, path-component identities, final device/inode, filesystem/mount identity, present/absent, complete/error status, and all aliases found within the bounded configured roots. Alias identity uses `(device,inode,mountIdentity)` plus component chain, never path text alone. Do not collapse logical roles when two roots identify the same physical object.

### 5.2 Lifecycle and observation

| Action | Discovery roots | Destination authority | Required behavior |
|---|---|---|---|
| Create profile | Add root active | Validate and add selected destination | Validate syntax, scope overlap and physical safety before commit |
| Disable profile | Retain root as disabled-profile | Withdraw destination | Continue discovery and deduplicate physical notes |
| Re-enable | Keep root, active lifecycle | Revalidate destination | Fresh complete observation before admission |
| Rename profile | Root/path stable | Stable | Display metadata only; no identity/scope change |
| Change root | Add new and retain old root | New validated destination | Increment revision once; both scopes observed until old root is explicitly retired |
| Delete profile | Retain former root | Withdraw destination | No silent loss of discovery responsibility |
| Retire root | Remove only after evidence gate | Grants none | Explicit operator intent plus complete observation and verified no managed identities in root; see §5.4 |

Every identity decision requiring uniqueness waits for complete observation of all roots whose scope can contain that identity. A found duplicate does not excuse an unreadable relevant root. Deduplicate physical notes by physical object/path identity for enumeration while preserving their logical root associations; duplicate managed identities at distinct physical files are a conflict, not deduplicated as one note. All candidates, including aliases/hard links where supported by the qualified platform, must be classified. No global uniqueness outside configured discovery scope is claimed.

Root path normalization: vault-relative `/` form; no absolute/root/empty path, `.`/`..`, empty components, backslash, control/NUL, scheme/drive prefix; NFC required; reject if normalization would change stored spelling. Use component-aware equality/ancestor checks in both directions for overlap. Case/NFC collision key follows existing N4.3 behavior, but collision detection is an engineering safety heuristic and not a universal filesystem equivalence claim.

### 5.3 Logical and physical scope

Logical scope answers “which configured roots must be inspected?” Physical scope answers “which actual filesystem objects were inspected?” Keep these independent and both mandatory. `AssetScopeV1` for writes is one global `{contractVersion:1, logicalRoot, policyDigest}`; D34 discovery roots may be many and are not write roots. Physical identities are bound separately. Discovery retention never grants asset/note mutation authority.

Protect from overlap (equal or ancestor/descendant in either direction): vault root; actual Obsidian config/plugin private storage, recovery and staging; all enabled profile destination roots; and any system-defined protected path from the accepted N4.3 boundary. Reject symlink roots, symlink components, path escapes and unqualified mount crossings. A root that cannot be safely inspected is incomplete/unsafe, not absent. Overlap among discovery roots is allowed only if the observer can enumerate deterministically once and attach each object to every logical root; otherwise refuse the affected operation. Discovery roots must be physically within the selected vault and satisfy the N4.3 filesystem/mount policy.

Protected-storage rules are platform-derived and never user-editable: plugin recovery/staging must remain under actual Obsidian config/plugin locations. User asset-root configuration may not overlap them. If configuration changes make a previously safe protected interaction ambiguous, refuse all dependent mutation and preserve existing data; no relocation, deletion, or automatic repair.

### 5.4 Retirement evidence

Retirement is a distinct confirmed configuration operation. Required evidence: current scope revision; root logical and physical identity; complete bounded recursive enumeration; every Markdown note readable and structurally inspected by the accepted managed-identity parser; all non-Markdown and unreadable entries classified; no managed source/annotation identity in the root; no ambiguous alias/overlap; no active destination points there; no outstanding journal/staging effect references it; and protected-storage checks pass. Review digest binds this evidence. At confirmation, reobserve under same-vault coordinator and reject stale revision/digest or any difference. Then append a durable configuration change removing the root and increment revision. If any observation is incomplete, unsafe, ambiguous, identity-bearing or unavailable, retirement is refused and responsibility retained. Identity-bearing roots have no automatic “force retire”; operator may resolve contents through a separately authorized migration/retirement design.

Technical proposal above requires operator acceptance, especially (a) whether retirement may ever proceed after an operator explicitly acknowledges surviving managed identities, (b) whether hard-link aliases are supported in discovery, and (c) what bounded enumeration/resource limit supports “complete.” This investigation did not execute a reconfiguration or retirement transaction.

## 6. E04 generalized scope binding

One immutable scope snapshot is created at policy validation and passed by identity/value through these boundaries:

1. **Policy:** normalized active destination roots, global asset root, persistent discovery roots and config/discovery revisions; reject invalid overlap.
2. **Discovery:** enumerate exactly scope roots; produce complete observations with logical root associations, physical object identities and observation digest; incomplete relevant observation is a refusal.
3. **Planning:** bind scope digest/revisions and observation digests into planner input and output. A plan cannot be repaired/rebased when stale.
4. **Admission:** under same-vault coordinator, freshly compare settings revisions, roots, physical identities and complete observations; require plan binding exact match and recompute destination/effects. Any changed revision is stale/refused/replanned before intent.
5. **Durable intent (v3):** include exact logical scope version/revisions, canonical asset root, profile destinations, physical vault and root observations, policy/scope digests, effect list and ordered exact bytes/effect binding. Intent is the first durable record; after it begins, scope cannot be substituted. Record all aliases relevant to interpretation.
6. **Execution/recovery:** transaction consumes admitted immutable binding only. Recovery validates recorded logical scope under v3 schema and checks current physical continuity. A scope change never authorizes lookup in a new root for old effects. Missing, moved, replaced, inaccessible or ambiguous historical roots are indeterminate; permanent effects are preserved. New mutations require a fresh current-scope plan/admission after resolved history.

V2 does not have enough logical revision metadata to support these guarantees generally; use only the narrow historical derivation in §4. Current N4.3 `vaultAndStorageScope.scopes` observes physical roots but current recovery selects authorized asset root from current physical context. E04 implementation must remove that configuration substitution for v3 and must not pretend it can restore v2 logical revisions.

## 7. Synthetic experiments and executable vectors

Commands, all run from `/tmp/om6-n44-i00.rTlOsbRn`:

```sh
node SUPPLEMENT-PERSISTENCE-VECTORS.mjs > persistence-vectors.json
node SUPPLEMENT-SCOPE-EXPERIMENT.mjs > scope-experiment.json
```

The journal vectors accepted canonical object-key reorder, preserved array order, validated a chained synthetic intent/postconditions/complete history, and rejected payload tampering, v2 as v3, empty-effects intent, missing scope, unknown payload keys and complete-without-postconditions. These validate the probe's proposal only. They are not tests against canonical implementation.

The disposable real-filesystem fixture observed `Media/Zotero` and a `Media/./Zotero` lexical alias resolving to the same path and device/inode; component-aware overlap detected nested roots and protected ancestor cases. A symlink root had its own symlink inode and resolved target, supporting the proposed explicit symlink-root refusal. Fixture was removed in `finally`; generated JSON contains only synthetic IDs/paths and local device/inode data. Limitations: one Linux Btrfs temp filesystem; no Obsidian adapter, actual config tree, mount crossing, hard-link fixture, Windows/macOS behavior, concurrent mutation, exhaustive aliases, or production data. The experiment establishes mechanism feasibility, not policy acceptance or universal filesystem semantics.

## 8. Downstream qualification requirements

- **I01:** settings migration/default AssetScopeV1; D34 create/disable/re-enable/rename/root change/delete/retirement; persisted revision increments; invalid overlap and protected-storage rejection.
- **I03:** generalized discovery, scope-aware planner and physical observation; duplicate identity, root aliases/overlap, missing/inaccessible root, root switch at intent boundary; no mutation before complete composed qualification.
- **I04/I05:** source and asset evidence binds exact source bytes and scope; R02 separate assignment remains required; v3 renderer payload relationship is not tested here.
- **I06:** admission and persistence bind exact v3 scope/effects/payload; test policy changes before intent, stale revision, unavailable source/root, scope replacement and post-intent restart.
- **I09:** composed synthetic v2/v3 journal/recovery, mixed histories, collisions, directory-root creation, cross-profile overlap, disabled/former roots, retirement and protected storage; exact baseline regression and independent review.
- **I10:** separately authorized post-cutover evidence on named revision, no parallel writer, completed original-baseline and composed qualification, restoration/custody evidence.
- **I11/N4.5:** actual Obsidian/Electron filesystem, plugin unload/restart, config/plugin storage, platform mount/alias and host behavior under separate entry/exit gate. This supplement supplies no I11 evidence.

## 9. Operator decisions and blockers

1. Accept or revise v3 canonical JSON and the eight digest domains; confirm SHA-256 integrity is sufficient for this journal's threat boundary.
2. Accept empty effects as no journal record; directory creation counts as an effect.
3. Accept the exact `scopeBinding` and effect list in v3 intent, and whether device/inode/mount identities belong in `scopeBinding.physical` exactly as proposed.
4. Accept narrow v2 root derivation: only `998-Media` under the frozen N4.3 contract and only with corroborating recorded `scopes` evidence; otherwise fail closed. Decide whether any evidenced legacy exceptions exist.
5. Accept D34 retirement refusal whenever managed identities survive, with no override, or define a separate explicit acknowledged-retention policy.
6. Decide hard-link alias treatment and a defensible upper bound for complete root enumeration.
7. Accept protected-storage overlap as a hard refusal for any configured asset/discovery/destination root, even if roots are currently empty.

Until these decisions and independent review close, E01–E04 remain open. Nothing here authorizes implementation, migration, production recovery, canonical edits, publication or I01–I11.

## 10. Preservation verification and evidence inventory

Canonical Zotero remains at commit `375c1979a2f98a26d7dfd76c1152ad9f55930ead`, tree `60d9d2961831fe507f01dd2d2a8eb09d5717de1e`; index and worktree remain clean. Canonical JoelOS remains at commit `c0e4aa5ec0972eca0be83ede85a8edba52bc58c7`, tree `10c6e359a4c94b4aa2e31a96f2149880500b2b22`; the prior modified, deleted, submodule and untracked state remains unchanged. No writes to either canonical repository or dependency directory were attempted. No source install, network retrieval, production record access, migration or recovery transaction occurred.

New evidence files: this supplement; `SUPPLEMENT-PERSISTENCE-VECTORS.mjs`; `persistence-vectors.json`; `SUPPLEMENT-SCOPE-EXPERIMENT.mjs`; `scope-experiment.json`. New checksum inventory: `SUPPLEMENT-SHA256SUMS`, covering those files plus the retained prior `SHA256SUMS` and prior review package/stop report. All prior evidence remains intact. The generated manifest itself is excluded from its own checksum set; its SHA-256 is reported in the handoff.
