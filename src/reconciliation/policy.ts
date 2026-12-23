import { createHash, randomUUID } from 'crypto';
import { ExportFormat, ZoteroConnectorSettings } from '../types';

export type ProfileLifecycle = 'enabled' | 'disabled' | 'deleted';
export type AssociationLifecycle = 'enabled' | 'disabled' | 'deleted' | 'reconfigured' | 'retired';
export type RootLifecycle = 'active' | 'retained-former' | 'retired';
export type RootRole = 'destination' | 'discovery';

export interface DiscoveryBudget {
  entries: number;
  depth: number;
  noteBytes: number;
  aggregateReadBytes: number;
  stateBytes: number;
  deadlineMs: number;
}

export const DEFAULT_DISCOVERY_BUDGET: DiscoveryBudget = {
  entries: 5000, depth: 48, noteBytes: 262144, aggregateReadBytes: 33554432,
  stateBytes: 1048576, deadlineMs: 5000,
};

const budgetRanges: Record<keyof DiscoveryBudget, [number, number]> = {
  entries: [1, 100000], depth: [1, 256], noteBytes: [1, 4194304],
  aggregateReadBytes: [1, 1073741824], stateBytes: [1024, 67108864], deadlineMs: [100, 60000],
};

export interface ImportProfile {
  id: string;
  name: string;
  revision: number;
  lifecycle: ProfileLifecycle;
  destinationRootId: string;
  destinationPath: string;
  importPolicy: { organization: 'flat' | 'subfolder' | 'author' | 'year' | 'author-year' | 'collection-membership' | 'custom'; expression: string };
  diagnostics: string[];
}

export interface DiscoveryAssociation {
  id: string;
  profileId: string;
  role: RootRole;
  lifecycle: AssociationLifecycle;
  profileRevision: number;
  former: boolean;
}

export interface DiscoveryRoot {
  id: string;
  path: string;
  lifecycle: RootLifecycle;
  responsibility: 'required' | 'withdrawn';
  associations: DiscoveryAssociation[];
  /** Physical identity is deliberately supplied only by a qualified runtime provider. */
  physical: null | PhysicalIdentityEvidence;
}

export interface PhysicalIdentityEvidence {
  provider: string;
  providerVersion: string;
  volumeId: string;
  components: Array<{ logicalPrefix: string; objectType: 'directory' | 'file'; deviceId: string; objectId: string }>;
  terminal: { deviceId: string; objectId: string; objectType: 'directory' | 'file' };
  observedNoFollow: true;
}

export interface VersionedConfiguration {
  schema: 'zdc.configuration';
  schemaVersion: 1;
  logicalVaultId: string;
  revision: number;
  policyRevision: number;
  discoveryRevision: number;
  defaultProfileId: string;
  assetRoot: { id: string; path: string };
  profiles: ImportProfile[];
  discoveryRoots: DiscoveryRoot[];
  discoveryBudget: DiscoveryBudget;
  unknownLegacy: Record<string, unknown>;
  migrationDiagnostics: string[];
}

export interface PolicySnapshot {
  configuration: VersionedConfiguration | null;
  policyDigest: string;
  discoveryDigest: string;
  budgetDigest: string;
  ready: boolean;
  blockers: string[];
  overlappingDestinationPairs: Array<[string, string]>;
  protectedStorage: null | { configPath: string; pluginPath: string; recoveryPath: string; stagingPath: string; physical: PhysicalIdentityEvidence[] };
}

export type ValidationResult<T> = { status: 'valid'; value: T; diagnostics: string[] } | { status: 'invalid'; value: null; diagnostics: string[] };

