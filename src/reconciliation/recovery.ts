import { createHash } from 'crypto';
import { constants } from 'fs';
import { open, readdir, unlink } from 'fs/promises';
import { basename, join } from 'path';
import { coordinatorForVault } from './persistence';
import { LinuxPhysicalAdmissionReader } from './physical';
import { OperationJournalRecord, appendOperationJournalRecord, managedMutationEligible, validateOperationJournalHistory } from './journal';
import { inspectNote } from './engine';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

export type RecoveryClassification = 'confirmed-complete' | 'intended-effects-observed' | 'no-permanent-effects' | 'partially-completed' | 'divergent' | 'indeterminate' | 'invalid-or-unsupported';
export type RecoveryDecision = 'acknowledge-observed-state' | 'retire-proven-private-stage';
export interface RecoveryObjectEvidence {
  path: string;
  expected: string;
  observed: 'absent' | 'original' | 'intended' | 'matching-digest' | 'divergent' | 'unsafe' | 'unreadable';
  digest?: string;
  identity?: string;
  detail?: string;
}
export interface RecoveryArtifactEvidence {
  path: string;
  operationId: string | null;
  kind: 'staging-file' | 'unknown-private-object';
  digest?: string;
  identity?: string;
  linkCount?: number;
  observed?: 'present' | 'absent' | 'unsafe' | 'unreadable';
  attributable: boolean;
  detail?: string;
}
export interface RecoveryOperationReport {
  operationId: string;
  classification: RecoveryClassification;
  historyState: 'completed' | 'interrupted' | 'unresolved' | 'operator-resolved' | 'invalid';
  evidenceDigest: string;
  reportDigest: string;
  records: number;
  findings: string[];
  note: RecoveryObjectEvidence;
  assets: RecoveryObjectEvidence[];
  directories: RecoveryObjectEvidence[];
  artifacts: RecoveryArtifactEvidence[];
  operatorResolutions: Array<{ decision: RecoveryDecision; rationale: string; reportDigest: string; evidenceDigest: string }>;
  resolutionEligible: boolean;
  /** Whether present physical observations completed; separate from historical completion. */
  observationComplete: boolean;
}
export interface RecoveryInspectionReport {
  inspectedAt: string;
  operations: RecoveryOperationReport[];
  artifacts: RecoveryArtifactEvidence[];
  findings: string[];
  blocksManagedMutation: boolean;
}
export interface RecoveryResolutionRequest {
  operationId: string;
  decision: RecoveryDecision;
  reportDigest: string;
  rationale: string;
  artifactPath?: string;
}
export type RecoveryResolutionResult = { status: 'resolved' | 'refused' | 'cancelled'; report?: RecoveryInspectionReport; message: string };

