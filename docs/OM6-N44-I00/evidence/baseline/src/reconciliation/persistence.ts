import { createHash } from 'crypto';
import { assetObservationDigest, planBatch, planImport, repositoryObservationDigest, sourceObservationDigest, sourceRevisionFingerprint } from './engine';
import { ExistingNote, ExecutionPrecondition, NormalizedSource, ReconciliationPlan, RepositorySnapshot, SourceIdentity } from './types';

export interface FreshAdmissionObservation {
  source: NormalizedSource;
  repository: RepositorySnapshot;
  /** Required when the plan contains asset-repository-complete. */
  assets?: { complete: boolean; errors: string[]; unavailable: string[]; entries: ExistingNote[]; bytes: Record<string, Uint8Array> };
}
export interface AdmissionRequest {
  plan: ReconciliationPlan;
  /** Original source snapshot used to produce the plan. Mutation requests require it. */
  source?: NormalizedSource;
  /** Other original plans in the same N4.2 batch; targets are derived from the plans. */
  batch?: Array<{ plan: ReconciliationPlan; source: NormalizedSource }>;
  /** Prepared payload exists for later increments; it grants no mutation authority here. */
  noteBytes?: Uint8Array;
  assets?: ReadonlyArray<{ path: string; bytes: Uint8Array; digest: string }>;
}
export type ExecutionResult = { status: 'admitted' | 'noop' | 'refused' | 'cancelled' | 'committed' | 'unresolved'; message: string; mutation: 'disabled' | 'completed' | 'unresolved'; path?: string; operationId?: string };
export interface FreshAdmissionReader {
  observe(identity: SourceIdentity, signal?: AbortSignal): Promise<FreshAdmissionObservation>;
  /** Optional physical containment of planner-authorized targets after logical revalidation. */
  validatePlans?(plans: ReconciliationPlan[], signal?: AbortSignal): Promise<void>;
  readonly vaultIdentity?: object;
}
export interface ExecutionStore {
  execute(request: AdmissionRequest, signal?: AbortSignal): Promise<ExecutionResult>;
}
export interface LockedAdmission {
  request: AdmissionRequest;
  plans: ReconciliationPlan[];
  observations: FreshAdmissionObservation[];
  signal?: AbortSignal;
}
export type AuthorizedTransaction = (admission: LockedAdmission) => Promise<void>;
export interface RuntimeExecutionAuthority {
  readonly vaultIdentity: object;
  readonly process: { editableState(path: string): Promise<'closed' | 'open-editable' | 'unknown'>; process(path: string, callback: (current: string) => string): Promise<void> };
}

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function cloneSnapshot<T>(value: T, seen = new WeakMap<object, unknown>(), depth = 0): T {
  if (depth > 80) throw new Error('Request nesting exceeds the supported limit');
  if (value instanceof Uint8Array) return new Uint8Array(value) as T;
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) throw new Error('Cyclic execution request');
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value) ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new Error('Execution request contains an unsupported object');
  // Null-prototype dictionaries keep an own `__proto__` key as inert data.
  const output: unknown[] | Record<string, unknown> = Array.isArray(value) ? [] : Object.create(null) as Record<string, unknown>;
  seen.set(value, output);
  if (Array.isArray(value)) for (const item of value) (output as unknown[]).push(cloneSnapshot(item, seen, depth + 1));
  else for (const [key, item] of Object.entries(value as Record<string, unknown>)) (output as Record<string, unknown>)[key] = cloneSnapshot(item, seen, depth + 1);
  seen.delete(value);
  return output as T;
}
function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function owns(value: object, key: string): boolean { return Object.prototype.hasOwnProperty.call(value, key); }
function validDigest(value: unknown): value is string { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }
function validIdentity(value: unknown): value is SourceIdentity {
  return isRecord(value) && typeof value.citekey === 'string' && value.citekey.length > 0 && typeof value.uri === 'string' && value.uri.length > 0 && (value.itemKey === null || typeof value.itemKey === 'string');
}
function validPlanSummary(plan: Record<string, unknown>): boolean {
  if (!isRecord(plan.source)) return false;
  const source = plan.source as Record<string, unknown>;
  if (!['citekey', 'uri', 'itemKey'].every((key) => source[key] === null || typeof source[key] === 'string')) return false;
  if (!(plan.existingNote === null || typeof plan.existingNote === 'string') || !Array.isArray(plan.differences) || !plan.differences.every((value) => typeof value === 'string') || !Array.isArray(plan.conflicts) || !plan.conflicts.every((value) => typeof value === 'string') || !Array.isArray(plan.requiredDirectories) || !plan.requiredDirectories.every((value) => typeof value === 'string')) return false;
  if (!isRecord(plan.annotations)) return false;
  const annotations = plan.annotations as Record<string, unknown>;
  if (!['added', 'unchanged', 'changed', 'deleted', 'invalid', 'indeterminate'].every((key) => Array.isArray(annotations[key]) && (annotations[key] as unknown[]).every((change) => isRecord(change) && typeof change.identity === 'string' && (change.existing === undefined || typeof change.existing === 'string') && (change.reason === undefined || typeof change.reason === 'string')))) return false;
  return Array.isArray(plan.assets) && plan.assets.every((asset) => isRecord(asset) && typeof asset.identity === 'string' && (asset.destination === null || typeof asset.destination === 'string') && (asset.permanentLink === null || typeof asset.permanentLink === 'string') && ['create', 'reuse', 'conflict', 'missing'].includes(String(asset.operation)) && (asset.digest === null || typeof asset.digest === 'string'));
}
function planSemantic(plan: ReconciliationPlan): unknown {
  const annotations = plan.annotations;
  const annotationGroups = Object.fromEntries((['added', 'unchanged', 'changed', 'deleted', 'invalid', 'indeterminate'] as const).map((group) => [group, annotations[group].map((entry) => ({ identity: entry.identity, existing: entry.existing, reason: entry.reason, currentRevision: entry.current ? sourceRevisionFingerprint(entry.current) : null }))]));
  return {
    action: plan.action,
    executable: plan.executable,
    source: { citekey: plan.source.citekey, uri: plan.source.uri, itemKey: plan.source.itemKey },
    existingNote: plan.existingNote,
    destination: plan.destination,
    annotations: annotationGroups,
    differences: plan.differences,
    assets: plan.assets.map((asset) => ({ identity: asset.identity, destination: asset.destination, permanentLink: asset.permanentLink, operation: asset.operation, digest: asset.digest })),
    requiredDirectories: plan.requiredDirectories,
    conflicts: plan.conflicts,
    sessionTime: plan.action === 'refuse' ? undefined : plan.sessionTime,
    operations: plan.action === 'refuse' ? undefined : plan.operations,
    preconditions: 'preconditions' in plan ? plan.preconditions.map((condition) => condition.kind === 'batch-collision-free' ? { ...condition, paths: [...condition.paths].sort((left, right) => left < right ? -1 : left > right ? 1 : 0) } : condition) : undefined,
  };
}
function validPrecondition(value: unknown): boolean {
  if (!isRecord(value) || typeof value.kind !== 'string') return false;
  switch (value.kind) {
    case 'repository-complete': case 'asset-repository-complete': return typeof value.root === 'string' && validDigest(value.sha256);
    case 'note-identity-and-digest': return typeof value.path === 'string' && typeof value.citekey === 'string' && typeof value.uri === 'string' && validDigest(value.sha256);
    case 'destination-absent': case 'asset-absent': return typeof value.path === 'string' && !!value.path;
    case 'asset-digest': return typeof value.path === 'string' && !!value.path && validDigest(value.sha256);
    case 'source-revision': return typeof value.citekey === 'string' && !!value.citekey && typeof value.uri === 'string' && !!value.uri && validDigest(value.sha256);
    case 'contained-path': return typeof value.path === 'string' && !!value.path && typeof value.root === 'string' && !!value.root && value.symlinkCheckRequired === true;
    case 'directory-state': return typeof value.path === 'string' && !!value.path && typeof value.root === 'string' && !!value.root && (value.state === 'absent' || value.state === 'existing-directory');
    case 'batch-collision-free': return Array.isArray(value.paths) && value.paths.every((path) => typeof path === 'string' && !!path);
    default: return false;
  }
}
function planShapeError(request: AdmissionRequest, requirePayload = true): string | null {
  if (!isRecord(request) || !owns(request, 'plan')) return 'Execution request must own its plan property';
  const plan = request.plan as unknown;
  if (!isRecord(plan)) return 'Execution request has no valid plan';
  if (!validPlanSummary(plan)) return 'Plan summary is malformed';
  if (!['create', 'append', 'noop', 'refuse'].includes(String(plan.action))) return 'Unsupported plan action';
  if (plan.action === 'refuse') {
    if (plan.executable !== false || plan.destination !== null || 'operations' in plan || 'preconditions' in plan || 'sessionTime' in plan) return 'Malformed refusal plan';
    return null;
  }
  if (plan.executable !== true || typeof plan.destination !== 'string' || !plan.destination || !Array.isArray(plan.preconditions) || !plan.preconditions.every(validPrecondition)) return 'Malformed executable plan';
  if (!isRecord(plan.operations) || !Array.isArray(plan.operations.assets)) return 'Malformed plan operations';
  if (plan.action === 'noop') {
    if (plan.operations.note !== 'none' || plan.operations.assets.length !== 0 || plan.operations.session !== null || plan.sessionTime !== null) return 'Inconsistent no-op plan';
    return null;
  }
  if (plan.operations.note !== plan.action || plan.operations.session !== plan.sessionTime || !(plan.sessionTime === null || (typeof plan.sessionTime === 'string' && Number.isFinite(Date.parse(plan.sessionTime))))) return 'Inconsistent mutation operations';
  if (!validIdentity(plan.source) || !request.source || !validIdentity(request.source.identity) || plan.source.citekey !== request.source.identity.citekey || plan.source.uri !== request.source.identity.uri) return 'Mutation source identity does not match its plan';
  if (!isRecord(plan.annotations) || !Array.isArray(plan.annotations.added) || (plan.annotations.added.length > 0) !== (plan.sessionTime !== null)) return 'Session time does not match authorized additions';
  const requiredKinds = ['repository-complete', 'source-revision', 'batch-collision-free'];
  for (const kind of requiredKinds) if (plan.preconditions.filter((item: { kind: string }) => item.kind === kind).length !== 1) return `Missing or duplicate ${kind} precondition`;
  if (!plan.preconditions.some((item: { kind: string; path?: string }) => item.kind === 'contained-path' && item.path === plan.destination)) return 'Destination containment precondition is missing';
  const destinationConditions = plan.preconditions.filter((item: { kind: string }) => item.kind === 'destination-absent' || item.kind === 'note-identity-and-digest');
  if (destinationConditions.length !== 1 || destinationConditions[0].path !== plan.destination || (plan.action === 'create') !== (destinationConditions[0].kind === 'destination-absent')) return 'Destination precondition is missing or contradictory';
  if (plan.preconditions.find((item: { kind: string }) => item.kind === 'source-revision').citekey !== plan.source.citekey || plan.preconditions.find((item: { kind: string }) => item.kind === 'source-revision').uri !== plan.source.uri) return 'Source precondition identity mismatch';
  if (sourceObservationDigest(request.source) !== plan.preconditions.find((item: { kind: string }) => item.kind === 'source-revision').sha256) return 'Request source does not match the authorized source digest';
  const plannedAssets = plan.operations.assets;
  if (plan.preconditions.filter((item: { kind: string }) => item.kind === 'asset-repository-complete').length !== (plannedAssets.length ? 1 : 0)) return 'Asset repository precondition does not match planned assets';
  if (plannedAssets.some((asset: unknown) => !isRecord(asset) || typeof asset.path !== 'string' || !validDigest(asset.digest) || !['create', 'reuse'].includes(String(asset.operation)))) return 'Malformed planned asset operation';
  if (requirePayload) {
    if (!Array.isArray(request.assets) || request.assets.length !== plannedAssets.length) return 'Prepared assets do not match the plan';
    for (let index = 0; index < plannedAssets.length; index++) {
      const prepared = request.assets[index] as unknown;
      const planned = plannedAssets[index];
      if (!isRecord(prepared) || prepared.path !== planned.path || prepared.digest !== planned.digest || !(prepared.bytes instanceof Uint8Array) || digest(prepared.bytes) !== planned.digest) return 'Prepared asset binding is invalid';
    }
    if (!(request.noteBytes instanceof Uint8Array) || request.noteBytes.length === 0) return 'Prepared note bytes are missing';
    try { new TextDecoder('utf-8', { fatal: true }).decode(request.noteBytes); } catch { return 'Prepared note bytes are not valid UTF-8'; }
  }
  const assetConditions = plan.preconditions.filter((item: { kind: string }) => item.kind === 'asset-absent' || item.kind === 'asset-digest');
  if (assetConditions.length !== plannedAssets.length) return 'Asset state preconditions do not match operations';
  for (let index = 0; index < plannedAssets.length; index++) if (assetConditions[index].path !== plannedAssets[index].path || (plannedAssets[index].operation === 'create') !== (assetConditions[index].kind === 'asset-absent')) return 'Asset precondition is contradictory';
  const dirs = plan.preconditions.filter((item: { kind: string }) => item.kind === 'directory-state');
  if (!Array.isArray(plan.requiredDirectories) || new Set(dirs.map((item: { path: string }) => item.path)).size !== dirs.length || dirs.length !== plan.requiredDirectories.length || plan.requiredDirectories.some((path: unknown) => !dirs.some((item: { path: string }) => item.path === path))) return 'Directory preconditions do not match required directories';
  return null;
}