const safeId = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9][a-z0-9._:-]{7,127}$/i.test(s);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).sort().join('\0') === [...keys].sort().join('\0');
export const validatePhysicalIdentity = (value: unknown): value is PhysicalIdentityEvidence => {
  if (!record(value) || typeof value.provider !== 'string' || !value.provider || typeof value.providerVersion !== 'string' || !value.providerVersion || typeof value.volumeId !== 'string' || !value.volumeId || value.observedNoFollow !== true || !Array.isArray(value.components) || !value.components.length || !record(value.terminal)) return false;
  const components = value.components;
  const decimal = (id: unknown) => typeof id === 'string' && /^(0|[1-9][0-9]*)$/.test(id);
  if (!components.every((component) => record(component) && typeof component.logicalPrefix === 'string' && canonicalVaultPath(component.logicalPrefix) && ['directory', 'file'].includes(String(component.objectType)) && decimal(component.deviceId) && decimal(component.objectId))) return false;
  const terminal = components[components.length - 1] as Record<string, unknown>;
  const ordered = components[0] && (components[0] as Record<string, unknown>).logicalPrefix === '' && (components[0] as Record<string, unknown>).objectType === 'directory' && components.every((component, index) => {
    if (index === 0) return true;
    const priorPath = String((components[index - 1] as Record<string, unknown>).logicalPrefix);
    const componentPath = String((component as Record<string, unknown>).logicalPrefix);
    const part = priorPath ? componentPath.slice(priorPath.length + 1) : componentPath;
    return (index === components.length - 1 || (component as Record<string, unknown>).objectType === 'directory') && !!part && !part.includes('/') && componentPath === (priorPath ? `${priorPath}/${part}` : part);
  });
  return ordered && value.terminal.deviceId === terminal.deviceId && value.terminal.objectId === terminal.objectId && value.terminal.objectType === terminal.objectType;
};
export const validateProtectedStorageEvidence = (storage: NonNullable<PolicySnapshot['protectedStorage']>) => {
  const paths = [storage.configPath, storage.pluginPath, storage.recoveryPath, storage.stagingPath];
  if (storage.physical.length !== 4 || !storage.physical.every(validatePhysicalIdentity)) return false;
  const matches = storage.physical.every((identity, index) => {
    const terminal = identity.components[identity.components.length - 1];
    return !!terminal && terminal.logicalPrefix === paths[index] && terminal.objectType === 'directory';
  });
  const terminalIds = storage.physical.map((identity) => `${identity.provider}\n${identity.providerVersion}\n${identity.volumeId}\n${identity.terminal.deviceId}\n${identity.terminal.objectId}`);
  const prefix = (ancestor: PhysicalIdentityEvidence, descendant: PhysicalIdentityEvidence) => ancestor.provider === descendant.provider && ancestor.providerVersion === descendant.providerVersion && ancestor.volumeId === descendant.volumeId && ancestor.components.length < descendant.components.length && ancestor.components.every((part, index) => {
    const other = descendant.components[index];
    return !!other && part.logicalPrefix === other.logicalPrefix && part.objectType === other.objectType && part.deviceId === other.deviceId && part.objectId === other.objectId;
  });
  return matches && new Set(terminalIds).size === terminalIds.length && prefix(storage.physical[0], storage.physical[1]) && prefix(storage.physical[1], storage.physical[2]) && prefix(storage.physical[1], storage.physical[3]);
};
const digest = (domain: string, value: unknown) => createHash('sha256').update(domain, 'utf8').update(canonicalJson(value), 'utf8').digest('hex');

