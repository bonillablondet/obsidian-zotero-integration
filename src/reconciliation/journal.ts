import { createHash } from 'crypto';
import { constants } from 'fs';
import { open, readdir } from 'fs/promises';

/** Shared on-disk operation history contract for N4.3.3 and N4.3.4. */
export interface OperationJournalRecord {
  schemaVersion: 2;
  operationId: string;
  sequence: number;
  previousDigest: string | null;
  event: string;
  timestamp: string;
  payload: Record<string, unknown>;
  recordDigest: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST = /^[a-f0-9]{64}$/;
const EVENTS = new Set([
  'intent', 'staged-asset', 'staged-note', 'directory-create-intent', 'directory-created',
  'asset-reused-verified', 'publication-intent', 'published', 'staging-retire-intent',
  'staging-retired', 'append-intent', 'append-runtime-error', 'append-verified',
  'postconditions-verified', 'unresolved', 'complete', 'operator-artifact-retirement', 'operator-resolution',
]);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
function unsignedRecord(record: Omit<OperationJournalRecord, 'recordDigest'>): string {
  return JSON.stringify({ schemaVersion: record.schemaVersion, operationId: record.operationId, sequence: record.sequence, previousDigest: record.previousDigest, event: record.event, timestamp: record.timestamp, payload: record.payload });
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function requiredString(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function isDigest(value: unknown): value is string { return typeof value === 'string' && DIGEST.test(value); }
function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function validatePayload(event: string, payload: Record<string, unknown>): void {
  const requireStrings = (...keys: string[]) => { for (const key of keys) if (!requiredString(payload[key])) throw new Error(`Journal ${event} payload lacks ${key}`); };
  const schemas: Record<string, string[]> = {
    intent: ['planDigest', 'sourceDigest', 'sourceIdentity', 'vaultAndStorageScope', 'target', 'assets', 'directories', 'publicationSequence', 'privateStorage'],
    'staged-asset': ['path', 'destination', 'digest', 'dev', 'ino'], 'staged-note': ['path', 'destination', 'digest', 'dev', 'ino'],
    published: ['destination', 'digest', 'dev', 'ino'], 'directory-create-intent': ['path', 'expected'], 'directory-created': ['path', 'dev', 'ino'],
    'asset-reused-verified': ['path', 'digest'], 'publication-intent': ['stage', 'destination', 'digest', 'kind'],
    'staging-retire-intent': ['path', 'digest'], 'staging-retired': ['path'],
    'append-intent': ['path', 'preimage', 'preimageDigest', 'intended', 'intendedDigest'],
    'append-runtime-error': ['path', 'error', 'observedPostimage', 'observedPreimage'],
    'append-verified': ['path', 'digest'], 'postconditions-verified': ['note', 'digest', 'assetCount'],
    unresolved: ['error', 'permanentTargetsMayHaveChanged'], complete: ['note', 'digest'],
    'operator-resolution': ['decision', 'reportDigest', 'evidenceDigest', 'rationale'],
    'operator-artifact-retirement': ['path', 'digest', 'dev', 'ino', 'reportDigest', 'evidenceDigest', 'rationale'],
  };
  const allowed = schemas[event];
  if (!allowed || Object.keys(payload).some((key) => !allowed.includes(key)) || allowed.filter((key) => !Object.prototype.hasOwnProperty.call(payload, key) && !(event === 'operator-resolution' && key === 'artifact')).length) {
    // operator-resolution has one optional artifact field handled below.
    if (!(event === 'operator-resolution' && exactKeys(payload, ['decision', 'reportDigest', 'evidenceDigest', 'rationale', 'artifact']))) throw new Error(`Journal ${event} payload has missing or unsupported fields`);
  }
  switch (event) {
    case 'intent': {
      requireStrings('planDigest', 'sourceDigest');
      if (!isDigest(payload.planDigest) || !isDigest(payload.sourceDigest) || !record(payload.sourceIdentity) || !exactKeys(payload.sourceIdentity, ['citekey', 'uri', 'itemKey']) || !requiredString(payload.sourceIdentity.citekey) || !requiredString(payload.sourceIdentity.uri) || !(payload.sourceIdentity.itemKey === null || typeof payload.sourceIdentity.itemKey === 'string') || !record(payload.target) || !exactKeys(payload.target, ['path', 'action', 'expected', 'preimage', 'preimageDigest', 'intended', 'intendedDigest', 'planPreimageDigest']) || !Array.isArray(payload.assets) || !Array.isArray(payload.directories) || !Array.isArray(payload.publicationSequence) || !record(payload.vaultAndStorageScope) || !exactKeys(payload.vaultAndStorageScope, ['root', 'rootDevice', 'rootInode', 'filesystemType', 'mount', 'scopes']) || !record(payload.privateStorage) || !exactKeys(payload.privateStorage, ['recovery', 'staging']) || !requiredString(payload.privateStorage.recovery) || !requiredString(payload.privateStorage.staging)) throw new Error('Malformed journal intent payload');
      const scope = payload.vaultAndStorageScope;
      if (!requiredString(scope.root) || !requiredString(scope.rootDevice) || !requiredString(scope.rootInode) || typeof scope.filesystemType !== 'number' || !requiredString(scope.mount) || !record(scope.scopes)) throw new Error('Journal intent lacks trusted storage-scope identity');
      const target = payload.target;
      if (!requiredString(target.path) || !['create', 'append'].includes(String(target.action)) || !['absent', 'existing'].includes(String(target.expected)) || (target.action === 'create') !== (target.expected === 'absent') || !isDigest(target.intendedDigest) || typeof target.intended !== 'string' || sha256(target.intended) !== target.intendedDigest || (target.preimage !== null && typeof target.preimage !== 'string') || (target.preimageDigest !== null && !isDigest(target.preimageDigest)) || (target.action === 'append' && (typeof target.preimage !== 'string' || sha256(target.preimage) !== target.preimageDigest || target.planPreimageDigest !== target.preimageDigest)) || (target.action === 'create' && (target.preimage !== null || target.preimageDigest !== null || target.planPreimageDigest !== null))) throw new Error('Malformed journal intent target');
      const assetPaths = new Set<string>();
      for (const asset of payload.assets) {
        if (!record(asset) || !exactKeys(asset, ['path', 'expected', 'digest', 'bytesBase64']) || !requiredString(asset.path) || !['create', 'reuse'].includes(String(asset.expected)) || !isDigest(asset.digest) || typeof asset.bytesBase64 !== 'string' || assetPaths.has(asset.path)) throw new Error('Malformed journal intent asset evidence');
        const bytes = Buffer.from(asset.bytesBase64, 'base64');
        if (bytes.toString('base64') !== asset.bytesBase64) throw new Error('Malformed journal asset bytes');
        const actualDigest = createHash('sha256').update(bytes).digest('hex');
        if (actualDigest !== asset.digest) throw new Error('Journal asset bytes do not match their digest');
        assetPaths.add(asset.path);
      }
      const directoryPaths = new Set<string>();
      for (const directory of payload.directories) {
        const identity = record(directory) ? directory.identity : undefined;
        const identityValid = record(identity) && /^\d+$/.test(String(identity.dev)) && /^\d+$/.test(String(identity.ino));
        if (!record(directory) || !exactKeys(directory, ['path', 'state', 'identity']) || !requiredString(directory.path) || !record(directory.state) || !exactKeys(directory.state, ['kind', 'path', 'root', 'state']) || directory.state.kind !== 'directory-state' || directory.state.path !== directory.path || !requiredString(directory.state.root) || !['absent', 'existing-directory'].includes(String(directory.state.state)) || (directory.state.state === 'existing-directory' ? !identityValid : identity !== null) || directoryPaths.has(directory.path)) throw new Error('Malformed journal intent directory evidence');
        directoryPaths.add(directory.path);
      }
      if (!payload.publicationSequence.every((path) => typeof path === 'string' && path.length > 0)) throw new Error('Malformed journal publication sequence');
      break;
    }
    case 'staged-asset': case 'staged-note': requireStrings('path', 'destination', 'digest', 'dev', 'ino'); if (!isDigest(payload.digest) || !/^\d+$/.test(String(payload.dev)) || !/^\d+$/.test(String(payload.ino))) throw new Error(`Malformed ${event} identity or digest`); break;
    case 'published': requireStrings('destination', 'digest', 'dev', 'ino'); if (!isDigest(payload.digest) || !/^\d+$/.test(String(payload.dev)) || !/^\d+$/.test(String(payload.ino))) throw new Error('Malformed published identity or digest'); break;
    case 'directory-create-intent': requireStrings('path'); if (payload.expected !== 'absent') throw new Error('Malformed directory creation expectation'); break;
    case 'directory-created': requireStrings('path', 'dev', 'ino'); if (!/^\d+$/.test(String(payload.dev)) || !/^\d+$/.test(String(payload.ino))) throw new Error('Malformed created directory identity'); break;
    case 'asset-reused-verified': requireStrings('path', 'digest'); if (!isDigest(payload.digest)) throw new Error('Malformed reused asset digest'); break;
    case 'publication-intent': requireStrings('stage', 'destination', 'digest', 'kind'); if (!isDigest(payload.digest) || !['asset', 'note'].includes(String(payload.kind))) throw new Error('Malformed publication intent'); break;
    case 'staging-retire-intent': requireStrings('path', 'digest'); if (!isDigest(payload.digest)) throw new Error('Malformed staging retirement intent'); break;
    case 'staging-retired': requireStrings('path'); break;
    case 'append-intent': requireStrings('path', 'preimage', 'preimageDigest', 'intended', 'intendedDigest'); if (!isDigest(payload.preimageDigest) || !isDigest(payload.intendedDigest) || sha256(String(payload.preimage)) !== payload.preimageDigest || sha256(String(payload.intended)) !== payload.intendedDigest) throw new Error('Malformed append intent digest or content binding'); break;
    case 'append-runtime-error': requireStrings('path', 'error'); if (typeof payload.observedPostimage !== 'boolean' || typeof payload.observedPreimage !== 'boolean') throw new Error('Malformed append runtime outcome'); break;
    case 'append-verified': requireStrings('path', 'digest'); if (!isDigest(payload.digest)) throw new Error('Malformed append verification digest'); break;
    case 'postconditions-verified': requireStrings('note', 'digest'); if (!isDigest(payload.digest) || typeof payload.assetCount !== 'number' || !Number.isInteger(payload.assetCount) || payload.assetCount < 0) throw new Error('Malformed postcondition record'); break;
    case 'unresolved': requireStrings('error'); if (typeof payload.permanentTargetsMayHaveChanged !== 'boolean') throw new Error('Malformed unresolved outcome'); break;
    case 'complete': requireStrings('note', 'digest'); if (!isDigest(payload.digest)) throw new Error('Malformed completion record'); break;
    case 'operator-resolution':
      requireStrings('decision', 'reportDigest', 'evidenceDigest', 'rationale');
      if (!['acknowledge-observed-state', 'retire-proven-private-stage'].includes(String(payload.decision)) || !isDigest(payload.reportDigest) || !isDigest(payload.evidenceDigest) || (payload.artifact !== undefined && typeof payload.artifact !== 'string') || (payload.decision === 'retire-proven-private-stage' && !requiredString(payload.artifact)) || (payload.decision === 'acknowledge-observed-state' && payload.artifact !== undefined)) throw new Error('Malformed operator resolution');
      break;
    case 'operator-artifact-retirement':
      requireStrings('path', 'digest', 'dev', 'ino', 'reportDigest', 'evidenceDigest', 'rationale');
      if (!isDigest(payload.digest) || !isDigest(payload.reportDigest) || !isDigest(payload.evidenceDigest) || !/^\d+$/.test(String(payload.dev)) || !/^\d+$/.test(String(payload.ino)) || String(payload.rationale).trim().length < 8) throw new Error('Malformed private-artifact retirement decision');
      break;
    default: throw new Error(`Unrecognized journal event: ${event}`);
  }
}

/** Validate both record shape and operation transitions; restart recovery must call this too. */
export function validateOperationJournalHistory(operationId: string, input: readonly unknown[]): OperationJournalRecord[] {
  if (!UUID.test(operationId) || !input.length) throw new Error('Invalid or empty operation journal history');
  const events: OperationJournalRecord[] = [];
  let previousDigest: string | null = null;
  for (let index = 0; index < input.length; index++) {
    const value = input[index];
    if (!record(value) || value.schemaVersion !== 2 || value.operationId !== operationId || value.sequence !== index || value.previousDigest !== previousDigest || typeof value.event !== 'string' || !EVENTS.has(value.event) || typeof value.timestamp !== 'string' || !Number.isFinite(Date.parse(value.timestamp)) || !record(value.payload) || !isDigest(value.recordDigest)) throw new Error(`Malformed or unsupported journal record at sequence ${index}`);
    const unsigned = { schemaVersion: 2 as const, operationId, sequence: index, previousDigest, event: value.event, timestamp: value.timestamp, payload: value.payload };
    if (sha256(unsignedRecord(unsigned)) !== value.recordDigest) throw new Error(`Journal record digest mismatch at sequence ${index}`);
    previousDigest = value.recordDigest;
    validatePayload(value.event, value.payload);
    if (index === 0 ? value.event !== 'intent' : value.event === 'intent') throw new Error('Operation journal must begin with exactly one intent');
    if (events.some((event) => ['complete', 'operator-resolution'].includes(event.event))) throw new Error('Journal event follows a terminal operation record');
    events.push(value as unknown as OperationJournalRecord);
  }
  const names = events.map((event) => event.event);
  const last = names[names.length - 1];
  const intent = events[0].payload;
  const target = intent.target as Record<string, unknown>;
  const assets = intent.assets as Array<Record<string, unknown>>;
  const directories = intent.directories as Array<Record<string, unknown>>;
  const expectedPublicationOrder = [
    ...assets.filter((asset) => asset.expected === 'create').map((asset) => String(asset.path)),
    ...(target.action === 'create' ? [String(target.path)] : []),
  ];
  if (JSON.stringify(intent.publicationSequence) !== JSON.stringify(expectedPublicationOrder)) throw new Error('Intent publication sequence does not match authorized asset and note effects');
  const published: Array<Record<string, unknown>> = [];
  const staged = new Map<string, Record<string, unknown>>();
  const stagedPaths = new Set<string>();
  const pendingDirectories = new Set<string>();
  const createdDirectories = new Set<string>();
  const pendingPublications = new Set<string>();
  const publicationIntents: string[] = [];
  const pendingRetirements = new Set<string>();
  const retiredStages = new Set<string>();
  const retirementDecisions = new Set<string>();
  const reusedAssets = new Set<string>();
  let appendIntent: Record<string, unknown> | null = null;
  let appendVerified: Record<string, unknown> | null = null;
  let postconditions: Record<string, unknown> | null = null;
  let appendFailed = false;
  for (const event of events.slice(1)) {
    const payload = event.payload;
    if (event.event === 'directory-create-intent') {
      const declared = directories.find((entry) => entry.path === payload.path);
      const state = declared?.state as Record<string, unknown> | undefined;
      if (!declared || state?.state !== 'absent' || pendingDirectories.has(String(payload.path)) || createdDirectories.has(String(payload.path))) throw new Error('Directory creation intent contradicts the authorized directory state');
      pendingDirectories.add(String(payload.path));
    }
    if (event.event === 'directory-created') {
      if (!pendingDirectories.delete(String(payload.path))) throw new Error('Directory creation confirmation lacks intent');
      createdDirectories.add(String(payload.path));
    }
    if (event.event === 'staged-asset' || event.event === 'staged-note') {
      const asset = assets.find((entry) => entry.path === payload.destination);
      const isNote = event.event === 'staged-note';
      const expectedDigest = isNote ? target.intendedDigest : asset?.digest;
      const expectedOp = isNote ? target.action === 'create' : asset?.expected === 'create';
      if (!expectedOp || payload.digest !== expectedDigest || staged.has(String(payload.path)) || stagedPaths.has(String(payload.destination))) throw new Error('Staged object does not match a unique authorized target');
      staged.set(String(payload.path), payload); stagedPaths.add(String(payload.destination));
    }
    if (event.event === 'asset-reused-verified') {
      const asset = assets.find((entry) => entry.path === payload.path);
      if (!asset || asset.expected !== 'reuse' || asset.digest !== payload.digest || reusedAssets.has(String(payload.path))) throw new Error('Reused asset evidence does not match intent');
      reusedAssets.add(String(payload.path));
    }
    if (event.event === 'publication-intent') {
      const asset = assets.find((entry) => entry.path === payload.destination);
      const isNote = payload.kind === 'note' && target.action === 'create' && payload.destination === target.path;
      if (isNote && assets.some((item) => item.expected === 'reuse' ? !reusedAssets.has(String(item.path)) : !published.some((entry) => entry.destination === item.path && entry.digest === item.digest))) throw new Error('Note publication began before every required asset was established');
      const authorized = (isNote && payload.digest === target.intendedDigest) || (!!asset && asset.expected === 'create' && asset.digest === payload.digest && payload.kind === 'asset');
      if (!authorized || !staged.has(String(payload.stage)) || staged.get(String(payload.stage))?.destination !== payload.destination || pendingPublications.has(String(payload.destination)) || published.some((entry) => entry.destination === payload.destination)) throw new Error('Publication intent has no matching operation-owned stage or authorized target');
      pendingPublications.add(String(payload.destination));
      publicationIntents.push(String(payload.destination));
    }
    if (event.event === 'published') {
      if (!pendingPublications.delete(String(payload.destination))) throw new Error('Publication confirmation lacks intent');
      const stage = [...staged.values()].find((entry) => entry.destination === payload.destination);
      if (!stage || stage.digest !== payload.digest || stage.dev !== payload.dev || stage.ino !== payload.ino) throw new Error('Published object identity or digest differs from its private stage');
      published.push(payload);
    }
    if (event.event === 'staging-retire-intent') {
      const stage = staged.get(String(payload.path));
      if (!stage || stage.digest !== payload.digest || pendingRetirements.has(String(payload.path)) || retiredStages.has(String(payload.path))) throw new Error('Staging retirement intent lacks matching owned stage');
      pendingRetirements.add(String(payload.path));
    }
    if (event.event === 'operator-artifact-retirement') {
      const stage = staged.get(String(payload.path));
      if (!stage || stage.digest !== payload.digest || stage.dev !== payload.dev || stage.ino !== payload.ino || retirementDecisions.has(String(payload.path))) throw new Error('Private-artifact decision is not bound to a unique staged object and diagnosis');
      retirementDecisions.add(String(payload.path));
    }
    if (event.event === 'staging-retired') {
      if (!pendingRetirements.delete(String(payload.path)) || !staged.has(String(payload.path))) throw new Error('Staging retirement confirmation lacks intent or stage');
      retiredStages.add(String(payload.path));
    }
    if (event.event === 'append-intent') {
      if (target.action !== 'append' || appendIntent || payload.path !== target.path || payload.preimage !== target.preimage || payload.preimageDigest !== target.preimageDigest || payload.intended !== target.intended || payload.intendedDigest !== target.intendedDigest) throw new Error('Append intent differs from authorized preimage or postimage');
      if (assets.some((item) => item.expected === 'reuse' ? !reusedAssets.has(String(item.path)) : !published.some((entry) => entry.destination === item.path && entry.digest === item.digest))) throw new Error('Append began before every required asset was established');
      appendIntent = payload;
    }
    if (event.event === 'append-verified') {
      if (!appendIntent || appendVerified || payload.path !== target.path || payload.digest !== target.intendedDigest) throw new Error('Append verification lacks matching intent');
      appendVerified = payload;
    }
    if (event.event === 'append-runtime-error' && target.action !== 'append') throw new Error('Append error is recorded for a non-append operation');
    if (event.event === 'append-runtime-error') appendFailed = true;
    if (event.event === 'postconditions-verified') {
      if (postconditions || payload.note !== target.path || payload.digest !== target.intendedDigest || payload.assetCount !== assets.length) throw new Error('Postcondition evidence contradicts operation intent');
      if (pendingDirectories.size || pendingPublications.size || pendingRetirements.size) throw new Error('Postconditions were recorded while a consequential transition remained open');
      if (directories.some((entry) => (entry.state as Record<string, unknown>).state === 'absent' && !createdDirectories.has(String(entry.path)))) throw new Error('Postconditions omit a required directory creation');
      if (assets.some((asset) => asset.expected === 'reuse' && !reusedAssets.has(String(asset.path)) || asset.expected === 'create' && !published.some((entry) => entry.destination === asset.path && entry.digest === asset.digest))) throw new Error('Postconditions omit an authorized asset effect');
      if (target.action === 'create' && !published.some((entry) => entry.destination === target.path && entry.digest === target.intendedDigest) || target.action === 'append' && (!appendIntent || !appendVerified || appendFailed)) throw new Error('Postconditions omit the authorized note effect');
      postconditions = payload;
    }
    if (event.event === 'complete') {
      if (!postconditions || payload.note !== target.path || payload.digest !== target.intendedDigest) throw new Error('Completion record contradicts final postconditions');
      if (pendingDirectories.size || pendingPublications.size || pendingRetirements.size || events.some((prior) => prior.event === 'unresolved')) throw new Error('Completion follows unresolved or in-progress transitions');
      for (const dir of directories) if ((dir.state as Record<string, unknown>).state === 'absent' && !createdDirectories.has(String(dir.path))) throw new Error(`Completion omits required directory transition: ${String(dir.path)}`);
      for (const asset of assets) {
        const path = String(asset.path);
        if (asset.expected === 'reuse' && !reusedAssets.has(path)) throw new Error(`Completion omits verified asset reuse: ${path}`);
        if (asset.expected === 'create' && !published.some((entry) => entry.destination === path && entry.digest === asset.digest)) throw new Error(`Completion omits asset publication: ${path}`);
      }
      if (target.action === 'create' && !published.some((entry) => entry.destination === target.path && entry.digest === target.intendedDigest)) throw new Error('Completion omits note creation publication');
      if (target.action === 'append' && (!appendIntent || !appendVerified)) throw new Error('Completion omits verified append outcome');
      if (appendFailed) throw new Error('Completion follows a reported append runtime error');
      const publicationOrder = events.filter((entry) => entry.event === 'published').map((entry) => String(entry.payload.destination));
      if (JSON.stringify(publicationIntents) !== JSON.stringify(expectedPublicationOrder) || JSON.stringify(publicationOrder) !== JSON.stringify(expectedPublicationOrder)) throw new Error('Publication intents and effects do not follow the authorized order');
      for (const path of staged.keys()) if (!retiredStages.has(path)) throw new Error('Completion leaves an operation-owned staging object unretired');
    }
  }
  if (last === 'complete') {
    if (!postconditions || events.some((event) => event.event === 'unresolved')) throw new Error('Completion lacks verified postconditions or follows unresolved evidence');
  } else if (last === 'operator-resolution') {
    const original = events.slice(0, -1);
    if (!original.length || original.some((event) => event.event === 'complete')) throw new Error('Operator resolution does not follow an outstanding operation');
    if (pendingDirectories.size || pendingPublications.size || pendingRetirements.size || [...staged.keys()].some((path) => !retiredStages.has(path))) throw new Error('Final operator resolution leaves an authorized private transition incomplete');
  } else if (last !== 'unresolved') {
    // A structurally valid history without a terminal record is an interrupted operation, not malformed evidence.
    if (events.some((event) => event.event === 'complete')) throw new Error('Completion record is not terminal');
  }
  return events;
}

/** Shared fail-closed gate used by persistence and restart inspection. */
export function managedMutationEligible(histories: readonly (readonly OperationJournalRecord[])[], privateArtifactCount: number): boolean {
  if (!Number.isInteger(privateArtifactCount) || privateArtifactCount !== 0) return false;
  try {
    for (const history of histories) {
      if (!history.length) return false;
      const validated = validateOperationJournalHistory(history[0].operationId, history);
      const terminal = validated[validated.length - 1]?.event;
      if (terminal !== 'complete' && terminal !== 'operator-resolution') return false;
    }
    return true;
  } catch { return false; }
}

export async function appendOperationJournalRecord(directory: string, operationId: string, sequence: number, event: string, payload: Record<string, unknown>, previousDigest: string | null): Promise<OperationJournalRecord> {
  const value = createOperationJournalRecord(operationId, sequence, event, payload, previousDigest);
  const file = `${operationId}.${sequence.toString().padStart(6, '0')}.json`;
  const path = `${directory}/${file}`; const bytes = Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(bytes); const stat = await handle.stat({ bigint: true }); if (!stat.isFile() || (stat.mode & BigInt(0o077)) !== BigInt(0) || stat.nlink !== BigInt(1) || stat.uid !== BigInt(process.getuid?.() ?? stat.uid) || stat.size !== BigInt(bytes.length)) throw new Error('Journal record ownership, mode, or size verification failed'); await handle.sync(); }
  finally { await handle.close(); }
  const verify = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try { const stat = await verify.stat({ bigint: true }); const observed = await verify.readFile(); if (!stat.isFile() || stat.nlink !== BigInt(1) || (stat.mode & BigInt(0o077)) !== BigInt(0) || stat.uid !== BigInt(process.getuid?.() ?? stat.uid) || !observed.equals(bytes)) throw new Error('Journal record readback verification failed'); }
  finally { await verify.close(); }
  const directoryHandle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
  return value;
}

export function createOperationJournalRecord(operationId: string, sequence: number, event: string, payload: Record<string, unknown>, previousDigest: string | null): OperationJournalRecord {
  if (!UUID.test(operationId) || !Number.isSafeInteger(sequence) || sequence < 0 || !EVENTS.has(event) || (previousDigest !== null && !isDigest(previousDigest))) throw new Error('Invalid journal append request');
  validatePayload(event, payload);
  const unsigned: Omit<OperationJournalRecord, 'recordDigest'> = { schemaVersion: 2, operationId, sequence, previousDigest, event, timestamp: new Date().toISOString(), payload };
  return { ...unsigned, recordDigest: sha256(unsignedRecord(unsigned)) };
}

export async function readOperationJournalDirectory(directory: string, readFile: (path: string) => Promise<string>): Promise<Map<string, OperationJournalRecord[]>> {
  const groups = new Map<string, OperationJournalRecord[]>();
  for (const name of (await readdir(directory)).sort()) {
    const match = /^([a-f0-9-]{36})\.(\d{6})\.json$/.exec(name);
    if (!match) throw new Error(`Unrecognized private recovery object: ${name}`);
    let parsed: unknown;
    try {
      const text = await readFile(`${directory}/${name}`);
      if (!text.endsWith('\n') || text.slice(0, -1).includes('\n')) throw new Error('Journal record must be exactly one newline-terminated JSON value');
      parsed = JSON.parse(text);
    } catch (error) { throw new Error(`Unreadable journal record ${name}: ${String(error)}`); }
    const records = groups.get(match[1]) ?? [];
    if (!record(parsed) || parsed.operationId !== match[1] || parsed.sequence !== Number(match[2])) throw new Error(`Record filename and journal identity disagree: ${name}`);
    records.push(parsed as unknown as OperationJournalRecord);
    groups.set(match[1], records);
  }
  for (const [id, records] of groups) validateOperationJournalHistory(id, records);
  return groups;
}
