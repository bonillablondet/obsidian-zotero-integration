import { createHash, randomUUID } from 'crypto';
import { constants } from 'fs';
import { link, mkdir, open, readdir, unlink } from 'fs/promises';
import { dirname, join } from 'path';
import { inspectNote, fingerprintMarker, sourceObservationDigest, sourceRevisionFingerprint } from './engine';
import { AdmissionRequest, ExecutionResult, LockedAdmission, SafePersistenceStore } from './persistence';
import { LinuxPhysicalAdmissionReader } from './physical';
import { OperationJournalRecord, appendOperationJournalRecord, managedMutationEligible, validateOperationJournalHistory } from './journal';
import { AnnotationChange, NormalizedSource, ReconciliationPlan, SourceAnnotation } from './types';

const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const RESERVED = /(?:<!--\s*(?:JoelOS|Zotero)[^>]*-->|%%\s*(?:begin|end) annotations\s*%%|^#{1,6} (?:Highlights and Annotations|Bibliographic|Imported Zotero Notes|Operator Commentary)\s*$)/m;

export interface VaultProcessCapability {
  editableState(path: string): Promise<'closed' | 'open-editable' | 'unknown'>;
  process(path: string, callback: (current: string) => string): Promise<void>;
}
export interface ControlledRuntimeCapabilities {
  readonly vaultIdentity: object;
  readonly process: VaultProcessCapability;
}
export interface FixturePayload {
  noteBytes: Uint8Array;
  assets: Array<{ path: string; digest: string; bytes: Uint8Array; operation: 'create' | 'reuse' }>;
}
export type FixturePayloadProducer = (plan: ReconciliationPlan, source: NormalizedSource, existingContent?: string) => FixturePayload;

interface JournalWriter { next: number; operationId: string; directory: string; lastDigest: string | null; }

function annotationMap(source: NormalizedSource): Map<string, SourceAnnotation> {
  const result = new Map<string, SourceAnnotation>();
  for (const attachment of source.attachments) for (const annotation of attachment.annotations) {
    if (!annotation.attachmentKey || !annotation.id) continue;
    result.set(`${annotation.attachmentKey}::${annotation.id}`, annotation);
  }
  return result;
}
function identityOf(annotation: SourceAnnotation): string {
  if (!annotation.attachmentKey || !annotation.id) throw new Error('Authorized annotation is missing its stable identity');
  return `${annotation.attachmentKey}::${annotation.id}`;
}
function renderAnnotation(change: AnnotationChange, assetLink: string | null): string {
  if (!change.current) throw new Error(`Added annotation ${change.identity} has no trusted source record`);
  const annotation = change.current;
  const values = [annotation.text ?? '', annotation.comment ?? '', annotation.sourceLink ?? '', annotation.pageLabel ?? ''];
  if (values.some((value) => RESERVED.test(value))) throw new Error(`Annotation ${change.identity} contains ambiguous managed Markdown tokens`);
  const body: string[] = [];
  if (annotation.pageLabel) body.push(`*Page ${annotation.pageLabel}*`);
  if (annotation.text) body.push(annotation.text);
  if (annotation.comment) body.push(`> ${annotation.comment.split(/\r?\n/).join('\n> ')}`);
  if (assetLink) body.push(assetLink);
  return [
    `<!-- Zotero annotation identity: ${change.identity} -->`,
    `<!-- JoelOS annotation source:start -->${fingerprintMarker(annotation)}\n${body.join('\n\n')}<!-- JoelOS annotation source:end -->`,
    '<!-- JoelOS operator commentary:start --><!-- JoelOS operator commentary:end -->',
  ].join('\n');
}
function sessionBlock(plan: Exclude<ReconciliationPlan, { action: 'refuse' | 'noop' }>, rows: string[]): string {
  if (!rows.length) return '';
  if (!plan.sessionTime) throw new Error('Annotation additions require exactly one planned session');
  const date = new Date(plan.sessionTime);
  if (!Number.isFinite(date.getTime())) throw new Error('Planned annotation session time is malformed');
  const stamp = `${date.getUTCFullYear().toString().padStart(4, '0')}-${(date.getUTCMonth() + 1).toString().padStart(2, '0')}-${date.getUTCDate().toString().padStart(2, '0')} — ${date.getUTCHours().toString().padStart(2, '0')}:${date.getUTCMinutes().toString().padStart(2, '0')}`;
  return [`<!-- JoelOS annotation session: ${plan.sessionTime} -->`, `### ${stamp}`, ...rows].join('\n');
}
function assertManagedImage(plan: Exclude<ReconciliationPlan, { action: 'refuse' | 'noop' }>, source: NormalizedSource, content: string, prior?: string): void {
  const inspected = inspectNote({ path: plan.destination, kind: 'file', content });
  if (inspected.malformedIdentity || inspected.citekey !== source.identity.citekey || inspected.uri !== source.identity.uri || !inspected.managed || inspected.managedMalformed) throw new Error('Prepared Markdown does not satisfy the exact managed note identity and structure');
  const expected = prior ? new Map(inspectNote({ path: plan.destination, kind: 'file', content: prior }).annotations) : new Map<string, string>();
  for (const addition of plan.annotations.added) {
    if (!addition.current || identityOf(addition.current) !== addition.identity) throw new Error(`Plan addition identity is inconsistent: ${addition.identity}`);
    expected.set(addition.identity, sourceRevisionFingerprint(addition.current));
  }
  if (expected.size !== inspected.annotations.size) throw new Error('Prepared Markdown contains unauthorized or omitted annotation identities');
  for (const [id, fingerprint] of expected) if (inspected.annotations.get(id) !== fingerprint) throw new Error(`Prepared annotation does not match its authorized source: ${id}`);
  if (plan.annotations.added.length > 0 && (!plan.sessionTime || inspected.importSessions.length !== (prior ? inspectNote({ path: plan.destination, kind: 'file', content: prior }).importSessions.length + 1 : 1))) throw new Error('Prepared Markdown has an invalid session count');
  if (plan.annotations.added.length === 0 && plan.sessionTime !== null) throw new Error('Prepared Markdown has an unauthorized empty session');
}
export function makeDeterministicFixturePayload(plan: ReconciliationPlan, source: NormalizedSource, existingContent?: string): FixturePayload {
  if (plan.action !== 'create' && plan.action !== 'append') throw new Error('Only create and append plans have payloads');
  const sourceAnnotations = annotationMap(source);
  const operationByIdentity = new Map(plan.assets.map((asset) => [asset.identity, asset]));
  const assets: FixturePayload['assets'] = [];
  for (const operation of plan.operations.assets) {
    const summary = operationByIdentity.get(operation.path) ?? plan.assets.find((asset) => asset.destination === operation.path);
    const identity = summary?.identity ?? '';
    const annotation = sourceAnnotations.get(identity);
    const bytes = annotation?.asset?.bytes;
    if (!bytes || sha256(bytes) !== operation.digest || summary?.destination !== operation.path || summary.digest !== operation.digest) throw new Error(`Asset payload is not bound to authorized source identity: ${operation.path}`);
    assets.push({ path: operation.path, digest: operation.digest, bytes: new Uint8Array(bytes), operation: operation.operation });
  }
  const links = new Map(plan.assets.filter((asset) => asset.destination && asset.permanentLink).map((asset) => [asset.identity, asset.permanentLink as string]));
  const rows = plan.annotations.added.map((addition) => renderAnnotation(addition, links.get(addition.identity) ?? null));
  const session = sessionBlock(plan, rows);
  let note: string;
  if (plan.action === 'create') {
    if (existingContent !== undefined) throw new Error('Create payload cannot replace existing content');
    const citekey = source.identity.citekey; const uri = source.identity.uri;
    if (!citekey || !uri) throw new Error('Create payload requires both exact source identifiers');
    const frontmatter = `---\ncitekey: ${JSON.stringify(citekey)}\nURI: ${JSON.stringify(uri)}\n---\n`;
    note = `${frontmatter}## Bibliographic\n\n### Imported Zotero Notes\n\n### Operator Commentary\n\n## Highlights and Annotations\n<!-- JoelOS Zotero managed annotations: v1 -->\n%% begin annotations %%\n${session ? `${session}\n` : ''}%% end annotations %%\n`;
  } else {
    if (existingContent === undefined) throw new Error('Append payload requires its exact existing note preimage');
    const inspected = inspectNote({ path: plan.destination, kind: 'file', content: existingContent });
    if (inspected.annotationInsertionOffset === null || inspected.managedMalformed || inspected.citekey !== source.identity.citekey || inspected.uri !== source.identity.uri) throw new Error('Append preimage is not a valid exact-identity managed note');
    if (!session) throw new Error('Append requires nonempty authorized additions');
    const insertion = `${session}\n`;
    note = existingContent.slice(0, inspected.annotationInsertionOffset) + insertion + existingContent.slice(inspected.annotationInsertionOffset);
    const prefixLength = inspected.annotationInsertionOffset;
    if (note.slice(0, prefixLength) !== existingContent.slice(0, prefixLength) || note.slice(prefixLength + insertion.length) !== existingContent.slice(prefixLength)) throw new Error('Append did not preserve exact preimage prefix and suffix');
  }
  assertManagedImage(plan, source, note, existingContent);
  return { noteBytes: encoder.encode(note), assets };
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}
async function appendJournal(writer: JournalWriter, event: string, payload: Record<string, unknown>): Promise<void> {
  const record = await appendOperationJournalRecord(writer.directory, writer.operationId, writer.next, event, payload, writer.lastDigest);
  writer.lastDigest = record.recordDigest;
  writer.next++;
}
async function readJournalEvents(directory: string, stagingDirectory: string): Promise<Map<string, OperationJournalRecord[]>> {
  const names = (await readdir(directory)).sort();
  const groups = new Map<string, OperationJournalRecord[]>();
  for (const name of names) {
    const match = /^([a-f0-9-]{36})\.(\d{6})\.json$/.exec(name);
    if (!match) throw new Error(`Unrecognized private recovery object: ${name}`);
    const path = join(directory, name);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let text: string;
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.nlink !== BigInt(1) || (stat.mode & BigInt(0o077)) !== BigInt(0) || stat.uid !== BigInt(process.getuid?.() ?? stat.uid)) throw new Error(`Unsafe journal record object: ${name}`);
      text = decoder.decode(await handle.readFile());
    } finally { await handle.close(); }
    if (!text.endsWith('\n') || text.slice(0, -1).includes('\n')) throw new Error(`Malformed private recovery record framing: ${name}`);
    const value = JSON.parse(text) as unknown;
    const list = groups.get(match[1]) ?? [];
    list.push(value as OperationJournalRecord); groups.set(match[1], list);
  }
  const histories = [...groups].map(([id, list]) => validateOperationJournalHistory(id, list));
  const stagingNames = await readdir(stagingDirectory);
  if (!managedMutationEligible(histories, stagingNames.length)) throw new Error('Unresolved operation history or private staging artifact blocks managed mutations');
  return groups;
}
async function writeStage(path: string, bytes: Uint8Array): Promise<{ dev: bigint; ino: bigint }> {
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
  const verify = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await verify.stat({ bigint: true });
    const observed = new Uint8Array(await verify.readFile());
    if (!stat.isFile() || stat.nlink !== BigInt(1) || (stat.mode & BigInt(0o077)) !== BigInt(0) || stat.uid !== BigInt(process.getuid?.() ?? Number(stat.uid)) || !sameArray(observed, bytes) || sha256(observed) !== sha256(bytes)) throw new Error(`Private staging verification failed: ${path}`);
    await syncDirectory(dirname(path));
    return { dev: stat.dev, ino: stat.ino };
  } finally { await verify.close(); }
}
function sameArray(a: Uint8Array, b: Uint8Array): boolean { return a.length === b.length && a.every((v, i) => v === b[i]); }
function cloneForRendering<T>(value: T, seen = new WeakSet<object>(), depth = 0): T {
  if (depth > 80) throw new Error('Rendering input exceeds supported nesting');
  if (value instanceof Uint8Array) return new Uint8Array(value) as T;
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) throw new Error('Rendering input contains a cycle');
  seen.add(value);
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    if (prototype !== Array.prototype) throw new Error('Rendering input contains an unsupported array');
    const result = value.map((item) => cloneForRendering(item, seen, depth + 1));
    seen.delete(value);
    return result as T;
  }
  if (prototype !== Object.prototype && prototype !== null) throw new Error('Rendering input contains an unsupported object');
  const result = Object.create(null) as Record<string, unknown>;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) result[key] = cloneForRendering(item, seen, depth + 1);
  seen.delete(value);
  return result as T;
}
function stableObjectDigest(value: unknown): string { return sha256(JSON.stringify(value)); }
function samePayload(left: FixturePayload, right: FixturePayload): boolean {
  return sameArray(left.noteBytes, right.noteBytes) && left.assets.length === right.assets.length && left.assets.every((asset, index) => {
    const expected = right.assets[index];
    return !!expected && asset.path === expected.path && asset.digest === expected.digest && asset.operation === expected.operation && sameArray(asset.bytes, expected.bytes);
  });
}