/** Accepted I00 canonical JSON: UTF-16 code-unit key order, without Unicode rewriting. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(index + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('Canonical policy JSON rejects unpaired surrogates');
        index += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) throw new Error('Canonical policy JSON rejects unpaired surrogates');
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) throw new Error('Canonical policy JSON accepts safe integers only');
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!record(value)) throw new Error('Unsupported canonical policy value');
  // ECMAScript's default string sort is lexicographic over UTF-16 code units.
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${canonicalJson(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export function validateDiscoveryBudget(value: unknown): ValidationResult<DiscoveryBudget> {
  const diagnostics: string[] = [];
  if (!record(value) || Object.keys(value).sort().join(',') !== Object.keys(DEFAULT_DISCOVERY_BUDGET).sort().join(',')) return { status: 'invalid', value: null, diagnostics: ['Discovery budget must have the exact versioned field set'] };
  const budget = value as unknown as DiscoveryBudget;
  for (const key of Object.keys(budgetRanges) as Array<keyof DiscoveryBudget>) {
    const [min, max] = budgetRanges[key];
    if (!Number.isSafeInteger(budget[key]) || budget[key] < min || budget[key] > max) diagnostics.push(`${key} must be a safe integer from ${min} through ${max}`);
  }
  return diagnostics.length ? { status: 'invalid', value: null, diagnostics } : { status: 'valid', value: { ...budget }, diagnostics };
}

export function validateConfiguration(value: unknown): ValidationResult<VersionedConfiguration> {
  const diagnostics: string[] = [];
  if (!record(value)) return { status: 'invalid', value: null, diagnostics: ['Configuration must be an object'] };
  if (!exactKeys(value, ['schema', 'schemaVersion', 'logicalVaultId', 'revision', 'policyRevision', 'discoveryRevision', 'defaultProfileId', 'assetRoot', 'profiles', 'discoveryRoots', 'discoveryBudget', 'unknownLegacy', 'migrationDiagnostics'])) diagnostics.push('Configuration has missing or unknown schema fields');
  if (value.schemaVersion !== 1 || value.schema !== 'zdc.configuration') return { status: 'invalid', value: null, diagnostics: ['Unsupported configuration schema version'] };
  if (!safeId(value.logicalVaultId)) diagnostics.push('Logical vault identity is malformed');
  for (const key of ['revision', 'policyRevision', 'discoveryRevision']) if (!Number.isSafeInteger(value[key]) || Number(value[key]) < 0) diagnostics.push(`${key} must be a non-negative safe integer`);
  if (!Array.isArray(value.profiles) || !Array.isArray(value.discoveryRoots)) diagnostics.push('Profiles and discoveryRoots must be arrays');
  const profiles = Array.isArray(value.profiles) ? value.profiles as unknown[] : [];
  const roots = Array.isArray(value.discoveryRoots) ? value.discoveryRoots as unknown[] : [];
  const profileIds = new Set<string>();
  for (const p of profiles) {
    if (!record(p) || !safeId(p.id)) { diagnostics.push('Profile has an invalid stable identity'); continue; }
    if (!exactKeys(p, ['id', 'name', 'revision', 'lifecycle', 'destinationRootId', 'destinationPath', 'importPolicy', 'diagnostics'])) diagnostics.push(`Profile ${p.id} has missing or unknown schema fields`);
    if (profileIds.has(p.id)) diagnostics.push(`Duplicate profile identity: ${p.id}`);
    profileIds.add(p.id);
    if (!safeId(p.destinationRootId) || !Number.isSafeInteger(p.revision) || Number(p.revision) < 1 || !Array.isArray(p.diagnostics)) diagnostics.push(`Profile ${p.id} has invalid revision, root identity, or diagnostics`);
    if (typeof p.name !== 'string' || !p.name.trim()) diagnostics.push(`Profile ${p.id} has an empty display name`);
    if (!['enabled', 'disabled', 'deleted'].includes(String(p.lifecycle))) diagnostics.push(`Profile ${p.id} has an invalid lifecycle`);
    if (typeof p.destinationPath !== 'string' || !canonicalVaultPath(p.destinationPath)) diagnostics.push(`Profile ${p.id} has a noncanonical destination path`);
    if (!record(p.importPolicy) || !exactKeys(p.importPolicy, ['organization', 'expression']) || typeof p.importPolicy.expression !== 'string' || !['flat', 'subfolder', 'author', 'year', 'author-year', 'collection-membership', 'custom'].includes(String(p.importPolicy.organization))) diagnostics.push(`Profile ${p.id} has invalid import policy`);
  }
  if (typeof value.defaultProfileId !== 'string' || !profiles.some((p) => record(p) && p.id === value.defaultProfileId && p.lifecycle === 'enabled')) diagnostics.push('Default profile must name an enabled profile');
  if (!record(value.assetRoot) || !safeId(value.assetRoot.id) || typeof value.assetRoot.path !== 'string' || !value.assetRoot.path || !canonicalVaultPath(value.assetRoot.path)) diagnostics.push('Global asset root is invalid');
  const rootIds = new Set<string>();
  const rootPaths = new Map<string, string>();
  const associationIds = new Set<string>();
  for (const root of roots) {
    if (!record(root) || !safeId(root.id) || typeof root.path !== 'string' || !root.path || !canonicalVaultPath(root.path) || !Array.isArray(root.associations)) { diagnostics.push('Discovery root is malformed'); continue; }
    if (!exactKeys(root, ['id', 'path', 'lifecycle', 'responsibility', 'associations', 'physical']) || !['active', 'retained-former', 'retired'].includes(String(root.lifecycle)) || !['required', 'withdrawn'].includes(String(root.responsibility))) diagnostics.push(`Discovery root ${root.id} has invalid lifecycle or schema fields`);
    if (rootIds.has(root.id)) diagnostics.push(`Duplicate discovery root id: ${root.id}`);
    rootIds.add(root.id);
    const pathKey = collisionPath(root.path);
    if (rootPaths.has(pathKey)) diagnostics.push(rootPaths.get(pathKey) === root.path ? `Canonical equal discovery roots must share one identity: ${root.path}` : `Discovery root case or Unicode collision: ${root.path}`);
    rootPaths.set(pathKey, root.path);
    for (const association of root.associations) {
      if (!record(association) || !exactKeys(association, ['id', 'profileId', 'role', 'lifecycle', 'profileRevision', 'former']) || !safeId(association.id) || !safeId(association.profileId) || !['destination', 'discovery'].includes(String(association.role)) || !['enabled', 'disabled', 'deleted', 'reconfigured', 'retired'].includes(String(association.lifecycle)) || !Number.isSafeInteger(association.profileRevision) || typeof association.former !== 'boolean') diagnostics.push(`Discovery root ${root.id} has a malformed association`);
      else {
        if (associationIds.has(association.id)) diagnostics.push(`Duplicate discovery association id: ${association.id}`);
        associationIds.add(association.id);
        if (!profiles.some((profile) => record(profile) && profile.id === association.profileId)) diagnostics.push(`Association ${association.id} references an unknown profile`);
      }
    }
    if (root.lifecycle === 'retired' && root.responsibility !== 'withdrawn') diagnostics.push(`Retired discovery root ${root.id} must retain a withdrawn tombstone`);
    if (root.associations.some((association) => record(association) && association.lifecycle === 'enabled') && root.lifecycle !== 'active') diagnostics.push(`Root ${root.id} has an enabled association but is not active`);
  }
  if (Array.isArray(roots)) for (const profile of profiles) {
    if (!record(profile) || profile.lifecycle !== 'enabled' || typeof profile.destinationPath !== 'string' || !profile.destinationPath) continue;
    const currentRoot = roots.find((root) => record(root) && root.path === profile.destinationPath);
    if (!record(currentRoot) || currentRoot.id !== profile.destinationRootId || !Array.isArray(currentRoot.associations) || !currentRoot.associations.some((association) => record(association) && association.profileId === profile.id && association.role === 'destination' && association.lifecycle === 'enabled') || !currentRoot.associations.some((association) => record(association) && association.profileId === profile.id && association.role === 'discovery' && association.lifecycle === 'enabled')) diagnostics.push(`Enabled profile ${String(profile.id)} lacks current destination and discovery associations`);
  }
  const budget = validateDiscoveryBudget(value.discoveryBudget);
  diagnostics.push(...budget.diagnostics);
  if (!record(value.unknownLegacy) || !Array.isArray(value.migrationDiagnostics)) diagnostics.push('Migration retention fields are malformed');
  return diagnostics.length ? { status: 'invalid', value: null, diagnostics } : { status: 'valid', value: value as unknown as VersionedConfiguration, diagnostics };
}

export function canonicalVaultPath(path: string): boolean {
  if (path === '') return true;
  return path.normalize('NFC') === path && !path.startsWith('/') && !path.includes('\\') && !/^[A-Za-z]:|^[a-z]+:\/\//i.test(path) && !Array.from(path).some((char) => { const code = char.codePointAt(0) ?? 0; return code <= 31 || code === 127; }) && path.split('/').every((part) => !!part && part !== '.' && part !== '..');
}

const collisionPath = (path: string) => path.normalize('NFC').toLowerCase();
const overlaps = (a: string, b: string) => { const x = collisionPath(a); const y = collisionPath(b); return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`); };

export function validateRoleScopes(config: VersionedConfiguration): string[] {
  const problems: string[] = [];
  for (const profile of config.profiles.filter((p) => p.lifecycle === 'enabled')) {
    if (profile.destinationPath && overlaps(config.assetRoot.path, profile.destinationPath)) problems.push(`Asset root overlaps destination for profile ${profile.id}`);
  }
  return problems;
}

export function overlappingDestinationPairs(config: VersionedConfiguration): Array<[string, string]> {
  const enabled = config.profiles.filter((profile) => profile.lifecycle === 'enabled' && profile.destinationPath);
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < enabled.length; i += 1) for (let j = i + 1; j < enabled.length; j += 1) {
    const left = enabled[i]; const right = enabled[j];
    if (left && right && overlaps(left.destinationPath, right.destinationPath)) pairs.push([left.id, right.id]);
  }
  return pairs;
}

export type ProfileChange =
  | { kind: 'rename'; profileId: string; name: string }
  | { kind: 'lifecycle'; profileId: string; lifecycle: ProfileLifecycle }
  | { kind: 'destination'; profileId: string; path: string }
  | { kind: 'import-policy'; profileId: string; policy: ImportProfile['importPolicy'] };

/** Applies semantic policy changes while retaining old discovery responsibility as former associations. */
export function updateProfile(config: VersionedConfiguration, change: ProfileChange): ValidationResult<VersionedConfiguration> {
  const next = structuredClone(config);
  const profile = next.profiles.find((item) => item.id === change.profileId);
  let changed = false;
  let policyChanged = false;
  if (!profile) return { status: 'invalid', value: null, diagnostics: ['Profile identity was not found'] };
  if (change.kind === 'rename') {
    if (!change.name.trim()) return { status: 'invalid', value: null, diagnostics: ['Profile display name cannot be empty'] };
    if (profile.name !== change.name) { profile.name = change.name; changed = true; }
  } else if (change.kind === 'lifecycle') {
    if (profile.lifecycle !== change.lifecycle) {
      changed = true; policyChanged = true;
      profile.lifecycle = change.lifecycle; profile.revision += 1;
      for (const root of next.discoveryRoots) for (const association of root.associations) if (association.profileId === profile.id && association.lifecycle !== 'retired') {
        association.lifecycle = change.lifecycle === 'enabled' ? 'enabled' : change.lifecycle;
        association.former = change.lifecycle !== 'enabled'; association.profileRevision = profile.revision;
      }
      for (const root of next.discoveryRoots) if (root.associations.some((association) => association.profileId === profile.id)) root.lifecycle = root.associations.some((association) => association.lifecycle === 'enabled') ? 'active' : 'retained-former';
      if (change.lifecycle === 'deleted' && next.defaultProfileId === profile.id) {
        const replacement = next.profiles.find((item) => item.id !== profile.id && item.lifecycle === 'enabled');
        if (!replacement) return { status: 'invalid', value: null, diagnostics: ['Cannot delete the default profile without an enabled replacement'] };
        next.defaultProfileId = replacement.id;
      }
      next.discoveryRevision += 1;
    }
  } else if (change.kind === 'destination') {
    if (!canonicalVaultPath(change.path)) return { status: 'invalid', value: null, diagnostics: ['Replacement destination must be a canonical vault-relative path'] };
    if (profile.destinationPath !== change.path) {
      changed = true; policyChanged = true;
      profile.revision += 1;
      // The old root remains required and receives a former association until evidence-bound retirement.
      const previousRoot = next.discoveryRoots.find((root) => root.path === profile.destinationPath);
      if (previousRoot) {
        for (const prior of previousRoot.associations.filter((association) => association.profileId === profile.id && association.lifecycle === 'enabled')) { prior.lifecycle = 'reconfigured'; prior.former = true; prior.profileRevision = profile.revision; }
        previousRoot.lifecycle = previousRoot.associations.some((association) => association.lifecycle === 'enabled') ? 'active' : 'retained-former';
      }
      profile.destinationPath = change.path;
      const rootId = `root.${createHash('sha256').update(`${profile.id}\n${change.path}`).digest('hex').slice(0, 24)}`;
      let root = next.discoveryRoots.find((item) => item.path === change.path);
      if (!root) { root = { id: rootId, path: change.path, lifecycle: 'active', responsibility: 'required', associations: [], physical: null }; next.discoveryRoots.push(root); }
      profile.destinationRootId = root.id;
      for (const role of ['destination', 'discovery'] as const) {
        const existing = root.associations.find((association) => association.profileId === profile.id && association.role === role && association.lifecycle === 'enabled');
        if (!existing) root.associations.push({ id: `${root.id}.${profile.id}.${role}`, profileId: profile.id, role, lifecycle: 'enabled', profileRevision: profile.revision, former: false });
      }
      next.discoveryRevision += 1;
    }
  } else {
    if (!change.policy || !['flat', 'subfolder', 'author', 'year', 'author-year', 'collection-membership', 'custom'].includes(change.policy.organization) || typeof change.policy.expression !== 'string') return { status: 'invalid', value: null, diagnostics: ['Replacement import policy is invalid'] };
    if (canonicalJson(profile.importPolicy) !== canonicalJson(change.policy)) { profile.importPolicy = { ...change.policy }; profile.revision += 1; changed = true; policyChanged = true; }
  }
  if (changed) next.revision += 1;
  if (policyChanged) next.policyRevision += 1;
  const validated = validateConfiguration(next);
  return validated.status === 'valid' ? { status: 'valid', value: next, diagnostics: [] } : validated;
}

