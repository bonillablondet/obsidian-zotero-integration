import { BigIntStats, constants } from 'fs';
import { lstat, open, readdir, readFile, realpath, statfs } from 'fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { FreshAdmissionObservation, FreshAdmissionReader } from './persistence';
import { NormalizedSource, ReconciliationPlan, SourceIdentity } from './types';

/** Values captured by trusted desktop lifecycle code. A request must never supply this object. */
export interface TrustedDesktopVaultContext {
  readonly vaultIdentity: object;
  readonly adapter: object;
  readonly physicalRoot: string;
  readonly configDirectory: string;
  readonly pluginDirectory: string;
  readonly literatureRoot: string;
  readonly assetRoot: string;
}
export interface PhysicalSourceReader {
  observe(identity: SourceIdentity, signal?: AbortSignal): Promise<NormalizedSource>;
}
export interface PhysicalFileInfo {
  isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean;
  nlink: number; dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number;
  mode: number; uid: number;
  nlinkToken: string; devToken: string; inoToken: string; sizeToken: string; mtimeToken: string; ctimeToken: string;
}
export interface PhysicalRead { bytes: Uint8Array; before: PhysicalFileInfo; after: PhysicalFileInfo; }
/** Injectable, read-only filesystem surface. Tests may supply synthetic observations. */
export interface PhysicalFilesystem {
  lstat(path: string): Promise<PhysicalFileInfo>;
  readdir(path: string): Promise<string[]>;
  readFile(path: string): Promise<PhysicalRead>;
  realpath(path: string): Promise<string>;
  statfsType(path: string): Promise<number>;
  mountIdentity(path: string): Promise<string>;
}
function physicalInfo(stats: BigIntStats): PhysicalFileInfo {
  return {
    isFile: () => stats.isFile(), isDirectory: () => stats.isDirectory(), isSymbolicLink: () => stats.isSymbolicLink(),
    nlink: Number(stats.nlink), dev: Number(stats.dev), ino: Number(stats.ino), size: Number(stats.size), mtimeMs: Number(stats.mtimeMs), ctimeMs: Number(stats.ctimeMs),
    mode: Number(stats.mode), uid: Number(stats.uid),
    nlinkToken: stats.nlink.toString(), devToken: stats.dev.toString(), inoToken: stats.ino.toString(), sizeToken: stats.size.toString(), mtimeToken: stats.mtimeNs.toString(), ctimeToken: stats.ctimeNs.toString(),
  };
}
export const nativeLinuxPhysicalFilesystem: PhysicalFilesystem = {
  lstat: async (path) => physicalInfo(await lstat(path, { bigint: true })),
  readdir: async (path) => readdir(path),
  readFile: async (path) => {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = physicalInfo(await handle.stat({ bigint: true }));
      if (!before.isFile() || before.nlink !== 1) throw new Error('Opened object is not an exclusively linked regular file');
      const bytes = new Uint8Array(await handle.readFile());
      const after = physicalInfo(await handle.stat({ bigint: true }));
      if (!after.isFile() || after.nlink !== 1) throw new Error('Opened object changed type or link count during read');
      return { bytes, before, after };
    } finally { await handle.close(); }
  },
  realpath,
  statfsType: async (path) => Number((await statfs(path)).type),
  mountIdentity: async (path) => selectMountIdentity(path, await readFile('/proc/self/mountinfo', 'utf8')),
};
const LOCAL_LINUX_FILESYSTEMS = new Set([0xef53, 0x58465342, 0x9123683e, 0xf2f52010]); // ext, xfs, btrfs, f2fs
export function selectMountIdentity(path: string, mountInfo: string): string {
  const target = resolve(path);
  let selected: { id: string; mount: string; identity: string } | null = null;
  for (const line of mountInfo.split('\n')) {
    if (!line) continue;
    const fields = line.split(' ');
    if (fields.length < 10 || !/^\d+$/.test(fields[0]) || !/^\d+:\d+$/.test(fields[2])) throw new Error('Malformed or ambiguous Linux mount table');
    const mount = fields[4].replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\012/g, '\n').replace(/\\134/g, '\\');
    if (!isAbsolute(mount)) throw new Error('Mount table contains a nonabsolute mount point');
    const contains = mount === '/' ? target.startsWith('/') : target === mount || target.startsWith(`${mount}${sep}`);
    if (!contains) continue;
    const identity = `${fields[0]}:${fields[2]}:${fields[3]}:${mount}`;
    if (!selected || mount.length > selected.mount.length || (mount === selected.mount && Number(fields[0]) > Number(selected.id))) selected = { id: fields[0], mount, identity };
    else if (mount.length === selected.mount.length && mount === selected.mount && identity === selected.identity) continue;
    else if (mount.length === selected.mount.length && mount === selected.mount && Number(fields[0]) === Number(selected.id)) throw new Error('Ambiguous Linux mount identity');
  }
  if (!selected) throw new Error(`Mount identity could not be established for ${path}`);
  return selected.identity;
}
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const collisionKey = (part: string) => part.normalize('NFC').toLowerCase();
const abortCheck = (signal?: AbortSignal) => { if (signal?.aborted) throw new Error('Physical observation cancelled'); };
function sameObject(a: PhysicalFileInfo, b: PhysicalFileInfo): boolean {
  return a.devToken === b.devToken && a.inoToken === b.inoToken && a.nlinkToken === b.nlinkToken && a.sizeToken === b.sizeToken && a.mtimeToken === b.mtimeToken && a.ctimeToken === b.ctimeToken && a.isFile() === b.isFile() && a.isDirectory() === b.isDirectory() && a.isSymbolicLink() === b.isSymbolicLink();
}
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function safeRelative(path: string): string[] {
  if (!path || path.includes('\\') || isAbsolute(path) || /^[A-Za-z]:/.test(path)) throw new Error(`Ambiguous vault-relative path: ${path}`);
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.normalize('NFC') !== part)) throw new Error(`Unsafe or noncanonical path: ${path}`);
  return parts;
}
function adapterBasePath(adapter: object): string {
  const getName = Reflect.get(adapter, 'getName');
  const getBasePath = Reflect.get(adapter, 'getBasePath');
  if (typeof getName !== 'function' || typeof getBasePath !== 'function') throw new Error('Unsupported Obsidian adapter capability');
  if (Reflect.apply(getName, adapter, []) !== 'FileSystemAdapter') throw new Error('Only the desktop FileSystemAdapter is supported');
  const base = Reflect.apply(getBasePath, adapter, []);
  if (typeof base !== 'string' || !isAbsolute(base)) throw new Error('Adapter did not provide an absolute desktop root');
  return base;
}