/** FIFO admission queue. Queued cancellation removes the waiter immediately. */
export class VaultExecutionCoordinator {
  private active = false;
  private waiters: Array<{ resolve: (release: (() => void) | null) => void; signal?: AbortSignal; abort?: () => void }> = [];
  private async acquire(signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return null;
    if (!this.active) { this.active = true; return this.releaseFactory(); }
    return new Promise((resolve) => {
      const waiter: { resolve: (release: (() => void) | null) => void; signal?: AbortSignal; abort?: () => void } = { resolve, signal };
      waiter.abort = () => { const index = this.waiters.indexOf(waiter); if (index >= 0) this.waiters.splice(index, 1); resolve(null); };
      signal?.addEventListener('abort', waiter.abort, { once: true });
      this.waiters.push(waiter);
    });
  }
  private releaseFactory(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      while (this.waiters.length) {
        const waiter = this.waiters.shift();
        if (!waiter) break;
        if (waiter.abort) waiter.signal?.removeEventListener('abort', waiter.abort);
        if (waiter.signal?.aborted) { waiter.resolve(null); continue; }
        waiter.resolve(this.releaseFactory());
        return;
      }
      this.active = false;
    };
  }
  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T | null> {
    const release = await this.acquire(signal);
    if (!release) return null;
    try { if (signal?.aborted) return null; return await work(); }
    finally { release(); }
  }
}