export function makeDefaultConfiguration(noteRoot = '', legacyFormats: ExportFormat[] = []): VersionedConfiguration {
  const defaultId = 'profile.default.v1';
  const profiles: ImportProfile[] = [{ id: defaultId, name: 'Default', revision: 1, lifecycle: 'enabled', destinationRootId: 'root.default.v1', destinationPath: noteRoot, importPolicy: { organization: 'flat', expression: '{{citekey}}.md' }, diagnostics: [] }];
  for (let i = 0; i < legacyFormats.length; i += 1) {
    const format = legacyFormats[i];
    const id = `legacy.${createHash('sha256').update(`${i}\n${canonicalJson(format)}`).digest('hex').slice(0, 24)}`;
    profiles.push({ id, name: typeof format.name === 'string' ? format.name : `Legacy profile ${i + 1}`, revision: 1, lifecycle: 'disabled', destinationRootId: `root.${id}`, destinationPath: noteRoot, importPolicy: { organization: 'custom', expression: typeof format.outputPathTemplate === 'string' ? format.outputPathTemplate : '' }, diagnostics: ['Legacy execution mapping is preserved for explicit review; current writer remains unchanged.'] });
  }
  return { schema: 'zdc.configuration', schemaVersion: 1, logicalVaultId: randomUUID().toLowerCase(), revision: 1, policyRevision: 1, discoveryRevision: 1, defaultProfileId: defaultId, assetRoot: { id: 'asset-root.default.v1', path: '998-Media' }, profiles, discoveryRoots: noteRoot ? [{ id: 'root.default.v1', path: noteRoot, lifecycle: 'active', responsibility: 'required', associations: [{ id: 'association.default.v1', profileId: defaultId, role: 'destination', lifecycle: 'enabled', profileRevision: 1, former: false }, { id: 'association.default.discovery.v1', profileId: defaultId, role: 'discovery', lifecycle: 'enabled', profileRevision: 1, former: false }], physical: null }] : [], discoveryBudget: { ...DEFAULT_DISCOVERY_BUDGET }, unknownLegacy: {}, migrationDiagnostics: [] };
}

