import { ExistingNote, RepositorySnapshot } from './types';
import { PhysicalIdentityEvidence } from './policy';

export interface ReadonlyVaultFile {
  path: string;
  kind: 'file' | 'directory';
  fileHandle?: unknown;
  /** A no-follow size observation supplied by the selected vault adapter when available. */
  byteLength?: number;
  physical?: PhysicalIdentityEvidence;
  linkCount?: number;
}

export interface ScopedEnumerationLimits {
  maxEntries: number;
  maxDepth: number;
  deadlineMs: number;
}

export interface ScopedEnumerationResult {
  status: 'complete' | 'incomplete' | 'unsupported';
  entriesVisited: number;
  errors: string[];
  unavailable: string[];
}

export interface ReadonlyVaultReader {
  getAllLoadedFiles(): ReadonlyVaultFile[];
  /** Optional bounded streaming traversal. Absence means acquisition is unsupported for authoritative discovery. */
  enumerateInScope?(roots: string[], limits: ScopedEnumerationLimits, visit: (entry: ReadonlyVaultFile) => Promise<boolean>): Promise<ScopedEnumerationResult>;
  cachedRead(file: unknown): Promise<string>;
  /** Provider-enforced bounded read. Required for authoritative shared discovery. */
  cachedReadBounded?(file: unknown, maxBytes: number): Promise<{ content: string; bytesRead: number }>;
  readBinary?(file: unknown): Promise<ArrayBuffer | Uint8Array>;
}

function normalizeVaultRoot(root: string): string {
  if (root.startsWith('/') || /^[A-Za-z]:/.test(root) || root.includes('\\')) throw new Error('Configured root must be a vault-relative path using forward slashes');
  const normalized = root.replace(/\/+$/g, '');
  if (normalized.split('/').some((part) => part === '..' || part === '.' || !part)) throw new Error('Configured root must be traversal-free');
  return normalized;
}

const lexical = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
function safeObservedPath(path: string, root: string): boolean {
  void root;
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\') || path.split('/').some((part) => !part || part === '.' || part === '..')) return false;
  return true;
}

function inScope(path: string, root: string): boolean {
  return !root || path === root || path.startsWith(`${root}/`);
}

function inventoryScope(entry: unknown, root: string): { scope: 'inside' | 'outside' | 'unknown'; file?: ReadonlyVaultFile } {
  if (!entry || typeof entry !== 'object') return { scope: 'unknown' };
  const candidate = entry as Partial<ReadonlyVaultFile>;
  if (typeof candidate.path !== 'string' || (candidate.kind !== 'file' && candidate.kind !== 'directory')) return { scope: 'unknown' };
  const rawPath = candidate.path;
  if (safeObservedPath(rawPath, root)) return { scope: inScope(rawPath, root) ? 'inside' : 'outside', file: candidate as ReadonlyVaultFile };
  // Invalid paths which visibly claim the configured subtree are unsafe in-scope
  // records. Other invalid forms have indeterminate scope and cannot be ignored.
  if (!root || rawPath === root || rawPath.startsWith(`${root}/`) || rawPath.startsWith(`${root}\\`)) return { scope: 'inside', file: candidate as ReadonlyVaultFile };
  return { scope: 'unknown' };
}

export interface AssetSnapshot {
  root: string;
  entries: ExistingNote[];
  bytes: Record<string, Uint8Array>;
  observation: { complete: boolean; errors: string[]; unavailable: string[] };
}