export class ControlledPersistenceStore {
  private readonly recovery: string;
  private readonly staging: string;
  constructor(private readonly admission: SafePersistenceStore, private readonly physical: LinuxPhysicalAdmissionReader, private readonly runtime: ControlledRuntimeCapabilities, private readonly payloadProducer: FixturePayloadProducer) {
    if (!admission.isBoundToPhysicalObserver(physical)) throw new Error('Controlled execution requires the same bound physical observer as admission');
    if (runtime.vaultIdentity !== physical.vaultIdentity) throw new Error('Runtime and physical capabilities belong to different vaults');
    this.recovery = physical.getPrivateStoragePath('recovery'); this.staging = physical.getPrivateStoragePath('staging');
  }
  async execute(request: AdmissionRequest, signal?: AbortSignal): Promise<ExecutionResult> {
    let verifiedResult: ExecutionResult | undefined;
    const admissionResult = await this.admission.executeControlled(request, this.runtime, async (admitted) => { verifiedResult = await this.transact(admitted); }, signal);
    return verifiedResult ?? admissionResult;
  }
  private async ensurePrivateDirectories(signal?: AbortSignal): Promise<boolean> {
    for (const kind of ['recovery', 'staging'] as const) {
      if (signal?.aborted) return false;
      const path = this.physical.getPrivateStoragePath(kind);
      const current = await this.physical.inspectPath(this.recoveryRelative(kind), true);
      if (signal?.aborted) return false;
      if (current) {
        if (!current.isDirectory() || (current.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && current.uid !== process.getuid())) throw new Error(`Private ${kind} path is not a restricted directory`);
        continue;
      }
      await mkdir(path, { mode: 0o700 });
      if (signal?.aborted) return false;
      await this.physical.authorizeCreatedPrivateDirectory(kind);
      if (signal?.aborted) return false;
      const created = await this.physical.inspectPath(this.recoveryRelative(kind), false);
      if (signal?.aborted) return false;
      if (!created?.isDirectory() || (created.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && created.uid !== process.getuid())) throw new Error(`Private ${kind} directory access restriction verification failed`);
      await syncDirectory(dirname(path));
      if (signal?.aborted) return false;
    }
    return true;
  }
  private recoveryRelative(kind: 'staging' | 'recovery'): string {
    return this.physical.getPrivateStorageRelativePath(kind);
  }
  private async appendEvent(writer: JournalWriter, event: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    await this.physical.trustedScopeEvidence();
    if (signal?.aborted) throw new Error('Cancelled before transaction intent was recorded');
    const directory = await this.physical.inspectPath(this.recoveryRelative('recovery'), false);
    if (signal?.aborted) throw new Error('Cancelled before transaction intent was recorded');
    if (!directory?.isDirectory() || (directory.mode & 0o077) !== 0) throw new Error('Private recovery directory changed or became accessible');
    await appendJournal(writer, event, payload);
  }
  private async transact(admitted: LockedAdmission): Promise<ExecutionResult> {
    const plan = admitted.plans[0];
    if (!plan || (plan.action !== 'create' && plan.action !== 'append')) return { status: 'refused', mutation: 'disabled', message: 'A mutation plan is required' };
    if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled before transaction preparation' };
    const observation = admitted.observations[0];
    if (!observation) throw new Error('Missing admitted observation');
    const existing = plan.action === 'append' ? observation.repository.entries.find((entry) => entry.path === plan.destination && entry.kind === 'file')?.content : undefined;
    if (plan.action === 'append' && existing === undefined) throw new Error('Append preimage is missing from the complete fresh observation');
    if (plan.action === 'append') {
      const editor = await this.runtime.process.editableState(plan.destination);
      if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled during transaction preparation' };
      if (editor !== 'closed') return { status: 'refused', mutation: 'disabled', message: `Append target editor state is ${editor}` };
      const physicalPreimage = await this.physical.readVerifiedFile(plan.destination);
      if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled during transaction preparation' };
      if (!sameArray(physicalPreimage, encoder.encode(existing as string))) throw new Error('Append preimage changed after fresh observation');
    }
    const authorityPlan = cloneForRendering(plan);
    const authoritySource = cloneForRendering(observation.source);
    const beforePlan = stableObjectDigest(authorityPlan);
    const beforeSource = sourceObservationDigest(authoritySource);
    const renderingPlan = cloneForRendering(authorityPlan);
    const renderingSource = cloneForRendering(authoritySource);
    const rendered = this.payloadProducer(renderingPlan, renderingSource, existing);
    if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled during payload preparation' };
    if (stableObjectDigest(renderingPlan) !== beforePlan || sourceObservationDigest(renderingSource) !== beforeSource) throw new Error('Payload rendering mutated admitted authorization data');
    const independentlyAuthorized = makeDeterministicFixturePayload(authorityPlan, authoritySource, existing);
    if (!samePayload(rendered, independentlyAuthorized)) throw new Error('Rendered payload differs from the independently authorized deterministic image');
    // Retain only the private copy made from the authorization snapshots. The producer may retain or mutate its returned arrays later.
    const payload: FixturePayload = { noteBytes: new Uint8Array(independentlyAuthorized.noteBytes), assets: independentlyAuthorized.assets.map((asset) => ({ ...asset, bytes: new Uint8Array(asset.bytes) })) };
    this.verifyPayload(authorityPlan, authoritySource, existing, payload);
    for (const asset of payload.assets) if (asset.operation === 'reuse') {
      const current = await this.physical.readVerifiedFile(asset.path);
      if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled during asset preparation' };
      if (sha256(current) !== asset.digest || !sameArray(current, asset.bytes)) throw new Error(`Reused asset changed or differs from authorized bytes: ${asset.path}`);
    }
    const directoryEvidence = await this.requiredDirectoryEvidence(plan, observation);
    if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled during directory preparation before journal intent' };
    if (!await this.ensurePrivateDirectories(admitted.signal)) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled during private storage preparation before journal intent' };
    if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled before journal preparation' };
    await readJournalEvents(this.recovery, this.staging);
    if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled before journal preparation' };
    if ((await readdir(this.staging)).length) throw new Error('Unrecognized private staging object blocks managed mutation');
    if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled before journal preparation' };
    const operationId = randomUUID();
    const writer: JournalWriter = { next: 0, operationId, directory: this.recovery, lastDigest: null };
    const noteBytes = new Uint8Array(payload.noteBytes);
    const noteText = decoder.decode(noteBytes);
    const noteDigest = sha256(noteBytes);
    const noteCondition = authorityPlan.preconditions.find((item) => item.kind === 'note-identity-and-digest');
    const planDigest = stableObjectDigest(authorityPlan);
    const sourceDigest = sourceObservationDigest(authoritySource);
    const intent = {
      planDigest, sourceDigest, sourceIdentity: authoritySource.identity,
      vaultAndStorageScope: await this.physical.trustedScopeEvidence(),
      target: { path: plan.destination, action: plan.action, expected: plan.action === 'create' ? 'absent' : 'existing', preimage: existing ?? null, preimageDigest: existing === undefined ? null : sha256(existing), intended: noteText, intendedDigest: noteDigest, planPreimageDigest: noteCondition?.kind === 'note-identity-and-digest' ? noteCondition.sha256 : null },
      assets: payload.assets.map((asset) => ({ path: asset.path, expected: asset.operation, digest: asset.digest, bytesBase64: Buffer.from(asset.bytes).toString('base64') })),
      directories: directoryEvidence, publicationSequence: [...payload.assets.filter((asset) => asset.operation === 'create').map((asset) => asset.path), ...(plan.action === 'create' ? [plan.destination] : [])],
      privateStorage: { recovery: this.recovery, staging: this.staging },
    };
    if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled before journal intent' };
    try { await this.appendEvent(writer, 'intent', intent, admitted.signal); }
    catch (error) {
      if (admitted.signal?.aborted) return { status: 'cancelled', mutation: 'disabled', message: 'Cancelled before journal intent' };
      return { status: 'unresolved', mutation: 'unresolved', message: `Operation ${operationId} could not verify journal intent; no permanent publication was started and private journal evidence must be inspected: ${String(error)}`, path: plan.destination, operationId };
    }
    const staged: Array<{ path: string; destination: string; digest: string; identity: { dev: bigint; ino: bigint }; kind: 'asset' | 'note'; retired?: boolean }> = [];
    try {
      for (const [index, asset] of payload.assets.entries()) if (asset.operation === 'create') {
        await this.physical.trustedScopeEvidence();
        const path = join(this.staging, `${operationId}.asset.${index}.stage`);
        const identity = await writeStage(path, asset.bytes);
        const physicalStage = await this.physical.inspectPath(`${this.recoveryRelative('staging')}/${operationId}.asset.${index}.stage`, false);
        if (!physicalStage?.isFile() || physicalStage.devToken !== identity.dev.toString() || physicalStage.inoToken !== identity.ino.toString()) throw new Error('Staged asset escaped its pinned private directory');
        staged.push({ path, destination: asset.path, digest: asset.digest, identity, kind: 'asset' });
        await this.appendEvent(writer, 'staged-asset', { path, destination: asset.path, digest: asset.digest, dev: identity.dev.toString(), ino: identity.ino.toString() });
      }
      if (plan.action === 'create') {
        await this.physical.trustedScopeEvidence();
        const path = join(this.staging, `${operationId}.note.stage`);
        const identity = await writeStage(path, noteBytes);
        const physicalStage = await this.physical.inspectPath(`${this.recoveryRelative('staging')}/${operationId}.note.stage`, false);
        if (!physicalStage?.isFile() || physicalStage.devToken !== identity.dev.toString() || physicalStage.inoToken !== identity.ino.toString()) throw new Error('Staged note escaped its pinned private directory');
        staged.push({ path, destination: plan.destination, digest: noteDigest, identity, kind: 'note' });
        await this.appendEvent(writer, 'staged-note', { path, destination: plan.destination, digest: noteDigest, dev: identity.dev.toString(), ino: identity.ino.toString() });
      }
      const directoryPins = await this.createPlannedDirectories(plan, directoryEvidence, writer);
      for (const asset of payload.assets) {
        await this.assertDirectoryPins(directoryPins);
        if (asset.operation === 'reuse') {
          const current = await this.physical.readVerifiedFile(asset.path);
          if (sha256(current) !== asset.digest || !sameArray(current, asset.bytes)) throw new Error(`Reused asset changed or differs from authorized bytes: ${asset.path}`);
          await this.appendEvent(writer, 'asset-reused-verified', { path: asset.path, digest: asset.digest });
        } else {
          const stage = staged.find((item) => item.kind === 'asset' && item.destination === asset.path);
          if (!stage) throw new Error(`Missing staged asset: ${asset.path}`);
          await this.publishStage(stage, writer, directoryPins);
        }
      }
      await this.assertDirectoryPins(directoryPins);
      if (plan.action === 'create') {
        const stage = staged.find((item) => item.kind === 'note');
        if (!stage) throw new Error('Missing staged note');
        await this.publishStage(stage, writer, directoryPins);
      } else await this.processAppend(plan, existing as string, noteText, writer, directoryPins);
      const finalBytes = await this.physical.readVerifiedFile(plan.destination);
      if (sha256(finalBytes) !== noteDigest || !sameArray(finalBytes, noteBytes)) throw new Error('Final note postcondition did not match its intended image');
      for (const asset of payload.assets) {
        const actual = await this.physical.readVerifiedFile(asset.path);
        if (sha256(actual) !== asset.digest || !sameArray(actual, asset.bytes)) throw new Error(`Final asset postcondition failed: ${asset.path}`);
      }
      await this.appendEvent(writer, 'postconditions-verified', { note: plan.destination, digest: noteDigest, assetCount: payload.assets.length });
      await this.retireStages(staged, writer);
      await this.appendEvent(writer, 'complete', { note: plan.destination, digest: noteDigest });
      return { status: 'committed', mutation: 'completed', message: 'Per-item persistence completed and verified', path: plan.destination, operationId };
    } catch (error) {
      try { await this.appendEvent(writer, 'unresolved', { error: String(error), permanentTargetsMayHaveChanged: true }); } catch { /* original intent remains blocking */ }
      return { status: 'unresolved', mutation: 'unresolved', message: `Operation ${operationId} has unresolved evidence: ${String(error)}`, path: plan.destination, operationId };
    }
  }
  private verifyPayload(plan: Exclude<ReconciliationPlan, { action: 'refuse' | 'noop' }>, source: NormalizedSource, existing: string | undefined, payload: FixturePayload): void {
    if (!(payload.noteBytes instanceof Uint8Array)) throw new Error('Payload producer did not return UTF-8 note bytes');
    const note = decoder.decode(payload.noteBytes);
    if (encoder.encode(note).length !== payload.noteBytes.length || !sameArray(encoder.encode(note), payload.noteBytes)) throw new Error('Payload note representation does not round-trip');
    assertManagedImage(plan, source, note, existing);
    if (payload.assets.length !== plan.operations.assets.length) throw new Error('Payload asset set does not match the authorized plan');
    for (let i = 0; i < payload.assets.length; i++) {
      const prepared = payload.assets[i]; const authorized = plan.operations.assets[i];
      if (prepared.path !== authorized.path || prepared.digest !== authorized.digest || prepared.operation !== authorized.operation || sha256(prepared.bytes) !== authorized.digest) throw new Error(`Payload asset binding mismatch: ${authorized.path}`);
    }
  }
  private async createPlannedDirectories(plan: Exclude<ReconciliationPlan, { action: 'refuse' | 'noop' }>, directoryEvidence: Awaited<ReturnType<ControlledPersistenceStore['requiredDirectoryEvidence']>>, writer: JournalWriter): Promise<Map<string, string>> {
    const required = new Set(directoryEvidence.map((item) => item.path));
    const authorizedRoots = new Map(directoryEvidence.map((item) => [item.path, item.state.root]));
    const ordered = [...required].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
    const observedDirectories = new Set(directoryEvidence.filter((item) => item.state.state === 'existing-directory').map((item) => item.path));
    const createdByOperation = new Map<string, string>();
    for (const directory of ordered) {
      const existing = await this.physical.inspectPath(directory, true);
      const expected = directoryEvidence.find((item) => item.path === directory);
      if (!expected) throw new Error(`Missing journaled directory evidence: ${directory}`);
      if (existing) {
        if (!existing.isDirectory()) throw new Error(`Required directory is occupied by a non-directory: ${directory}`);
        const createdIdentity = createdByOperation.get(directory);
        if (createdIdentity) {
          if (createdIdentity !== `${existing.devToken}:${existing.inoToken}`) throw new Error(`Operation-created directory was substituted: ${directory}`);
        } else if (expected.state.state !== 'existing-directory' || !expected.identity || `${existing.devToken}:${existing.inoToken}` !== `${expected.identity.dev}:${expected.identity.ino}` || !observedDirectories.has(directory)) throw new Error(`Required directory identity changed after admission: ${directory}`);
        createdByOperation.set(directory, `${existing.devToken}:${existing.inoToken}`);
        continue;
      }
      if (expected.state.state !== 'absent' || expected.identity) throw new Error(`Previously observed directory disappeared: ${directory}`);
      if (observedDirectories.has(directory)) throw new Error(`Previously observed directory disappeared: ${directory}`);
      await this.appendEvent(writer, 'directory-create-intent', { path: directory, expected: 'absent' });
      const absolute = this.physical.absoluteVaultPath(directory);
      await mkdir(absolute, { mode: 0o755 });
      await syncDirectory(dirname(absolute));
      const created = await this.physical.inspectPath(directory, false);
      if (!created?.isDirectory()) throw new Error(`Created directory failed physical verification: ${directory}`);
      const authorizedRoot = authorizedRoots.get(directory);
      const repositoryRoot = plan.preconditions.find((item): item is Extract<import('./types').ExecutionPrecondition, { kind: 'repository-complete' }> => item.kind === 'repository-complete')?.root;
      if (directory === authorizedRoot && (directory === repositoryRoot || directory === '998-Media')) await this.physical.authorizeCreatedRepositoryRoot(directory);
      createdByOperation.set(directory, `${created.devToken}:${created.inoToken}`);
      await this.appendEvent(writer, 'directory-created', { path: directory, dev: created.devToken, ino: created.inoToken });
    }
    await this.assertDirectoryPins(createdByOperation);
    return createdByOperation;
  }
  private async requiredDirectoryEvidence(plan: Exclude<ReconciliationPlan, { action: 'refuse' | 'noop' }>, observation: LockedAdmission['observations'][number]): Promise<Array<{ path: string; state: { kind: 'directory-state'; path: string; root: string; state: 'absent' | 'existing-directory' }; identity: { dev: string; ino: string } | null }>> {
    const repositoryCondition = plan.preconditions.find((item): item is Extract<import('./types').ExecutionPrecondition, { kind: 'repository-complete' }> => item.kind === 'repository-complete');
    const candidates = new Map<string, string>();
    for (const dir of plan.requiredDirectories) {
      const root = dir === '998-Media' || dir.startsWith('998-Media/') ? '998-Media' : repositoryCondition?.root;
      if (!root || (dir !== root && !dir.startsWith(`${root}/`))) throw new Error(`Directory is outside its authorized root: ${dir}`);
      let current = dir;
      while (current !== root) { candidates.set(current, root); const parent = dirname(current).split('\\').join('/'); if (!parent || parent === '.') break; current = parent; }
      candidates.set(root, root);
    }
    const existing = new Set([...observation.repository.entries, ...(observation.assets?.entries ?? [])].filter((entry) => entry.kind === 'directory').map((entry) => entry.path));
    const results: Array<{ path: string; state: { kind: 'directory-state'; path: string; root: string; state: 'absent' | 'existing-directory' }; identity: { dev: string; ino: string } | null }> = [];
    for (const [path, root] of [...candidates.entries()].sort((a, b) => a[0].split('/').length - b[0].split('/').length || a[0].localeCompare(b[0]))) {
      const state = existing.has(path) ? 'existing-directory' as const : 'absent' as const;
      const info = await this.physical.inspectPath(path, true);
      if (state === 'existing-directory' && (!info?.isDirectory()) || state === 'absent' && info) throw new Error(`Required directory changed between admission and journal preparation: ${path}`);
      results.push({ path, state: { kind: 'directory-state', path, root, state }, identity: info ? { dev: info.devToken, ino: info.inoToken } : null });
    }
    return results;
  }
  private async assertDirectoryPins(pins: Map<string, string>): Promise<void> {
    for (const [path, identity] of pins) {
      const current = await this.physical.inspectPath(path, false);
      if (!current?.isDirectory() || `${current.devToken}:${current.inoToken}` !== identity) throw new Error(`Authorized directory identity changed during transaction: ${path}`);
    }
  }
  private async publishStage(stage: { path: string; destination: string; digest: string; identity: { dev: bigint; ino: bigint }; kind: 'asset' | 'note'; retired?: boolean }, writer: JournalWriter, directoryPins: Map<string, string>): Promise<void> {
    await this.assertDirectoryPins(directoryPins);
    const currentStage = await open(stage.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let stageBytes: Uint8Array; let stageStat;
    try { stageStat = await currentStage.stat({ bigint: true }); stageBytes = new Uint8Array(await currentStage.readFile()); }
    finally { await currentStage.close(); }
    if (!stageStat.isFile() || stageStat.nlink !== BigInt(1) || stageStat.dev !== stage.identity.dev || stageStat.ino !== stage.identity.ino || sha256(stageBytes) !== stage.digest) throw new Error(`Staging ownership or digest check failed: ${stage.path}`);
    if (await this.physical.inspectPath(stage.destination, true)) throw new Error(`Publication destination is occupied: ${stage.destination}`);
    await this.appendEvent(writer, 'publication-intent', { stage: stage.path, destination: stage.destination, digest: stage.digest, kind: stage.kind });
    await this.assertDirectoryPins(directoryPins);
    await this.physical.trustedScopeEvidence();
    if (await this.physical.inspectPath(stage.destination, true)) throw new Error(`Publication destination appeared after its intent: ${stage.destination}`);
    await this.assertDirectoryPins(directoryPins);
    const destination = this.physical.absoluteVaultPath(stage.destination);
    await link(stage.path, destination);
    await syncDirectory(dirname(destination));
    const physicalPublished = await this.physical.inspectPath(stage.destination, false, 2);
    if (!physicalPublished?.isFile() || physicalPublished.devToken !== stage.identity.dev.toString() || physicalPublished.inoToken !== stage.identity.ino.toString()) throw new Error(`Published destination physical identity mismatch: ${stage.destination}`);
    const published = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await published.stat({ bigint: true }); const bytes = new Uint8Array(await published.readFile());
      if (!stat.isFile() || stat.nlink !== BigInt(2) || stat.dev !== stage.identity.dev || stat.ino !== stage.identity.ino || sha256(bytes) !== stage.digest) throw new Error(`Published object verification failed: ${stage.destination}`);
    } finally { await published.close(); }
    await this.appendEvent(writer, 'published', { destination: stage.destination, digest: stage.digest, dev: stage.identity.dev.toString(), ino: stage.identity.ino.toString() });
    await this.retireOneStage(stage, writer);
  }
  private async retireOneStage(stage: { path: string; destination: string; digest: string; identity: { dev: bigint; ino: bigint }; kind: 'asset' | 'note'; retired?: boolean }, writer: JournalWriter): Promise<void> {
    const handle = await open(stage.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat({ bigint: true }); const bytes = new Uint8Array(await handle.readFile());
      if (stat.dev !== stage.identity.dev || stat.ino !== stage.identity.ino || stat.nlink !== BigInt(2) || sha256(bytes) !== stage.digest) throw new Error(`Uncertain staging ownership; preserved ${stage.path}`);
    } finally { await handle.close(); }
    const destination = await open(this.physical.absoluteVaultPath(stage.destination), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { const published = await destination.stat({ bigint: true }); if (published.dev !== stage.identity.dev || published.ino !== stage.identity.ino) throw new Error(`Staging publication identity changed: ${stage.destination}`); }
    finally { await destination.close(); }
    await this.appendEvent(writer, 'staging-retire-intent', { path: stage.path, digest: stage.digest });
    await unlink(stage.path); await syncDirectory(dirname(stage.path));
    await this.appendEvent(writer, 'staging-retired', { path: stage.path });
    stage.retired = true;
  }
  private async retireStages(staged: Array<{ path: string; destination: string; digest: string; identity: { dev: bigint; ino: bigint }; kind: 'asset' | 'note'; retired?: boolean }>, writer: JournalWriter): Promise<void> {
    for (const stage of staged) {
      if (stage.retired) continue;
      const handle = await open(stage.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let stat; try { stat = await handle.stat({ bigint: true }); } finally { await handle.close(); }
      if (stat.dev !== stage.identity.dev || stat.ino !== stage.identity.ino || (stat.nlink !== BigInt(1) && stat.nlink !== BigInt(2))) throw new Error(`Unexpected stage link state: ${stage.path}`);
      const bytesHandle = await open(stage.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let bytes: Uint8Array; try { bytes = new Uint8Array(await bytesHandle.readFile()); } finally { await bytesHandle.close(); }
      if (sha256(bytes) !== stage.digest) throw new Error(`Staged bytes changed before retirement: ${stage.path}`);
      if (stat.nlink === BigInt(2)) {
        const destination = await open(this.physical.absoluteVaultPath(stage.destination), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try { const published = await destination.stat({ bigint: true }); if (published.dev !== stage.identity.dev || published.ino !== stage.identity.ino) throw new Error(`Staging publication identity changed: ${stage.destination}`); }
        finally { await destination.close(); }
      }
      await this.appendEvent(writer, 'staging-retire-intent', { path: stage.path, digest: stage.digest });
      await unlink(stage.path); await syncDirectory(dirname(stage.path));
      await this.appendEvent(writer, 'staging-retired', { path: stage.path });
    }
  }
  private async processAppend(plan: Exclude<ReconciliationPlan, { action: 'refuse' | 'noop' }>, preimage: string, intended: string, writer: JournalWriter, directoryPins: Map<string, string>): Promise<void> {
    const state = await this.runtime.process.editableState(plan.destination);
    if (state !== 'closed') throw new Error(`Append target editor state is ${state}; refusing Vault.process`);
    const bytes = encoder.encode(preimage);
    const noteCondition = plan.preconditions.find((item): item is Extract<import('./types').ExecutionPrecondition, { kind: 'note-identity-and-digest' }> => item.kind === 'note-identity-and-digest');
    if (sha256(bytes) !== noteCondition?.sha256) throw new Error('Append preimage does not match the accepted note digest');
    await this.assertDirectoryPins(directoryPins);
    await this.physical.trustedScopeEvidence();
    const physicalBeforeIntent = await this.physical.readVerifiedFile(plan.destination);
    const inspectedBeforeIntent = inspectNote({ path: plan.destination, kind: 'file', content: decoder.decode(physicalBeforeIntent) });
    if (!sameArray(physicalBeforeIntent, bytes) || inspectedBeforeIntent.citekey !== plan.source.citekey || inspectedBeforeIntent.uri !== plan.source.uri || inspectedBeforeIntent.managedMalformed) throw new Error('Append target identity, containment, or exact preimage changed before process intent');
    await this.appendEvent(writer, 'append-intent', { path: plan.destination, preimage, preimageDigest: sha256(bytes), intended, intendedDigest: sha256(encoder.encode(intended)) });
    const finalEditorState = await this.runtime.process.editableState(plan.destination);
    if (finalEditorState !== 'closed') throw new Error(`Append target editor state changed to ${finalEditorState} before Vault.process`);
    await this.assertDirectoryPins(directoryPins);
    await this.physical.trustedScopeEvidence();
    const currentTarget = await this.physical.readVerifiedFile(plan.destination);
    const currentNote = inspectNote({ path: plan.destination, kind: 'file', content: decoder.decode(currentTarget) });
    if (!sameArray(currentTarget, bytes) || currentNote.citekey !== plan.source.citekey || currentNote.uri !== plan.source.uri || currentNote.managedMalformed) throw new Error('Append target changed immediately before Vault.process');
    let callbackCalled = false;
    try {
      await this.runtime.process.process(plan.destination, (current) => {
        callbackCalled = true;
        if (current !== preimage || sha256(encoder.encode(current)) !== sha256(bytes)) throw new Error('Vault.process current content differs from the exact authorized preimage');
        return intended;
      });
      if (!callbackCalled) throw new Error('Vault.process resolved without invoking its synchronous callback');
    } catch (error) {
      const current = await this.physical.readVerifiedFile(plan.destination).then((value) => decoder.decode(value)).catch(() => null);
      await this.appendEvent(writer, 'append-runtime-error', { path: plan.destination, error: String(error), observedPostimage: current === intended, observedPreimage: current === preimage });
      throw error;
    }
    const current = decoder.decode(await this.physical.readVerifiedFile(plan.destination));
    if (current !== intended) throw new Error('Vault.process postimage verification failed');
    await this.appendEvent(writer, 'append-verified', { path: plan.destination, digest: sha256(encoder.encode(intended)) });
  }
}