export function migrateSettings(raw: unknown): { settings: ZoteroConnectorSettings & { configuration: VersionedConfiguration }; diagnostics: string[]; migrated: boolean } {
  const source = record(raw) ? raw : {};
  const diagnostics: string[] = [];
  const known = new Set(['citeFormats', 'citeSuggestTemplate', 'database', 'port', 'exeVersion', '_exeInternalVersion', 'exeOverridePath', 'exportFormats', 'noteImportFolder', 'openNoteAfterImport', 'pdfExportImageDPI', 'pdfExportImageFormat', 'pdfExportImageOCR', 'pdfExportImageOCRLang', 'pdfExportImageQuality', 'pdfExportImageTessDataDir', 'pdfExportImageTesseractPath', 'settingsVersion', 'shouldConcat', 'whichNotesToOpenAfterImport', 'configuration']);
  const unknownLegacy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) if (!known.has(key)) unknownLegacy[key] = value;
  let configuration: VersionedConfiguration;
  if (source.configuration !== undefined) {
    const validated = validateConfiguration(source.configuration);
    if (validated.status === 'valid') configuration = validated.value;
    else {
      diagnostics.push(...validated.diagnostics);
      // Preserve an unsupported stored schema exactly. Snapshot creation will return an explicit refusal.
      return { settings: source as unknown as ZoteroConnectorSettings & { configuration: VersionedConfiguration }, diagnostics, migrated: false };
    }
  } else {
    const formats = Array.isArray(source.exportFormats) ? source.exportFormats.filter(record) as unknown as ExportFormat[] : [];
    if (source.exportFormats !== undefined && !Array.isArray(source.exportFormats)) { diagnostics.push('Legacy exportFormats is not an array and was retained unchanged'); unknownLegacy.exportFormats = source.exportFormats; }
    const root = typeof source.noteImportFolder === 'string' ? source.noteImportFolder : '';
    configuration = makeDefaultConfiguration('', formats);
    if (root) diagnostics.push('Legacy noteImportFolder is retained for the active legacy child-note path; it was not inferred as a reference-note destination');
    if (formats.length !== (Array.isArray(source.exportFormats) ? source.exportFormats.length : 0)) diagnostics.push('One or more malformed legacy export formats were retained and not mapped');
    if (Array.isArray(source.exportFormats)) unknownLegacy.exportFormats = source.exportFormats;
  }
  configuration.unknownLegacy = { ...configuration.unknownLegacy, ...unknownLegacy };
  configuration.migrationDiagnostics = [...configuration.migrationDiagnostics, ...diagnostics];
  const settings = { ...source, configuration } as unknown as ZoteroConnectorSettings & { configuration: VersionedConfiguration };
  return { settings, diagnostics, migrated: source.configuration === undefined };
}