export async function discoverAssets(
  reader: ReadonlyVaultReader,
  root: string
): Promise<AssetSnapshot> {
  const normalizedRoot = normalizeVaultRoot(root);
  let all: ReadonlyVaultFile[];
  try { all = reader.getAllLoadedFiles(); }
  catch (error) { return { root: normalizedRoot, entries: [], bytes: {}, observation: { complete: false, errors: [`Enumeration failed: ${String(error)}`], unavailable: [] } }; }
  if (!Array.isArray(all)) return { root: normalizedRoot, entries: [], bytes: {}, observation: { complete: false, errors: ['Asset enumeration returned a malformed inventory'], unavailable: [] } };
  const errors: string[] = [];
  const unavailable: string[] = [];
  const selected: ReadonlyVaultFile[] = [];
  for (const entry of all as unknown[]) {
    const classified = inventoryScope(entry, normalizedRoot);
    if (classified.scope === 'outside') continue;
    if (classified.scope === 'unknown') {
      errors.push('Asset inventory contains an entry with indeterminate scope');
      continue;
    }
    if (!classified.file || !safeObservedPath(classified.file.path, normalizedRoot)) {
      errors.push('Asset inventory contains an unsafe in-scope path');
      continue;
    }
    selected.push(classified.file);
  }
  selected.sort((left, right) => lexical(left.path, right.path));
  const seenAssetPaths = new Set<string>();
  for (const entry of selected) {
    const key = entry.path.normalize('NFC').toLowerCase();
    if (seenAssetPaths.has(key)) errors.push(`Asset inventory contains a duplicate or normalization collision: ${entry.path}`);
    seenAssetPaths.add(key);
  }
  const entries: ExistingNote[] = selected.map((entry) => ({ path: entry.path, kind: entry.kind }));
  if (!reader.readBinary) unavailable.push('Binary observation is unavailable');
  const assets: Record<string, Uint8Array> = {};
  for (const file of selected) {
    if (file.kind !== 'file') continue;
    if (file.fileHandle === undefined) { unavailable.push(`Missing asset handle: ${file.path}`); continue; }
    if (!reader.readBinary) continue;
    try {
      const bytes = await reader.readBinary(file.fileHandle);
      assets[file.path] = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    } catch (error) { errors.push(`Unreadable asset ${file.path}: ${String(error)}`); }
  }
  return { root: normalizedRoot, entries, bytes: assets, observation: { complete: errors.length === 0 && unavailable.length === 0, errors, unavailable } };
}

export async function discoverAssetBytes(reader: ReadonlyVaultReader, root: string): Promise<Record<string, Uint8Array>> {
  const snapshot = await discoverAssets(reader, root);
  if (!snapshot.observation.complete) throw new Error([...snapshot.observation.errors, ...snapshot.observation.unavailable].join('; '));
  return snapshot.bytes;
}

/** Recursively inventories the configured vault-relative root without writes. */
export async function discoverRepository(
  reader: ReadonlyVaultReader,
  root: string
): Promise<RepositorySnapshot> {
  const errors: string[] = [];
  const unavailable: string[] = [];
  const normalizedRoot = normalizeVaultRoot(root);
  let inventory: ReadonlyVaultFile[];
  try {
    inventory = reader.getAllLoadedFiles();
  } catch (error) {
    return { root: normalizedRoot, entries: [], observation: { complete: false, errors: [`Enumeration failed: ${String(error)}`], unavailable: [] }, symlinkSafety: 'unverified' };
  }
  if (!Array.isArray(inventory)) return { root: normalizedRoot, entries: [], observation: { complete: false, errors: ['Enumeration returned a malformed inventory'], unavailable: [] }, symlinkSafety: 'unverified' };
  const observed: ReadonlyVaultFile[] = [];
  for (const entry of inventory as unknown[]) {
    const classified = inventoryScope(entry, normalizedRoot);
    if (classified.scope === 'outside') continue;
    if (classified.scope === 'unknown') {
      errors.push('Enumeration returned an entry with indeterminate scope');
      continue;
    }
    if (!classified.file || !safeObservedPath(classified.file.path, normalizedRoot)) {
      errors.push(`Unsafe in-scope vault path: ${classified.file?.path ?? '(unknown)'}`);
      continue;
    }
    observed.push(classified.file);
  }
  observed.sort((left, right) => lexical(left.path, right.path));
  const seenRepositoryPaths = new Set<string>();
  for (const entry of observed) {
    const key = entry.path.normalize('NFC').toLowerCase();
    if (seenRepositoryPaths.has(key)) errors.push(`Repository inventory contains a duplicate or normalization collision: ${entry.path}`);
    seenRepositoryPaths.add(key);
  }
  const entries: ExistingNote[] = [];
  for (const file of observed) {
    if (file.kind === 'directory') {
      entries.push({ path: file.path, kind: 'directory' });
    } else if (file.path.toLowerCase().endsWith('.md') && file.fileHandle !== undefined) {
      try {
        entries.push({ path: file.path, kind: 'file', content: await reader.cachedRead(file.fileHandle) });
      } catch (error) {
        errors.push(`Unreadable Markdown ${file.path}: ${String(error)}`);
        entries.push({ path: file.path, kind: 'file' });
      }
    } else if (file.path.toLowerCase().endsWith('.md')) {
      unavailable.push(`Missing Markdown handle: ${file.path}`);
      entries.push({ path: file.path, kind: 'file' });
    } else {
      entries.push({ path: file.path, kind: 'file' });
    }
  }
  return { root: normalizedRoot, entries, observation: { complete: errors.length === 0 && unavailable.length === 0, errors, unavailable }, symlinkSafety: 'unverified' };
}