function asRecord(value: unknown): Record<string, unknown> | null { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null; }
export class NonDestructiveRecoveryService {
  private readonly recoveryRelative: string;
  private readonly stagingRelative: string;
  private readonly recoveryAbsolute: string;
  private readonly stagingAbsolute: string;
  constructor(private readonly physical: LinuxPhysicalAdmissionReader) {
    this.recoveryRelative = physical.getPrivateStorageRelativePath('recovery');
    this.stagingRelative = physical.getPrivateStorageRelativePath('staging');
    this.recoveryAbsolute = physical.getPrivateStoragePath('recovery');
    this.stagingAbsolute = physical.getPrivateStoragePath('staging');
  }
  async inspect(signal?: AbortSignal): Promise<RecoveryInspectionReport> {
    const result = await coordinatorForVault(this.physical.vaultIdentity).run(() => this.inspectLocked(signal), signal);
    return result ?? { inspectedAt: new Date().toISOString(), operations: [], artifacts: [], findings: ['Recovery inspection was cancelled before admission.'], blocksManagedMutation: true };
  }
  private async inspectLocked(signal?: AbortSignal): Promise<RecoveryInspectionReport> {
    const report: RecoveryInspectionReport = { inspectedAt: new Date().toISOString(), operations: [], artifacts: [], findings: [], blocksManagedMutation: false };
    if (signal?.aborted) return { ...report, findings: ['Recovery inspection was cancelled.'], blocksManagedMutation: true };
    try { await this.physical.trustedScopeEvidence(); }
    catch (error) { return { ...report, findings: [`Trusted vault/storage continuity could not be reestablished: ${String(error)}`], blocksManagedMutation: true }; }
    const recoveryInfo = await this.physical.inspectPath(this.recoveryRelative, true);
    const stagingInfo = await this.physical.inspectPath(this.stagingRelative, true);
    const validatedHistories: OperationJournalRecord[][] = [];
    const validById: Array<[string, OperationJournalRecord[]]> = [];
    if ((recoveryInfo && !recoveryInfo.isDirectory()) || (stagingInfo && !stagingInfo.isDirectory())) return { ...report, findings: ['A private recovery/staging path is not a directory.'], blocksManagedMutation: true };
    if (!recoveryInfo && !stagingInfo) return report;
    for (const [relative, info, absolute, label] of [[this.recoveryRelative, recoveryInfo, this.recoveryAbsolute, 'recovery'], [this.stagingRelative, stagingInfo, this.stagingAbsolute, 'staging']] as const) {
      if (!info) continue;
      if ((info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid())) {
        report.findings.push(`Private ${label} directory ownership or permissions are unsafe.`); report.blocksManagedMutation = true;
      }
      const after = await this.physical.inspectPath(relative, false);
      if (!after || after.devToken !== info.devToken || after.inoToken !== info.inoToken) { report.findings.push(`Private ${label} directory changed during inspection.`); report.blocksManagedMutation = true; }
      if (label === 'staging') {
        const names = await readdir(absolute);
        for (const name of names) {
          const artifact = await this.inspectStageArtifact(join(relative, name), name);
          report.artifacts.push(artifact);
          if (artifact.operationId) {
            const operation = report.operations.find((entry) => entry.operationId === artifact.operationId);
            if (operation) operation.artifacts.push(artifact);
          }
          report.blocksManagedMutation = true;
        }
      }
    }
    if (recoveryInfo) {
      const names = await readdir(this.recoveryAbsolute);
      const groups = new Map<string, unknown[]>();
      for (const name of names.sort()) {
        const match = /^([a-f0-9-]{36})\.(\d{6})\.json$/.exec(name);
        if (!match) { report.artifacts.push({ path: `${this.recoveryRelative}/${name}`, operationId: null, kind: 'unknown-private-object', attributable: false, detail: 'Unrecognized private recovery filename' }); report.blocksManagedMutation = true; continue; }
        try {
          const bytes = await this.readPrivateFile(`${this.recoveryRelative}/${name}`, 1);
          const text = decoder.decode(bytes);
          if (!text.endsWith('\n')) throw new Error('Record lacks its required final newline');
          const parsed = JSON.parse(text) as unknown;
          const record = asRecord(parsed);
          if (!record || record.operationId !== match[1] || record.sequence !== Number(match[2])) throw new Error('Journal filename and record identity disagree');
          const list = groups.get(match[1]) ?? []; list.push(parsed); groups.set(match[1], list);
        } catch (error) {
          const id = match[1];
          report.operations.push(this.invalidOperation(id, `Invalid journal record ${name}: ${String(error)}`));
          report.blocksManagedMutation = true;
        }
      }
      for (const [id, raw] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        try {
          const history = validateOperationJournalHistory(id, raw);
          validatedHistories.push(history);
          validById.push([id, history]);
        } catch (error) {
          report.operations.push(this.invalidOperation(id, `Invalid or unsupported journal history: ${String(error)}`));
          report.blocksManagedMutation = true;
        }
      }
      const authorizedRootTransitions = new Map<string, Array<{ dev: string; ino: string }>>();
      for (const [, history] of validById) for (const record of history) if (record.event === 'directory-created') {
        const transitions = authorizedRootTransitions.get(String(record.payload.path)) ?? [];
        transitions.push({ dev: String(record.payload.dev), ino: String(record.payload.ino) });
        authorizedRootTransitions.set(String(record.payload.path), transitions);
      }
      for (const [, history] of validById) {
        const operation = await this.classifyOperation(history, authorizedRootTransitions);
        report.operations.push(operation);
          if (!['completed', 'operator-resolved'].includes(operation.historyState) || operation.classification === 'indeterminate' || operation.classification === 'invalid-or-unsupported' || !operation.observationComplete) report.blocksManagedMutation = true;
      }
      report.operations.sort((a, b) => a.operationId.localeCompare(b.operationId));
    }
    if (report.artifacts.some((artifact) => !artifact.attributable)) report.findings.push('Unrecognized or unowned private artifacts must be reviewed and preserved.');
    if (!managedMutationEligible(validatedHistories, report.artifacts.filter((artifact) => artifact.kind === 'staging-file' && artifact.observed === 'present').length)) report.blocksManagedMutation = true;
    if (report.operations.some((operation) => operation.historyState === 'interrupted' || operation.historyState === 'unresolved')) report.findings.push('Valid interrupted histories require explicit evidence-bound operator resolution.');
    return report;
  }
  private invalidOperation(operationId: string, message: string): RecoveryOperationReport {
    const evidenceDigest = digest(message);
    return { operationId, classification: 'invalid-or-unsupported', historyState: 'invalid', evidenceDigest, reportDigest: evidenceDigest, records: 0, findings: [message], note: { path: '', expected: 'unknown', observed: 'unreadable', detail: message }, assets: [], directories: [], artifacts: [], operatorResolutions: [], resolutionEligible: false, observationComplete: false };
  }
  private async classifyOperation(history: OperationJournalRecord[], authorizedRootTransitions: ReadonlyMap<string, Array<{ dev: string; ino: string }>>): Promise<RecoveryOperationReport> {
    const first = history[0]; const intent = first.payload; const target = intent.target as Record<string, unknown>; const rawAssets = intent.assets as Array<Record<string, unknown>>; const rawDirectories = intent.directories as Array<Record<string, unknown>>;
    const operationId = first.operationId; const events = history.map((record) => record.event); const terminal = events[events.length - 1];
    const storage = asRecord(intent.vaultAndStorageScope) ?? {};
    const roots = this.physical.getAuthorizedRepositoryRoots();
    let scopeValid = true;
    try {
      const current = await this.physical.trustedScopeEvidence();
      for (const key of ['root', 'rootDevice', 'rootInode', 'filesystemType', 'mount']) if (JSON.stringify(storage[key]) !== JSON.stringify(current[key])) scopeValid = false;
      const oldScopes = asRecord(storage.scopes) ?? {}; const currentScopes = asRecord(current.scopes) ?? {};
      for (const key of Object.keys(oldScopes)) {
        if (JSON.stringify(oldScopes[key]) === JSON.stringify(currentScopes[key])) continue;
        const created = authorizedRootTransitions.get(key) ?? [];
        const authorizedRootAdvance = oldScopes[key] === null && [roots.literature, roots.assets].includes(key) && typeof currentScopes[key] === 'string' && created.some((entry) => (currentScopes[key] as string).startsWith(`${entry.dev}:${entry.ino}:`));
        if (!authorizedRootAdvance) scopeValid = false;
      }
    } catch { scopeValid = false; }
    const findings: string[] = [];
    if (!scopeValid) findings.push('Trusted storage scope identity differs from the operation record.');
    const sourceIdentity = asRecord(intent.sourceIdentity) ?? {};
    const note = await this.inspectPermanentObject(String(target.path), String(target.expected), String(target.intended), target.preimage === null ? undefined : String(target.preimage), String(target.action), roots.literature, undefined, sourceIdentity);
    const assets: RecoveryObjectEvidence[] = [];
    for (const asset of rawAssets) assets.push(await this.inspectPermanentObject(String(asset.path), String(asset.expected), '', undefined, 'asset', roots.assets, String(asset.digest)));
    const publishedEvents = history.filter((entry) => entry.event === 'published');
    if (target.action === 'create' && note.observed === 'intended') {
      const published = publishedEvents.some((entry) => entry.payload.destination === target.path && entry.payload.digest === target.intendedDigest && `${String(entry.payload.dev)}:${String(entry.payload.ino)}` === note.identity);
      const linkedPublication = history.some((entry) => entry.event === 'publication-intent' && entry.payload.destination === target.path && entry.payload.digest === target.intendedDigest && history.some((stage) => ['staged-note', 'staged-asset'].includes(stage.event) && stage.payload.path === entry.payload.stage && stage.payload.destination === target.path && stage.payload.digest === target.intendedDigest && `${String(stage.payload.dev)}:${String(stage.payload.ino)}` === note.identity));
      if (!published && !linkedPublication) { note.observed = 'unreadable'; note.detail = 'Intended content matches, but no publication identity evidence establishes operation ownership.'; }
    }
    if (target.action === 'append' && note.observed === 'intended' && !history.some((entry) => entry.event === 'append-intent' && entry.payload.path === target.path && entry.payload.intendedDigest === target.intendedDigest)) { note.observed = 'unreadable'; note.detail = 'Intended append image matches, but no append intent binds the change to this operation.'; }
    for (let index = 0; index < rawAssets.length; index++) {
      const authorized = rawAssets[index]; const observed = assets[index];
      if (authorized.expected === 'create' && observed.observed === 'matching-digest') {
        const published = publishedEvents.some((entry) => entry.payload.destination === authorized.path && entry.payload.digest === authorized.digest && `${String(entry.payload.dev)}:${String(entry.payload.ino)}` === observed.identity);
        const linkedPublication = history.some((entry) => entry.event === 'publication-intent' && entry.payload.destination === authorized.path && entry.payload.digest === authorized.digest && history.some((stage) => stage.event === 'staged-asset' && stage.payload.path === entry.payload.stage && stage.payload.destination === authorized.path && stage.payload.digest === authorized.digest && `${String(stage.payload.dev)}:${String(stage.payload.ino)}` === observed.identity));
        if (!published && !linkedPublication) { observed.observed = 'unreadable'; observed.detail = 'Matching asset bytes exist without publication identity evidence.'; }
      }
    }
    const directories: RecoveryObjectEvidence[] = [];
    for (const item of rawDirectories) {
      const state = item.state as Record<string, unknown>; const path = String(item.path);
      let info; let observationError: unknown;
      try { info = await this.physical.inspectPath(path, true, 1); }
      catch (firstError) {
        try { info = await this.physical.inspectPath(path, true, 2); }
        catch (secondError) { observationError = secondError ?? firstError; }
      }
      if (observationError !== undefined) {
        directories.push({ path, expected: String(state.state), observed: 'unreadable', detail: `Directory state could not be safely observed: ${String(observationError)}` });
        findings.push(`Directory observation is incomplete for ${path}; historical outcome is retained separately and managed mutation is blocked.`);
        continue;
      }
      if (info && !info.isDirectory()) directories.push({ path, expected: String(state.state), observed: 'unsafe', detail: 'Required directory path is occupied by a non-directory.' });
      else if (state.state === 'existing-directory') {
        const expectedIdentity = asRecord(item.identity);
        const identityMatches = !!info && expectedIdentity?.dev === info.devToken && expectedIdentity?.ino === info.inoToken;
        directories.push({ path, expected: 'existing-directory', observed: !info ? 'unreadable' : identityMatches ? 'original' : 'divergent', identity: info ? `${info.devToken}:${info.inoToken}` : undefined, detail: !info ? 'A previously observed directory is now unavailable.' : !identityMatches ? 'Previously existing directory identity changed.' : undefined });
      }
      else {
        const created = history.find((entry) => entry.event === 'directory-created' && entry.payload.path === path);
        const identity = created ? `${String(created.payload.dev)}:${String(created.payload.ino)}` : undefined;
        directories.push({ path, expected: 'absent', observed: !info ? 'absent' : created && `${info.devToken}:${info.inoToken}` === identity ? 'intended' : 'divergent', identity: info ? `${info.devToken}:${info.inoToken}` : undefined, detail: info && !created ? 'Directory exists without recorded creation identity.' : undefined });
      }
    }
    const operationArtifacts = await this.findOperationArtifacts(operationId, history);
    this.reconcileRetirementHistory(operationArtifacts, history);
    const allEvidence = { operationId, history: history.map((entry) => entry.recordDigest), note, assets, directories, artifacts: operationArtifacts, scopeValid };
    const evidenceDigest = digest(JSON.stringify(allEvidence));
    const observationComplete = scopeValid && [note, ...assets, ...directories].every((entry) => entry.observed !== 'unsafe' && entry.observed !== 'unreadable');
    const resolutionRecords = history.filter((entry) => entry.event === 'operator-resolution').map((entry) => ({ decision: entry.payload.decision as RecoveryDecision, rationale: String(entry.payload.rationale), reportDigest: String(entry.payload.reportDigest), evidenceDigest: String(entry.payload.evidenceDigest) }));
    if (terminal === 'complete') return { operationId, classification: scopeValid ? 'confirmed-complete' : 'indeterminate', historyState: 'completed', evidenceDigest, reportDigest: digest(`${operationId}:${evidenceDigest}:${terminal}`), records: history.length, findings: [...(scopeValid ? ['The recorded operation reached a validated complete state; later ordinary content changes do not alter that historical outcome.'] : []), ...findings], note, assets, directories, artifacts: operationArtifacts, operatorResolutions: resolutionRecords, resolutionEligible: false, observationComplete };
    if (terminal === 'operator-resolution') return { operationId, classification: scopeValid ? this.classifyObserved(note, assets, directories) : 'indeterminate', historyState: 'operator-resolved', evidenceDigest, reportDigest: digest(`${operationId}:${evidenceDigest}:${history[history.length - 1].recordDigest}`), records: history.length, findings: ['A distinct operator resolution is recorded; obtain a fresh reconciliation plan before another import.', ...findings], note, assets, directories, artifacts: operationArtifacts, operatorResolutions: resolutionRecords, resolutionEligible: false, observationComplete };
    const classification = scopeValid ? this.classifyObserved(note, assets, directories) : 'indeterminate';
    if (operationArtifacts.some((artifact) => !artifact.attributable)) findings.push('Operation has an unowned private staging artifact.');
    if (classification === 'no-permanent-effects') findings.push('No permanent effects are established; inspect the exact preimage and explicitly acknowledge or replan.');
    if (classification === 'intended-effects-observed') findings.push('All authorized permanent effects are observable, but the journal lacks a validated completion record; historical completion is not inferred.');
    if (classification === 'partially-completed') findings.push('Some authorized effects are present; preserve them and use a fresh planner result after explicit acknowledgement.');
    if (classification === 'divergent') findings.push('Current content or directory state differs from both recorded states; review and preserve operator changes before resolving.');
    if (classification === 'indeterminate') findings.push('Available evidence cannot establish ownership or state; this operation cannot be unblocked by the current resolution interface.');
    const historyState = terminal === 'unresolved' ? 'unresolved' : 'interrupted';
    return { operationId, classification, historyState, evidenceDigest, reportDigest: digest(`${operationId}:${evidenceDigest}:${history.map((entry) => entry.recordDigest).join(':')}`), records: history.length, findings, note, assets, directories, artifacts: operationArtifacts, operatorResolutions: resolutionRecords, resolutionEligible: scopeValid && observationComplete && operationArtifacts.every((artifact) => artifact.attributable) && classification !== 'indeterminate' && classification !== 'invalid-or-unsupported', observationComplete };
  }
  private classifyObserved(note: RecoveryObjectEvidence, assets: RecoveryObjectEvidence[], directories: RecoveryObjectEvidence[]): RecoveryClassification {
    const state = (evidence: RecoveryObjectEvidence) => evidence.observed;
    if ([note, ...assets, ...directories].some((entry) => state(entry) === 'unsafe' || state(entry) === 'unreadable')) return 'indeterminate';
    if ([note, ...assets, ...directories].some((entry) => state(entry) === 'divergent')) return 'divergent';
    const notePermanent = note.observed === 'intended';
    const assetsReady = assets.every((asset) => asset.observed === 'matching-digest');
    const directoriesReady = directories.every((directory) => directory.expected === 'existing-directory' ? directory.observed === 'original' : directory.observed === 'intended');
    if (notePermanent && assetsReady && directoriesReady) return 'intended-effects-observed';
    const anyEffect = notePermanent || assets.some((asset) => asset.expected === 'create' && asset.observed === 'matching-digest') || directories.some((directory) => directory.expected === 'absent' && directory.observed === 'intended');
    if (!anyEffect) return 'no-permanent-effects';
    return 'partially-completed';
  }
  private async inspectPermanentObject(path: string, expected: string, intended: string, preimage: string | undefined, action: string, root: string, assetDigest?: string, sourceIdentity?: Record<string, unknown>): Promise<RecoveryObjectEvidence> {
    if (path !== root && !path.startsWith(`${root}/`)) return { path, expected, observed: 'unsafe', detail: 'Target is outside the authorized storage scope.' };
    try {
      let info;
      try { info = await this.physical.inspectPath(path, true, 1); }
      catch { info = await this.physical.inspectPath(path, true, 2); }
      if (!info) return { path, expected, observed: expected === 'absent' || expected === 'create' ? 'absent' : 'divergent' };
      if (!info.isFile() || !['1', '2'].includes(info.nlinkToken)) return { path, expected, observed: 'unsafe', detail: 'Target is not a regular file with an expected operation publication link count.' };
      if (info.nlinkToken === '2' && (action === 'append' || expected === 'reuse')) return { path, expected, observed: 'unsafe', detail: 'This target type cannot have an operation-owned transient publication link.' };
      const bytes = await this.readPhysicalFile(path, Number(info.nlinkToken)); const actualDigest = digest(bytes);
      if (action === 'asset') {
        return { path, expected, observed: actualDigest === assetDigest ? 'matching-digest' : 'divergent', digest: actualDigest, identity: `${info.devToken}:${info.inoToken}`, detail: actualDigest === assetDigest ? undefined : 'Asset bytes differ from the authorized digest.' };
      }
      const text = decoder.decode(bytes);
      const identity = inspectNote({ path, kind: 'file', content: text });
      if (identity.malformedIdentity || identity.citekey !== sourceIdentity?.citekey || identity.uri !== sourceIdentity?.uri) return { path, expected, observed: 'divergent', digest: actualDigest, identity: `${info.devToken}:${info.inoToken}`, detail: 'Note identity differs from the recorded Zotero source identity.' };
      if (action === 'append' && preimage !== undefined && sameText(text, preimage)) return { path, expected, observed: 'original', digest: actualDigest, identity: `${info.devToken}:${info.inoToken}` };
      if (text === intended && intended.length > 0) return { path, expected, observed: 'intended', digest: actualDigest, identity: `${info.devToken}:${info.inoToken}` };
      return { path, expected, observed: 'divergent', digest: actualDigest, identity: `${info.devToken}:${info.inoToken}`, detail: 'Existing content differs from both recorded operation images.' };
    } catch (error) { return { path, expected, observed: 'unreadable', detail: String(error) }; }
  }
  private async readPhysicalFile(path: string, links: number): Promise<Uint8Array> {
    const info = await this.physical.inspectPath(path, false, links);
    if (!info?.isFile() || info.nlinkToken !== String(links)) throw new Error('Recovery target type/link count is unsafe');
    const absolute = this.physical.absoluteVaultPath(path);
    const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== BigInt(links) || before.dev.toString() !== info.devToken || before.ino.toString() !== info.inoToken) throw new Error('Opened recovery target identity differs from inspected path');
      const bytes = new Uint8Array(await handle.readFile());
      const after = await handle.stat({ bigint: true }); const final = await this.physical.inspectPath(path, false, links);
      if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino || after.nlink !== before.nlink || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || !final || final.devToken !== info.devToken || final.inoToken !== info.inoToken || String(bytes.length) !== after.size.toString()) throw new Error('Recovery target changed during read');
      return bytes;
    } finally { await handle.close(); }
  }
  private async readPrivateFile(path: string, links: number): Promise<Uint8Array> {
    const info = await this.physical.inspectPath(path, false, links);
    if (!info?.isFile() || info.nlinkToken !== String(links) || (info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid())) throw new Error('Private recovery file has unsafe type, ownership, permissions, or link count');
    return this.readPhysicalFile(path, links);
  }
  private async inspectStageArtifact(relative: string, name: string): Promise<RecoveryArtifactEvidence> {
    const match = /^([a-f0-9-]{36})\.(?:asset\.\d+|note)\.stage$/.exec(name);
    const operationId = match?.[1] ?? null;
    try {
      const initial = await this.physical.inspectPath(relative, false, 1).catch(async () => this.physical.inspectPath(relative, false, 2));
      if (!initial?.isFile() || (initial.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && initial.uid !== process.getuid()) || !['1', '2'].includes(initial.nlinkToken)) throw new Error('Staging object has unsafe file type, ownership, permissions, or link count');
      const links = Number(initial.nlinkToken); const bytes = await this.readPhysicalFile(relative, links); const actual = digest(bytes);
      const historical = operationId ? await this.findHistoryStage(operationId, relative, actual, initial.devToken, initial.inoToken) : null;
      let attributable = !!historical; let detail = attributable ? undefined : 'No matching staged-object identity record establishes ownership.';
      if (attributable && links === 2 && operationId) {
        const published = await this.stagePublishedDestination(operationId, relative);
        if (!published) { attributable = false; detail = 'The second hard link has no matching authorized publication intent.'; }
        else {
          try {
            const targetInfo = await this.physical.inspectPath(published.path, false, 2);
            const targetBytes = await this.readPhysicalFile(published.path, 2);
            if (!targetInfo || targetInfo.devToken !== initial.devToken || targetInfo.inoToken !== initial.inoToken || digest(targetBytes) !== actual || !sameBytes(targetBytes, bytes)) { attributable = false; detail = 'The second hard link does not resolve to the recorded publication target and bytes.'; }
          } catch (error) { attributable = false; detail = `The authorized publication link cannot be verified: ${String(error)}`; }
        }
      }
      return { path: relative, operationId, kind: 'staging-file', digest: actual, identity: `${initial.devToken}:${initial.inoToken}`, linkCount: links, attributable, observed: 'present', detail };
    } catch (error) { return { path: relative, operationId, kind: 'staging-file', attributable: false, detail: String(error) }; }
  }
  private async findHistoryStage(operationId: string, relative: string, actualDigest: string, dev: string, ino: string): Promise<boolean> {
    const names = await readdir(this.recoveryAbsolute).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.startsWith(`${operationId}.`)) continue;
      const match = /^([a-f0-9-]{36})\.(\d{6})\.json$/.exec(name); if (!match) continue;
      try {
        const parsed = JSON.parse(decoder.decode(await this.readPrivateFile(`${this.recoveryRelative}/${name}`, 1))) as Record<string, unknown>;
        const payload = asRecord(parsed.payload); if (!payload) continue;
        if (['staged-asset', 'staged-note'].includes(String(parsed.event)) && payload.path === this.physical.absoluteVaultPath(relative) && payload.digest === actualDigest && payload.dev === dev && payload.ino === ino) return true;
      } catch { return false; }
    }
    return false;
  }
  private async findOperationArtifacts(operationId: string, history: OperationJournalRecord[]): Promise<RecoveryArtifactEvidence[]> {
    const names = await readdir(this.stagingAbsolute).catch(() => [] as string[]);
    const expected = history.filter((event) => ['staged-asset', 'staged-note'].includes(event.event));
    const result: RecoveryArtifactEvidence[] = [];
    for (const name of names.sort()) {
      if (!name.startsWith(`${operationId}.`)) continue;
      const relative = `${this.stagingRelative}/${name}`;
      const artifact = await this.inspectStageArtifact(relative, name);
      const stageRecord = expected.find((event) => event.payload.path === this.physical.absoluteVaultPath(relative));
      result.push({ ...artifact, attributable: !!stageRecord && artifact.attributable });
    }
    for (const stageRecord of expected) {
      const relative = join(this.stagingRelative, basename(String(stageRecord.payload.path)));
      if (result.some((entry) => entry.path === relative)) continue;
      const retired = history.some((entry) => entry.event === 'staging-retired' && entry.payload.path === stageRecord.payload.path);
      result.push({ path: relative, operationId, kind: 'staging-file', digest: String(stageRecord.payload.digest), identity: `${String(stageRecord.payload.dev)}:${String(stageRecord.payload.ino)}`, attributable: true, observed: 'absent', detail: retired ? 'Private stage retirement is recorded.' : 'Recorded stage is absent; inspect its retirement decision history.' });
    }
    return result;
  }
  private reconcileRetirementHistory(artifacts: RecoveryArtifactEvidence[], history: OperationJournalRecord[]): void {
    for (const decision of history.filter((entry) => entry.event === 'operator-artifact-retirement')) {
      const artifact = artifacts.find((entry) => this.physical.absoluteVaultPath(entry.path) === decision.payload.path);
      if (!artifact || artifact.digest !== decision.payload.digest || artifact.identity !== `${String(decision.payload.dev)}:${String(decision.payload.ino)}`) continue;
      const retired = history.some((entry) => entry.event === 'staging-retired' && entry.payload.path === decision.payload.path);
      if (artifact.observed === 'absent' && !retired) artifact.detail = 'Operator retirement was authorized and the private link is absent; its completion event remains to be recorded.';
    }
  }
  async resolve(request: RecoveryResolutionRequest, signal?: AbortSignal): Promise<RecoveryResolutionResult> {
    if (!request || typeof request.operationId !== 'string' || typeof request.rationale !== 'string' || request.rationale.trim().length < 8 || !['acknowledge-observed-state', 'retire-proven-private-stage'].includes(request.decision) || !/^[a-f0-9]{64}$/.test(request.reportDigest)) return { status: 'refused', message: 'Malformed recovery resolution request.' };
    const result = await coordinatorForVault(this.physical.vaultIdentity).run(async () => {
      const report = await this.inspectLocked(signal);
      if (signal?.aborted) return { status: 'cancelled' as const, report, message: 'Resolution cancelled before action.' };
      const operation = report.operations.find((entry) => entry.operationId === request.operationId);
      if (!operation || operation.reportDigest !== request.reportDigest || !operation.resolutionEligible) return { status: 'refused' as const, report, message: 'Recovery evidence changed, is invalid, or is not eligible for operator resolution.' };
      const currentRecords = await this.loadHistory(request.operationId);
      if (!currentRecords.length) return { status: 'refused' as const, report, message: 'Operation history disappeared before resolution.' };
      if (request.decision === 'retire-proven-private-stage') {
        const artifact = operation.artifacts.find((entry) => entry.path === request.artifactPath && entry.attributable && entry.identity && entry.digest && entry.linkCount);
        const requestedStagePath = request.artifactPath ? this.physical.absoluteVaultPath(request.artifactPath) : '';
        const recordedDecision = currentRecords.find((entry) => entry.event === 'operator-artifact-retirement' && entry.payload.path === requestedStagePath);
        const historicalArtifact = operation.artifacts.find((entry) => entry.path === request.artifactPath && entry.attributable && entry.observed === 'absent');
        if (!request.artifactPath || (!artifact && !historicalArtifact)) return { status: 'refused' as const, report, message: 'The selected private stage lacks operation-owned identity evidence.' };
        const selected = artifact ?? historicalArtifact;
        if (!selected?.identity || !selected.digest) return { status: 'refused' as const, report, message: 'Private stage identity evidence is incomplete.' };
        const stagePath = this.physical.absoluteVaultPath(request.artifactPath);
        const alreadyRetired = currentRecords.some((entry) => entry.event === 'staging-retired' && entry.payload.path === stagePath);
        if (alreadyRetired) return { status: 'refused' as const, report, message: 'This artifact retirement is already recorded; choose another artifact or acknowledge the observed operation state.' };
        if (!recordedDecision) {
          if (!artifact) return { status: 'refused' as const, report, message: 'Absent stage has no matching prior operator retirement decision.' };
          const fresh = await this.inspectStageArtifact(request.artifactPath, basename(request.artifactPath));
          if (!fresh.attributable || fresh.identity !== artifact.identity || fresh.digest !== artifact.digest || fresh.linkCount !== artifact.linkCount) return { status: 'refused' as const, report, message: 'Private stage identity or bytes changed after diagnosis.' };
          const [dev, ino] = artifact.identity.split(':');
          const decision = await appendOperationJournalRecord(this.recoveryAbsolute, request.operationId, currentRecords.length, 'operator-artifact-retirement', { path: stagePath, digest: artifact.digest, dev, ino, reportDigest: operation.reportDigest, evidenceDigest: operation.evidenceDigest, rationale: request.rationale.trim() }, currentRecords[currentRecords.length - 1].recordDigest);
          await appendOperationJournalRecord(this.recoveryAbsolute, request.operationId, currentRecords.length + 1, 'staging-retire-intent', { path: stagePath, digest: artifact.digest }, decision.recordDigest);
        }
        let afterDecision = await this.loadHistory(request.operationId);
        const retireIntentExists = afterDecision.some((entry) => entry.event === 'staging-retire-intent' && entry.payload.path === stagePath);
        if (!retireIntentExists) {
          const tail = afterDecision[afterDecision.length - 1];
          await appendOperationJournalRecord(this.recoveryAbsolute, request.operationId, afterDecision.length, 'staging-retire-intent', { path: stagePath, digest: selected.digest }, tail.recordDigest);
          afterDecision = await this.loadHistory(request.operationId);
        }
        const isAbsent = await this.physical.inspectPath(request.artifactPath, true).then((value) => value === null).catch(() => false);
        if (isAbsent) {
          if (!recordedDecision) return { status: 'refused' as const, report, message: 'Private stage disappeared before its retirement decision was recorded.' };
          const tail = afterDecision[afterDecision.length - 1];
          await appendOperationJournalRecord(this.recoveryAbsolute, request.operationId, afterDecision.length, 'staging-retired', { path: stagePath }, tail.recordDigest);
        } else {
          const fresh = await this.inspectStageArtifact(request.artifactPath, basename(request.artifactPath));
          if (!fresh.attributable || fresh.identity !== selected.identity || fresh.digest !== selected.digest || fresh.observed !== 'present') return { status: 'refused' as const, report, message: 'Private stage changed after its retirement decision.' };
          if ((fresh.linkCount ?? 0) === 2) {
            const destination = await this.stagePublishedDestination(operation.operationId, request.artifactPath);
            if (!destination) return { status: 'refused' as const, report, message: 'Two-link stage lacks matching publication evidence.' };
            const target = await this.readPhysicalFile(destination.path, 2); const stage = await this.readPhysicalFile(request.artifactPath, 2);
            if (!sameBytes(target, stage) || digest(target) !== fresh.digest) return { status: 'refused' as const, report, message: 'Published link and private stage differ.' };
          }
          await this.physical.trustedScopeEvidence();
          const finalStage = await this.inspectStageArtifact(request.artifactPath, basename(request.artifactPath));
          if (!finalStage.attributable || finalStage.identity !== selected.identity || finalStage.digest !== selected.digest || finalStage.linkCount !== fresh.linkCount) return { status: 'refused' as const, report, message: 'Private stage changed immediately before authorized retirement.' };
          await unlink(this.physical.absoluteVaultPath(request.artifactPath));
          await this.syncDir(this.stagingAbsolute);
          const afterUnlink = await this.loadHistory(request.operationId); const tail = afterUnlink[afterUnlink.length - 1];
          await appendOperationJournalRecord(this.recoveryAbsolute, request.operationId, afterUnlink.length, 'staging-retired', { path: stagePath }, tail.recordDigest);
        }
        return { status: 'resolved' as const, report, message: 'The explicitly authorized private artifact retirement was recorded. The operation remains outstanding until a separate final resolution.' };
      }
      if (operation.artifacts.some((entry) => entry.observed !== 'absent')) return { status: 'refused' as const, report, message: 'All attributable private artifacts must be individually resolved before final acknowledgement.' };
      const latestRetireIntent = currentRecords.map((entry, index) => entry.event === 'staging-retire-intent' ? index : -1).reduce((a, b) => Math.max(a, b), -1);
      const latestRetired = currentRecords.map((entry, index) => entry.event === 'staging-retired' ? index : -1).reduce((a, b) => Math.max(a, b), -1);
      if (latestRetireIntent > latestRetired) return { status: 'refused' as const, report, message: 'A private-artifact retirement is still awaiting its recorded outcome.' };
      const currentTail = currentRecords[currentRecords.length - 1];
      await this.physical.trustedScopeEvidence();
      const recoveryDirectory = await this.physical.inspectPath(this.recoveryRelative, false);
      if (!recoveryDirectory?.isDirectory() || (recoveryDirectory.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && recoveryDirectory.uid !== process.getuid())) return { status: 'refused' as const, report, message: 'Private recovery directory identity or access changed before recording resolution.' };
      await appendOperationJournalRecord(this.recoveryAbsolute, request.operationId, currentRecords.length, 'operator-resolution', { decision: request.decision, reportDigest: operation.reportDigest, evidenceDigest: operation.evidenceDigest, rationale: request.rationale.trim() }, currentTail.recordDigest);
      return { status: 'resolved' as const, report, message: 'Final operator resolution was recorded as a distinct outcome; original operation history was preserved.' };
    }, signal);
    return result ?? { status: 'cancelled', message: 'Resolution cancelled while waiting for the vault coordinator.' };
  }
  private async stagePublishedDestination(operationId: string, stageRelative: string): Promise<{ path: string } | null> {
    const history = await this.loadHistory(operationId);
    const stageAbsolute = this.physical.absoluteVaultPath(stageRelative);
    const stageEvent = history.find((entry) => ['staged-asset', 'staged-note'].includes(entry.event) && entry.payload.path === stageAbsolute);
    if (!stageEvent) return null;
    const publication = history.find((entry) => ['published', 'publication-intent'].includes(entry.event) && (entry.event === 'published' ? entry.payload.dev === stageEvent.payload.dev && entry.payload.ino === stageEvent.payload.ino : history.some((confirm) => ['staged-asset', 'staged-note'].includes(confirm.event) && confirm.payload.path === stageEvent.payload.path && confirm.payload.dev === stageEvent.payload.dev && confirm.payload.ino === stageEvent.payload.ino)) && entry.payload.digest === stageEvent.payload.digest);
    return publication ? { path: String(publication.payload.destination) } : null;
  }
  private async loadHistory(operationId: string): Promise<OperationJournalRecord[]> {
    const names = (await readdir(this.recoveryAbsolute)).filter((name) => name.startsWith(`${operationId}.`)).sort();
    const records: OperationJournalRecord[] = [];
    for (const name of names) records.push(JSON.parse(decoder.decode(await this.readPrivateFile(`${this.recoveryRelative}/${name}`, 1))) as OperationJournalRecord);
    return validateOperationJournalHistory(operationId, records);
  }
  private async syncDir(path: string): Promise<void> { const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); try { await handle.sync(); } finally { await handle.close(); } }
}
function sameText(left: string, right: string): boolean { return left === right; }
function sameBytes(left: Uint8Array, right: Uint8Array): boolean { return left.length === right.length && left.every((byte, index) => byte === right[index]); }