export async function loadSettingsWithMigration(
  load: () => Promise<unknown>,
  save: (value: ZoteroConnectorSettings & { configuration: VersionedConfiguration }) => Promise<void>,
  defaults: ZoteroConnectorSettings,
): Promise<ReturnType<typeof migrateSettings>> {
  const loaded = await load();
  const migrated = migrateSettings({ ...defaults, ...(record(loaded) ? loaded : {}) });
  if (migrated.migrated) await save(migrated.settings);
  return migrated;
}

export function buildPolicySnapshot(configuration: unknown, protectedStorage: PolicySnapshot['protectedStorage']): PolicySnapshot {
  const validated = validateConfiguration(configuration);
  const blockers = validated.status === 'valid' ? validateRoleScopes(validated.value) : validated.diagnostics;
  if (validated.status === 'valid' && validated.value.profiles.some((profile) => profile.id === validated.value.defaultProfileId && !profile.destinationPath)) blockers.push('Default profile destination is not established by an unambiguous legacy mapping');
  if (!protectedStorage) blockers.push('Runtime-derived configuration/plugin/recovery/staging evidence is unavailable');
  else {
    const privatePaths = [protectedStorage.configPath, protectedStorage.pluginPath, protectedStorage.recoveryPath, protectedStorage.stagingPath];
    if (privatePaths.some((path) => !path || !canonicalVaultPath(path))) blockers.push('Runtime protected-storage paths are malformed or unavailable');
    if (privatePaths.every(Boolean)) {
      const descendant = (child: string, parent: string) => child !== parent && child.startsWith(`${parent}/`);
      if (!descendant(protectedStorage.pluginPath, protectedStorage.configPath) || !descendant(protectedStorage.recoveryPath, protectedStorage.pluginPath) || !descendant(protectedStorage.stagingPath, protectedStorage.pluginPath) || overlaps(protectedStorage.recoveryPath, protectedStorage.stagingPath)) blockers.push('Runtime plugin, recovery, staging, and configuration relationships are unsupported');
      if (validated.status === 'valid') {
        const userPaths = [validated.value.assetRoot.path, ...validated.value.profiles.filter((profile) => profile.lifecycle === 'enabled' && profile.destinationPath).map((profile) => profile.destinationPath)];
        for (const userPath of userPaths) for (const privatePath of privatePaths) if (overlaps(userPath, privatePath)) blockers.push(`Configured scope overlaps runtime-protected storage: ${userPath}`);
      }
    }
    if (!validateProtectedStorageEvidence(protectedStorage)) blockers.push('Runtime protected-storage physical identity evidence is incomplete or does not match protected paths');
  }
  const value = validated.status === 'valid' ? validated.value : null;
  const policyValue = value && protectedStorage && validateProtectedStorageEvidence(protectedStorage) ? { revision: value.policyRevision, logicalVaultId: value.logicalVaultId, assetRoot: { rootId: value.assetRoot.id, logicalPath: value.assetRoot.path }, profiles: [...value.profiles].map(({ id, revision, lifecycle, destinationRootId, destinationPath, importPolicy }) => ({ profileId: id, revision, destinationRootId, destinationPath, lifecycle, importPolicy })).sort((a, b) => a.profileId.localeCompare(b.profileId)), protectedStorage: [
    { role: 'config', logicalPath: protectedStorage.configPath, physical: protectedStorage.physical[0] },
    { role: 'plugin', logicalPath: protectedStorage.pluginPath, physical: protectedStorage.physical[1] },
    { role: 'recovery', logicalPath: protectedStorage.recoveryPath, physical: protectedStorage.physical[2] },
    { role: 'staging', logicalPath: protectedStorage.stagingPath, physical: protectedStorage.physical[3] },
  ], budget: value.discoveryBudget } : null;
  const policyDigest = policyValue ? digest('org.obsidian-zotero-integration.reconciliation.policy.v1\n', policyValue) : '';
  const discoveryValue = value ? { revision: value.discoveryRevision, roots: [...value.discoveryRoots].map((root) => ({ rootId: root.id, logicalPath: root.path, lifecycle: root.lifecycle, responsibility: root.responsibility, associations: [...root.associations].map((association) => ({ associationId: association.id, profileId: association.profileId, role: association.role, lifecycle: association.lifecycle, profileRevision: association.profileRevision, former: association.former })).sort((a, b) => a.associationId.localeCompare(b.associationId)), physical: root.physical })).sort((a, b) => a.rootId.localeCompare(b.rootId)) } : null;
  const discoveryDigest = discoveryValue ? digest('org.obsidian-zotero-integration.reconciliation.discovery.v1\n', discoveryValue) : '';
  const budgetDigest = policyValue ? digest('org.obsidian-zotero-integration.reconciliation.policy.v1\n', { budget: value?.discoveryBudget }) : '';
  return { configuration: value, policyDigest, discoveryDigest, budgetDigest, ready: blockers.length === 0, blockers, overlappingDestinationPairs: value ? overlappingDestinationPairs(value) : [], protectedStorage };
}