const coordinators = new WeakMap<object, VaultExecutionCoordinator>();
export function coordinatorForVault(vaultIdentity: object): VaultExecutionCoordinator {
  let coordinator = coordinators.get(vaultIdentity);
  if (!coordinator) { coordinator = new VaultExecutionCoordinator(); coordinators.set(vaultIdentity, coordinator); }
  return coordinator;
}

export class SafePersistenceStore implements ExecutionStore {
  private readonly coordinator: VaultExecutionCoordinator;
  constructor(vaultIdentity: object, private readonly observer: FreshAdmissionReader) {
    if (observer.vaultIdentity && observer.vaultIdentity !== vaultIdentity) throw new Error('Admission observer belongs to a different vault lifecycle');
    this.coordinator = coordinatorForVault(vaultIdentity);
  }
  isBoundToPhysicalObserver(observer: FreshAdmissionReader): boolean { return this.observer === observer; }
  async execute(input: AdmissionRequest, signal?: AbortSignal): Promise<ExecutionResult> {
    return this.executeInternal(input, null, signal);
  }
  async executeControlled(input: AdmissionRequest, authority: RuntimeExecutionAuthority, transaction: AuthorizedTransaction, signal?: AbortSignal): Promise<ExecutionResult> {
    if (!this.observer.validatePlans || !this.observer.vaultIdentity) return { status: 'refused', mutation: 'disabled', message: 'Controlled execution requires a vault-bound physical admission capability' };
    if (!authority || authority.vaultIdentity !== this.observer.vaultIdentity || !authority.process || typeof authority.process.editableState !== 'function' || typeof authority.process.process !== 'function') return { status: 'refused', mutation: 'disabled', message: 'Controlled execution requires a matching runtime process capability' };
    const result = await this.executeInternal(input, transaction, signal);
    if (result.status === 'admitted') return { ...result, mutation: 'disabled', message: 'Controlled transaction work settled under the vault coordinator; only ControlledPersistenceStore may report verified completion' };
    return result;
  }
  private async executeInternal(input: AdmissionRequest, transaction: AuthorizedTransaction | null, signal?: AbortSignal): Promise<ExecutionResult> {
    let request: AdmissionRequest;
    try { request = cloneSnapshot(input); }
    catch (error) { return { status: 'refused', mutation: 'disabled', message: `Malformed request: ${String(error)}` }; }
    let invalid: string | null;
    try { invalid = planShapeError(request, transaction === null); }
    catch (error) { return { status: 'refused', mutation: 'disabled', message: `Malformed request: ${String(error)}` }; }
    if (invalid) return { status: 'refused', mutation: 'disabled', message: invalid };
    if (request.plan.action === 'refuse') return { status: 'refused', mutation: 'disabled', message: 'Refusal plan has no execution authority' };
    if (request.plan.action === 'noop') return { status: 'noop', mutation: 'disabled', message: 'No-op plan has no storage or recovery side effects' };
    const plan = request.plan;
    const sourceSnapshot = request.source;
    if (!sourceSnapshot) return { status: 'refused', mutation: 'disabled', message: 'Mutation request omitted its source snapshot' };
    if (request.batch !== undefined && (!Array.isArray(request.batch) || !request.batch.every((member) => isRecord(member) && owns(member, 'plan') && owns(member, 'source')))) return { status: 'refused', mutation: 'disabled', message: 'Malformed batch container or member' };
    const batchMembers = [{ plan, source: sourceSnapshot }, ...(request.batch ?? [])];
    const identities = new Set<string>(); const uris = new Set<string>();
    for (const member of batchMembers) {
      let memberError: string | null;
      try { memberError = planShapeError(member, false); }
      catch (error) { memberError = `Malformed batch plan: ${String(error)}`; }
      if (memberError || member.plan.action === 'refuse' || !member.source || !validIdentity(member.source.identity) || member.plan.source.citekey !== member.source.identity.citekey || member.plan.source.uri !== member.source.identity.uri || member.plan.source.itemKey !== member.source.identity.itemKey) return { status: 'refused', mutation: 'disabled', message: memberError ?? 'Batch plan and source identity do not match' };
      const identityKey = JSON.stringify([member.source.identity.citekey, member.source.identity.uri]);
      const uri = member.source.identity.uri;
      if (identities.has(identityKey) || uris.has(uri)) return { status: 'refused', mutation: 'disabled', message: 'Batch contains duplicate exact source identity' };
      identities.add(identityKey); uris.add(uri);
      const sourcePrecondition = 'preconditions' in member.plan ? member.plan.preconditions.find((item): item is Extract<ExecutionPrecondition, { kind: 'source-revision' }> => item.kind === 'source-revision') : undefined;
      if (!sourcePrecondition || sourceObservationDigest(member.source) !== sourcePrecondition.sha256) return { status: 'refused', mutation: 'disabled', message: 'Batch source snapshot does not match its plan digest' };
    }
    const result = await this.coordinator.run(async () => {
      if (signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled before fresh observation' } as ExecutionResult;
      const observations: FreshAdmissionObservation[] = [];
      // Keep the vault queue until every started observation settles. Sequential reads
      // also prevent an orphaned sibling read after one member fails.
      for (const member of batchMembers) {
        if (signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled during read-only observation' } as ExecutionResult;
        try {
          const observed = await this.observer.observe(member.plan.source, signal);
          observations.push(cloneSnapshot(observed));
        } catch (error) {
          return { status: signal?.aborted ? 'cancelled' : 'refused', mutation: 'disabled', message: signal?.aborted ? 'Cancelled during read-only observation' : `Fresh observation failed: ${String(error)}` } as ExecutionResult;
        }
      }
      if (signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled during read-only observation' } as ExecutionResult;
      let refusal: string | null;
      const admittedPlans: { plans?: ReconciliationPlan[] } = {};
      try { refusal = this.validateFresh(batchMembers, observations, admittedPlans); }
      catch (error) { refusal = `Fresh observation is malformed: ${String(error)}`; }
      if (refusal) return { status: 'refused', mutation: 'disabled', message: refusal } as ExecutionResult;
      if (this.observer.validatePlans) {
        try { await this.observer.validatePlans(admittedPlans.plans ?? [], signal); }
        catch (error) { return { status: signal?.aborted ? 'cancelled' : 'refused', mutation: 'disabled', message: signal?.aborted ? 'Cancelled during physical admission' : `Physical admission refused: ${String(error)}` } as ExecutionResult; }
      }
      if (signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled after physical validation and before transaction authority' } as ExecutionResult;
      if (transaction) {
        try {
          await transaction({ request, plans: admittedPlans.plans ?? [], observations, signal });
          return { status: 'admitted', mutation: 'disabled', message: 'Controlled transaction callback settled under the vault coordinator; completion remains with its verifier', path: plan.destination } as ExecutionResult;
        }
        catch (error) { return { status: 'refused', mutation: 'disabled', message: `Transaction was refused before its journaled mutation boundary: ${String(error)}` } as ExecutionResult; }
      }
      return { status: 'admitted', mutation: 'disabled', message: 'Logical preconditions revalidated; physical and runtime mutation authority is disabled', path: plan.destination } as ExecutionResult;
    }, signal);
    return result ?? { status: 'cancelled', mutation: 'disabled', message: 'Cancelled while queued for vault admission' };
  }
  private validateFresh(members: Array<{ plan: ReconciliationPlan; source: NormalizedSource }>, observations: FreshAdmissionObservation[], admitted?: { plans?: ReconciliationPlan[] }): string | null {
    if (members.length !== observations.length || !members.length) return 'Fresh batch observation count is incomplete';
    const plannerInputs: Parameters<typeof planImport>[0][] = [];
    let commonRepositoryDigest: string | null = null;
    let commonAssetDigest: string | null = null;
    let needsAssetInventory = false;
    for (let index = 0; index < members.length; index++) {
      const member = members[index]; const observation = observations[index];
      if (!observation || !observation.repository || !Array.isArray(observation.repository.entries) || !observation.repository.observation || observation.repository.observation.complete !== true || !Array.isArray(observation.repository.observation.errors) || !Array.isArray(observation.repository.observation.unavailable) || observation.repository.observation.errors.length || observation.repository.observation.unavailable.length) return 'Fresh repository observation is incomplete or incoherent';
      if (!observation.source || !validIdentity(observation.source.identity) || observation.source.identity.citekey !== member.plan.source.citekey || observation.source.identity.uri !== member.plan.source.uri || observation.source.identity.itemKey !== member.plan.source.itemKey) return 'Fresh complete source identity is stale or malformed';
      const repositoryDigest = repositoryObservationDigest(observation.repository.entries);
      if (commonRepositoryDigest !== null && (observation.repository.root !== observations[0].repository.root || repositoryDigest !== commonRepositoryDigest)) return 'Batch repository observations are not coherent';
      commonRepositoryDigest = repositoryDigest;
      const needsAssets = 'preconditions' in member.plan && member.plan.preconditions.some((condition) => condition.kind === 'asset-repository-complete');
      needsAssetInventory ||= needsAssets;
      if (needsAssets && (!observation.assets || observation.assets.complete !== true || !Array.isArray(observation.assets.entries) || !isRecord(observation.assets.bytes) || !Array.isArray(observation.assets.errors) || !Array.isArray(observation.assets.unavailable) || observation.assets.errors.length || observation.assets.unavailable.length)) return 'Fresh batch asset observation is incomplete or omitted';
      if (observation.assets) {
        const currentAssetDigest = assetObservationDigest(observation.assets.entries, observation.assets.bytes);
        if (commonAssetDigest !== null && currentAssetDigest !== commonAssetDigest) return 'Batch asset observations are not coherent';
        commonAssetDigest = currentAssetDigest;
      }
      const memberPreconditions = 'preconditions' in member.plan ? member.plan.preconditions : [];
      const memberRepository = memberPreconditions.find((condition): condition is Extract<ExecutionPrecondition, { kind: 'repository-complete' }> => condition.kind === 'repository-complete');
      if (observation.repository.root !== memberRepository?.root) return 'Fresh repository root does not match a batch member plan';
      plannerInputs.push({ source: observation.source, repository: observation.repository, renderedDestination: member.plan.destination, now: 'sessionTime' in member.plan && member.plan.sessionTime ? member.plan.sessionTime : '2000-01-01T00:00:00.000Z', existingAssetPaths: observation.assets?.bytes, assetObservation: observation.assets ? { complete: observation.assets.complete, errors: observation.assets.errors, unavailable: observation.assets.unavailable, entries: observation.assets.entries } : undefined });
    }
    if (needsAssetInventory && observations.some((observation) => !observation.assets)) return 'Batch omitted a shared asset inventory';
    const freshPlans = planBatch(plannerInputs);
    if (freshPlans.length !== members.length) return 'Fresh planner returned an incomplete batch';
    for (let index = 0; index < members.length; index++) {
      const incoming = members[index].plan; const fresh = freshPlans[index];
      if (fresh.action === 'refuse') return 'Fresh accepted planner result refuses a batch member';
      const incomingSemantic = planSemantic(incoming) as Record<string, unknown>;
      const freshSemantic = planSemantic(fresh) as Record<string, unknown>;
      const changedFields = Object.keys(incomingSemantic).filter((key) => JSON.stringify(incomingSemantic[key]) !== JSON.stringify(freshSemantic[key]));
      if (changedFields.length) return `Fresh accepted planner result differs in ${changedFields.join(', ')}; batch member is stale or tampered`;
      const sourceCondition = 'preconditions' in incoming ? incoming.preconditions.find((item): item is Extract<ExecutionPrecondition, { kind: 'source-revision' }> => item.kind === 'source-revision') : undefined;
      if (!sourceCondition || sourceObservationDigest(observations[index].source) !== sourceCondition.sha256) return 'Batch source digest changed';
      const memberPreconditions = 'preconditions' in incoming ? incoming.preconditions : [];
      const repositoryCondition = memberPreconditions.find((item): item is Extract<ExecutionPrecondition, { kind: 'repository-complete' }> => item.kind === 'repository-complete');
      if (!repositoryCondition || commonRepositoryDigest !== repositoryCondition.sha256) return 'Batch repository digest changed';
      const assetCondition = memberPreconditions.find((item): item is Extract<ExecutionPrecondition, { kind: 'asset-repository-complete' }> => item.kind === 'asset-repository-complete');
      if (assetCondition && observations[index].assets && assetObservationDigest(observations[index].assets.entries, observations[index].assets.bytes) !== assetCondition.sha256) return 'Batch asset repository digest changed';
    }
    if (admitted) admitted.plans = freshPlans;
    return null;
  }
}