export class LinuxPhysicalAdmissionReader implements FreshAdmissionReader {
  private readonly root: string;
  private readonly rootPhysical: string;
  private readonly rootInfo: PhysicalFileInfo;
  private readonly rootFsType: number;
  private readonly rootMount: string;
  readonly vaultIdentity: object;
  private scopeIdentities: Map<string, string | null> | null = null;
  private constructor(private readonly context: TrustedDesktopVaultContext, private readonly sourceReader: PhysicalSourceReader, private readonly fs: PhysicalFilesystem, root: string, physical: string, info: PhysicalFileInfo, fsType: number, mount: string) {
    this.root = root; this.rootPhysical = physical; this.rootInfo = info; this.rootFsType = fsType; this.rootMount = mount; this.vaultIdentity = context.vaultIdentity;
  }
  static async create(context: TrustedDesktopVaultContext, sourceReader: PhysicalSourceReader, fs: PhysicalFilesystem = nativeLinuxPhysicalFilesystem): Promise<LinuxPhysicalAdmissionReader> {
    if (process.platform !== 'linux') throw new Error('Physical admission is qualified only on local Linux');
    const snapshot: TrustedDesktopVaultContext = Object.freeze({
      vaultIdentity: context.vaultIdentity,
      adapter: context.adapter,
      physicalRoot: context.physicalRoot,
      configDirectory: context.configDirectory,
      pluginDirectory: context.pluginDirectory,
      literatureRoot: context.literatureRoot,
      assetRoot: context.assetRoot,
    });
    const root = resolve(snapshot.physicalRoot);
    if (resolve(adapterBasePath(snapshot.adapter)) !== root) throw new Error('Trusted adapter root does not match the vault lifecycle root');
    const info = await fs.lstat(root);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Vault root must be a real directory, not a link');
    // Strict policy: every ancestor from filesystem root is a real directory and no link.
    let cursor = root;
    while (cursor !== dirname(cursor)) {
      const part = await fs.lstat(cursor);
      if (part.isSymbolicLink() || !part.isDirectory()) throw new Error(`Unsafe root ancestor: ${cursor}`);
      cursor = dirname(cursor);
    }
    const physical = await fs.realpath(root);
    if (physical !== root) throw new Error('Vault root has a noncanonical physical alias');
    const fsType = await fs.statfsType(root);
    if (!LOCAL_LINUX_FILESYSTEMS.has(fsType)) throw new Error(`Unsupported or nonlocal Linux filesystem type: 0x${fsType.toString(16)}`);
    const mount = await fs.mountIdentity(root);
    if (!mount) throw new Error('Vault mount identity is unavailable');
    const instance = new LinuxPhysicalAdmissionReader(snapshot, sourceReader, fs, root, physical, info, fsType, mount);
    await instance.validateConfiguredRoots(true);
    return instance;
  }
  private async validateRootIdentity(): Promise<void> {
    const current = await this.fs.lstat(this.root);
    if (current.isSymbolicLink() || !current.isDirectory() || current.devToken !== this.rootInfo.devToken || current.inoToken !== this.rootInfo.inoToken || await this.fs.realpath(this.root) !== this.rootPhysical || await this.fs.statfsType(this.root) !== this.rootFsType || await this.fs.mountIdentity(this.root) !== this.rootMount) throw new Error('Physical vault root changed since capability establishment');
  }
  private async validateConfiguredRoots(initial = false): Promise<void> {
    await this.validateRootIdentity();
    if (resolve(adapterBasePath(this.context.adapter)) !== this.root) throw new Error('Trusted adapter root changed');
    if (this.context.assetRoot !== '998-Media') throw new Error('Physical asset root must match the accepted 998-Media planner contract');
    const roots = [this.context.literatureRoot, this.context.assetRoot, this.context.configDirectory, this.context.pluginDirectory];
    const keys = roots.map((path) => safeRelative(path));
    const scopeKey = (path: string) => path.split('/').map(collisionKey).join('/');
    const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
    if (overlaps(scopeKey(keys[0].join('/')), scopeKey(keys[1].join('/'))) || overlaps(scopeKey(keys[0].join('/')), scopeKey(keys[2].join('/'))) || overlaps(scopeKey(keys[1].join('/')), scopeKey(keys[2].join('/')))) throw new Error('Private configuration storage overlaps literature or asset discovery');
    const configKey = keys[2].join('/'); const pluginKey = keys[3].join('/');
    if (!pluginKey.startsWith(`${configKey}/`)) throw new Error('Plugin-private storage must be beneath the Obsidian configuration directory');
    const staging = `${pluginKey}/staging`; const recovery = `${pluginKey}/recovery`;
    if (overlaps(scopeKey(staging), scopeKey(recovery)) || [keys[0].join('/'), keys[1].join('/')].some((scope) => overlaps(scopeKey(scope), scopeKey(staging)) || overlaps(scopeKey(scope), scopeKey(recovery)))) throw new Error('Private staging/recovery scopes overlap an authorized repository');
    const all = [...roots, staging, recovery]; const snapshots = new Map<string, string | null>();
    for (const path of all) {
      const result = await this.inspect(path, true);
      if (path === this.context.configDirectory && (!result.info || !result.info.isDirectory())) throw new Error('Obsidian configuration directory must be an existing directory');
      if ((path === this.context.pluginDirectory || path === staging || path === recovery) && result.info && !result.info.isDirectory()) throw new Error(`Private storage scope is not a directory: ${path}`);
      snapshots.set(path, result.info ? `${result.info.devToken}:${result.info.inoToken}:${await this.fs.mountIdentity(result.absolute)}` : null);
    }
    if (!initial && this.scopeIdentities) for (const [path, before] of this.scopeIdentities) if (snapshots.get(path) !== before) throw new Error(`Trusted storage scope changed since capability establishment: ${path}`);
    if (initial) this.scopeIdentities = snapshots;
  }
  getPrivateStoragePath(kind: 'staging' | 'recovery'): string {
    return join(this.root, this.context.pluginDirectory, kind);
  }
  async trustedScopeEvidence(): Promise<Record<string, unknown>> {
    await this.validateConfiguredRoots();
    return {
      root: this.root,
      rootDevice: this.rootInfo.devToken,
      rootInode: this.rootInfo.inoToken,
      filesystemType: this.rootFsType,
      mount: this.rootMount,
      scopes: Object.fromEntries(this.scopeIdentities ?? []),
    };
  }
  getPrivateStorageRelativePath(kind: 'staging' | 'recovery'): string {
    return `${this.context.pluginDirectory}/${kind}`;
  }
  getAuthorizedRepositoryRoots(): { literature: string; assets: string } {
    return { literature: this.context.literatureRoot, assets: this.context.assetRoot };
  }
  absoluteVaultPath(relativePath: string): string {
    return join(this.root, ...safeRelative(relativePath));
  }
  async inspectPath(relativePath: string, allowMissing = false, expectedLinks = 1): Promise<PhysicalFileInfo | null> {
    return (await this.inspect(relativePath, allowMissing, expectedLinks)).info;
  }
  async readVerifiedFile(relativePath: string): Promise<Uint8Array> {
    const initial = await this.inspect(relativePath, false);
    if (!initial.info?.isFile()) throw new Error(`Expected a regular file: ${relativePath}`);
    const read = await this.fs.readFile(initial.absolute);
    const final = await this.inspect(relativePath, false);
    if (!final.info || !sameObject(initial.info, read.before) || !sameObject(read.before, read.after) || !sameObject(read.after, final.info) || String(read.bytes.length) !== read.after.sizeToken) throw new Error(`File changed during verified read: ${relativePath}`);
    return read.bytes;
  }
  async authorizeCreatedPrivateDirectory(kind: 'staging' | 'recovery'): Promise<{ devToken: string; inoToken: string; path: string }> {
    if (!this.scopeIdentities) throw new Error('Private storage capability is not initialized');
    const relativePath = `${this.context.pluginDirectory}/${kind}`;
    if (this.scopeIdentities.get(relativePath) !== null) throw new Error(`Private ${kind} directory was not previously established absent`);
    await this.validateRootIdentity();
    const pluginKey = this.context.pluginDirectory;
    const pluginPath = join(this.root, pluginKey);
    const expectedPlugin = this.scopeIdentities.get(pluginKey);
    const pluginInfo = await this.fs.lstat(pluginPath);
    const currentPlugin = `${pluginInfo.devToken}:${pluginInfo.inoToken}:${await this.fs.mountIdentity(pluginPath)}`;
    if (!pluginInfo.isDirectory() || expectedPlugin !== currentPlugin) throw new Error('Private plugin directory changed during private storage setup');
    const result = await this.inspect(relativePath, false);
    if (!result.info?.isDirectory() || result.info.devToken !== this.rootInfo.devToken || await this.fs.statfsType(result.absolute) !== this.rootFsType || await this.fs.mountIdentity(result.absolute) !== this.rootMount) throw new Error(`Created private ${kind} directory is unsafe`);
    const identity = `${result.info.devToken}:${result.info.inoToken}:${await this.fs.mountIdentity(result.absolute)}`;
    this.scopeIdentities.set(relativePath, identity);
    return { devToken: result.info.devToken, inoToken: result.info.inoToken, path: result.absolute };
  }
  async authorizeCreatedRepositoryRoot(relativePath: string): Promise<{ devToken: string; inoToken: string }> {
    if (!this.scopeIdentities || ![this.context.literatureRoot, this.context.assetRoot].includes(relativePath)) throw new Error('Only a configured repository root can advance from observed absence');
    if (this.scopeIdentities.get(relativePath) !== null) throw new Error('Repository root was not pinned absent before operation creation');
    await this.validateRootIdentity();
    const result = await this.inspect(relativePath, false);
    if (!result.info?.isDirectory() || await this.fs.statfsType(result.absolute) !== this.rootFsType || await this.fs.mountIdentity(result.absolute) !== this.rootMount) throw new Error('Created repository root is outside its verified physical scope');
    this.scopeIdentities.set(relativePath, `${result.info.devToken}:${result.info.inoToken}:${await this.fs.mountIdentity(result.absolute)}`);
    return { devToken: result.info.devToken, inoToken: result.info.inoToken };
  }
  private async inspect(relativePath: string, allowMissing: boolean, expectedLinks = 1): Promise<{ absolute: string; info: PhysicalFileInfo | null }> {
    const parts = safeRelative(relativePath);
    await this.validateRootIdentity();
    let current = this.root;
    const parentParts = parts.slice(0, -1);
    for (const part of parentParts) {
      const siblingExisted = await this.checkSibling(current, part);
      current = join(current, part);
      let info: PhysicalFileInfo;
      try {
        info = await this.fs.lstat(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !allowMissing) throw error;
        if (siblingExisted) throw new Error(`Previously observed path component disappeared during inspection: ${current}`);
        const parent = dirname(current);
        if (await this.checkSibling(parent, part)) throw new Error(`Path component disappeared during inspection: ${current}`);
        return { absolute: join(current, ...parts.slice(parts.indexOf(part) + 1)), info: null };
      }
      if (info.isSymbolicLink() || !info.isDirectory() || info.devToken !== this.rootInfo.devToken || await this.fs.statfsType(current) !== this.rootFsType || await this.fs.mountIdentity(current) !== this.rootMount) throw new Error(`Unsafe ancestor or filesystem boundary: ${current}`);
    }
    const leaf = parts[parts.length - 1];
    const siblingExisted = await this.checkSibling(current, leaf, expectedLinks);
    const absolute = join(current, leaf);
    let info: PhysicalFileInfo;
    try {
      info = await this.fs.lstat(absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !allowMissing) throw error;
      if (siblingExisted) throw new Error(`Previously observed target disappeared during inspection: ${absolute}`);
      if (await this.checkSibling(current, leaf, expectedLinks)) throw new Error(`Path component disappeared during inspection: ${absolute}`);
      return { absolute, info: null };
    }
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()) || (info.isFile() && info.nlink !== expectedLinks) || info.devToken !== this.rootInfo.devToken || await this.fs.statfsType(absolute) !== this.rootFsType || await this.fs.mountIdentity(absolute) !== this.rootMount || await this.fs.realpath(absolute) !== absolute) throw new Error(`Unsafe physical object: ${relativePath}`);
    return { absolute, info };
  }
  private async checkSibling(parent: string, requested: string, expectedLinks = 1): Promise<boolean> {
    const entries = await this.fs.readdir(parent);
    const key = collisionKey(requested);
    const matches = entries.filter((entry) => collisionKey(entry) === key);
    if (matches.some((entry) => entry !== requested) || matches.length > 1) throw new Error(`Case or Unicode sibling collision for ${requested}`);
    for (const name of matches) {
      const item = await this.fs.lstat(join(parent, name));
      if (item.isSymbolicLink() || (!item.isFile() && !item.isDirectory()) || (item.isFile() && item.nlink !== expectedLinks)) throw new Error(`Unsafe sibling object: ${name}`);
    }
    return matches.length > 0;
  }
  private async inventory(rootRelative: string, markdown: boolean, signal?: AbortSignal): Promise<{ entries: Array<{ path: string; kind: 'file' | 'directory'; content?: string }>; bytes: Record<string, Uint8Array>; complete: boolean; errors: string[]; unavailable: string[] }> {
    const rootCheck = await this.inspect(rootRelative, true);
    const entries: Array<{ path: string; kind: 'file' | 'directory'; content?: string }> = [];
    const bytes: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
    const errors: string[] = []; const unavailable: string[] = [];
    if (!rootCheck.info) return { entries, bytes, complete: true, errors, unavailable };
    if (!rootCheck.info.isDirectory()) throw new Error(`Configured discovery root is not a directory: ${rootRelative}`);
    entries.push({ path: rootRelative, kind: 'directory' });
    const visit = async (dirRel: string, dirAbs: string): Promise<void> => {
      abortCheck(signal);
      const before = await this.fs.lstat(dirAbs);
      if (before.isSymbolicLink() || !before.isDirectory() || before.devToken !== this.rootInfo.devToken || await this.fs.statfsType(dirAbs) !== this.rootFsType || await this.fs.mountIdentity(dirAbs) !== this.rootMount) throw new Error(`Unsafe inventory directory: ${dirRel}`);
      const names = (await this.fs.readdir(dirAbs)).sort(lexical);
      const siblingKeys = new Set<string>();
      for (const name of names) {
        if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..' || name.normalize('NFC') !== name) throw new Error(`Malformed physical directory entry under ${dirRel}`);
        const key = collisionKey(name); if (siblingKeys.has(key)) throw new Error(`Case or Unicode collision under ${dirRel}: ${name}`); siblingKeys.add(key);
        const rel = `${dirRel}/${name}`; const abs = join(dirAbs, name); const item = await this.fs.lstat(abs);
        if (item.isSymbolicLink() || (!item.isFile() && !item.isDirectory()) || (item.isFile() && item.nlink !== 1) || item.devToken !== this.rootInfo.devToken || await this.fs.statfsType(abs) !== this.rootFsType || await this.fs.mountIdentity(abs) !== this.rootMount || await this.fs.realpath(abs) !== abs) throw new Error(`Unsafe physical inventory object: ${rel}`);
        if (item.isDirectory()) { entries.push({ path: rel, kind: 'directory' }); await visit(rel, abs); }
        else {
          let content: string | undefined;
          if (!markdown || name.toLowerCase().endsWith('.md')) {
            const readBefore = await this.fs.lstat(abs); const read = await this.fs.readFile(abs); const readAfter = await this.fs.lstat(abs);
            if (!sameObject(item, readBefore) || !sameObject(readBefore, read.before) || !sameObject(read.before, read.after) || !sameObject(read.before, readAfter) || String(read.bytes.length) !== read.after.sizeToken) throw new Error(`File changed during read: ${rel}`);
            if (markdown && name.toLowerCase().endsWith('.md')) {
              try {
                content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read.bytes);
                if (!sameBytes(new TextEncoder().encode(content), read.bytes)) throw new Error('UTF-8 byte round-trip differs');
              } catch { throw new Error(`Invalid or non-round-tripping UTF-8 Markdown: ${rel}`); }
            }
            if (!markdown) bytes[rel] = read.bytes;
          }
          entries.push({ path: rel, kind: 'file', ...(content !== undefined ? { content } : {}) });
        }
      }
      const after = await this.fs.lstat(dirAbs);
      if (!sameObject(before, after)) throw new Error(`Directory changed during enumeration: ${dirRel}`);
      const afterNames = (await this.fs.readdir(dirAbs)).sort(lexical);
      if (JSON.stringify(names) !== JSON.stringify(afterNames)) throw new Error(`Directory entries changed during enumeration: ${dirRel}`);
    };
    try { await visit(rootRelative, rootCheck.absolute); entries.sort((a, b) => lexical(a.path, b.path)); }
    catch (error) { errors.push(String(error)); }
    return { entries, bytes, complete: errors.length === 0 && unavailable.length === 0, errors, unavailable };
  }
  async observe(identity: SourceIdentity, signal?: AbortSignal): Promise<FreshAdmissionObservation> {
    abortCheck(signal);
    await this.validateConfiguredRoots();
    const source = await this.sourceReader.observe(identity, signal);
    const repository = await this.inventory(this.context.literatureRoot, true, signal);
    const assets = await this.inventory(this.context.assetRoot, false, signal);
    const repositoryRoot = this.context.literatureRoot;
    await this.validateConfiguredRoots();
    return {
      source,
      repository: { root: repositoryRoot, entries: repository.entries, observation: { complete: repository.complete, errors: repository.errors, unavailable: repository.unavailable }, symlinkSafety: 'verified' },
      assets: { complete: assets.complete, errors: assets.errors, unavailable: assets.unavailable, entries: assets.entries, bytes: assets.bytes },
    };
  }

  async validatePlans(plans: ReconciliationPlan[], signal?: AbortSignal): Promise<void> {
    abortCheck(signal);
    await this.validateConfiguredRoots();
    const litRoot = this.context.literatureRoot;
    const assetRoot = this.context.assetRoot;
    const targetKinds = new Map<string, 'file' | 'directory'>();
    const spellings = new Map<string, string>();
    const targets: Array<{ path: string; kind: 'file' | 'directory'; state: 'absent' | 'present'; label: string }> = [];
    const add = (path: string, kind: 'file' | 'directory', state: 'absent' | 'present', label: string) => {
      const parts = safeRelative(path);
      const isAsset = path === assetRoot || path.startsWith(`${assetRoot}/`);
      const isLiterature = path === litRoot || path.startsWith(`${litRoot}/`);
      if (!isAsset && !isLiterature) throw new Error(`Planner target is outside configured storage scopes: ${path}`);
      for (let i = 0; i < parts.length; i++) {
        const exact = parts.slice(0, i + 1).join('/');
        const key = parts.slice(0, i + 1).map(collisionKey).join('/');
        const previous = spellings.get(key);
        if (previous && previous !== exact) throw new Error(`Conflicting prospective directory spelling: ${previous} versus ${exact}`);
        spellings.set(key, exact);
        if (i < parts.length - 1 || kind === 'directory') {
          const previousKind = targetKinds.get(key);
          if (previousKind && previousKind !== 'directory') throw new Error(`Prospective file/directory collision: ${exact}`);
          targetKinds.set(key, 'directory');
        } else {
          const previousKind = targetKinds.get(key);
          if (previousKind && previousKind !== 'file') throw new Error(`Prospective file/directory collision: ${exact}`);
          targetKinds.set(key, 'file');
        }
      }
      targets.push({ path, kind, state, label });
    };
    for (const plan of plans) {
      if (plan.action === 'refuse' || plan.action === 'noop') continue;
      add(plan.destination, 'file', plan.action === 'create' ? 'absent' : 'present', 'note destination');
      for (const asset of plan.operations.assets) add(asset.path, 'file', asset.operation === 'create' ? 'absent' : 'present', 'asset destination');
      for (const directory of plan.requiredDirectories) {
        const condition = plan.preconditions.find((item): item is Extract<import('./types').ExecutionPrecondition, { kind: 'directory-state' }> => item.kind === 'directory-state' && item.path === directory);
        if (!condition) throw new Error(`Required directory lacks a physical state precondition: ${directory}`);
        add(directory, 'directory', condition.state === 'absent' ? 'absent' : 'present', 'required directory');
      }
    }
    for (const target of targets) {
      abortCheck(signal);
      const result = await this.inspect(target.path, target.state === 'absent');
      if (target.state === 'absent' && result.info) throw new Error(`${target.label} is no longer absent: ${target.path}`);
      if (target.state === 'present' && (!result.info || (target.kind === 'directory' ? !result.info.isDirectory() : !result.info.isFile()))) throw new Error(`${target.label} has an unexpected physical type or is absent: ${target.path}`);
    }
    await this.validateConfiguredRoots();
  }
}

export function withinPhysicalRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