export type DependencyEvidence = { status: 'verified'; evidenceDigest: string; activeTransaction: false } | { status: 'unavailable' | 'unresolved' | 'active'; reason: string };
const dependencyEvidenceBrand: unique symbol = Symbol('I03-authoritative-transaction-dependency-evidence');
type VerifiedDependencyEvidence = { status: 'verified'; evidenceDigest: string; activeTransaction: false; [dependencyEvidenceBrand]: true };
export type RootRetirementRequest = { rootId: string; observation: { complete: boolean; policyDigest: string; discoveryDigest: string; observationDigest: string; inventoryDigest: string; identityConsequences: string[] }; acknowledgment: { consequenceDigest: string; acknowledged: true }; dependency: DependencyEvidence; reviewedAtRevision: number };
export function retirementConsequenceDigest(config: VersionedConfiguration, request: RootRetirementRequest): string {
  return digest('org.obsidian-zotero-integration.reconciliation.scope.v1\n', { schema: 'retirement-review.v1', rootId: request.rootId, policyRevision: config.policyRevision, discoveryRevision: config.discoveryRevision, policyDigest: request.observation.policyDigest, discoveryDigest: request.observation.discoveryDigest, observationDigest: request.observation.observationDigest, inventoryDigest: request.observation.inventoryDigest, consequences: request.observation.identityConsequences, dependencyEvidenceDigest: request.dependency.status === 'verified' ? request.dependency.evidenceDigest : null });
}
export function retireDiscoveryRoot(config: VersionedConfiguration, request: RootRetirementRequest): ValidationResult<VersionedConfiguration> {
  const root = config.discoveryRoots.find((r) => r.id === request.rootId);
  if (!root) return { status: 'invalid', value: null, diagnostics: ['Discovery root does not exist'] };
  if (!request.observation.complete || request.observation.policyDigest !== buildPolicySnapshot(config, null).policyDigest || request.observation.discoveryDigest !== buildPolicySnapshot(config, null).discoveryDigest) return { status: 'invalid', value: null, diagnostics: ['Retirement requires a fresh complete observation bound to current policy and discovery revisions'] };
  if (request.reviewedAtRevision !== config.discoveryRevision) return { status: 'invalid', value: null, diagnostics: ['Retirement review is stale'] };
  const dependency = request.dependency as DependencyEvidence & Partial<VerifiedDependencyEvidence>;
  if (!dependency || dependency.status !== 'verified' || dependency.activeTransaction || dependency[dependencyEvidenceBrand] !== true) return { status: 'invalid', value: null, diagnostics: ['Authoritative transaction-dependency evidence is unavailable or unresolved; retirement is refused'] };
  const consequenceDigest = retirementConsequenceDigest(config, request);
  if (!request.acknowledgment?.acknowledged || request.acknowledgment.consequenceDigest !== consequenceDigest) return { status: 'invalid', value: null, diagnostics: ['Explicit matching consequence acknowledgment is required'] };
  if (root.associations.some((a) => a.lifecycle === 'enabled')) return { status: 'invalid', value: null, diagnostics: ['A discovery root still has an active profile association'] };
  const next = structuredClone(config);
  const target = next.discoveryRoots.find((r) => r.id === request.rootId);
  if (!target) return { status: 'invalid', value: null, diagnostics: ['Discovery root disappeared before retirement was applied'] };
  target.lifecycle = 'retired'; target.responsibility = 'withdrawn';
  target.associations = target.associations.map((a) => a.lifecycle === 'enabled' ? { ...a, lifecycle: 'retired', former: true } : a);
  next.discoveryRevision += 1; next.revision += 1;
  return { status: 'valid', value: next, diagnostics: [] };
}
