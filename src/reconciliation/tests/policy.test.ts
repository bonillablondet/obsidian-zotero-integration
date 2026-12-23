import {
  buildPolicySnapshot, canonicalJson, loadSettingsWithMigration, makeDefaultConfiguration, migrateSettings,
  DiscoveryRoot, overlappingDestinationPairs, retireDiscoveryRoot, retirementConsequenceDigest, updateProfile, validateConfiguration, validateDiscoveryBudget, validatePhysicalIdentity,
} from '../policy';
import { discoverSharedIdentities, isSharedDiscoveryCurrent, resolveSharedIdentity } from '../sharedDiscovery';
import { createHash } from 'crypto';

describe('I01 versioned policy and migration', () => {
  const physical = (path: string, id: string) => {
    void id;
    const components: Array<{logicalPrefix:string;objectType:'directory'|'file';deviceId:string;objectId:string}> = [{ logicalPrefix: '', objectType: 'directory', deviceId: '1', objectId: '1' }];
    let current = '';
    path.split('/').forEach(part => { current = current ? `${current}/${part}` : part; components.push({ logicalPrefix: current, objectType: 'directory', deviceId: '1', objectId: String(100 + current.split('').reduce((a,c)=>a+c.charCodeAt(0),0)) }); });
    const terminal = components[components.length - 1];
    if(!terminal)throw new Error('Missing synthetic terminal');
    return { provider: 'synthetic', providerVersion: '1', volumeId: 'volume-1', components, terminal: { deviceId: terminal.deviceId, objectId: terminal.objectId, objectType: 'directory' as const }, observedNoFollow: true as const };
  };
  const protectedStorage = { configPath: '.vault-config', pluginPath: '.vault-config/plugins/zdc', recoveryPath: '.vault-config/plugins/zdc/recovery', stagingPath: '.vault-config/plugins/zdc/staging', physical: [physical('.vault-config', 'config'), physical('.vault-config/plugins/zdc', 'plugin'), physical('.vault-config/plugins/zdc/recovery', 'recovery'), physical('.vault-config/plugins/zdc/staging', 'staging')] };
  test('establishes a stable automatic default profile and preserves legacy records', () => {
    const legacy = { noteImportFolder: 'References', exportFormats: [{ name: 'Old', outputPathTemplate: '{{citekey}}.md' }], vendorUnknown: { x: 1 } };
    const migrated = migrateSettings(legacy).settings;
    if (!migrated.configuration) throw new Error('Migration did not create a configuration');
    const first = migrated.configuration;
    const repeated = migrateSettings(migrated).settings;
    if (!repeated.configuration) throw new Error('Repeated migration lost the configuration');
    const second = repeated.configuration;
    expect(first.defaultProfileId).toBe('profile.default.v1');
    expect(first.profiles[0].destinationPath).toBe('');
    expect(first.migrationDiagnostics).toContain('Legacy noteImportFolder is retained for the active legacy child-note path; it was not inferred as a reference-note destination');
    expect(second.defaultProfileId).toBe(first.defaultProfileId);
    expect(second.profiles[1].id).toBe(first.profiles[1].id);
    expect(second.unknownLegacy.exportFormats).toEqual(legacy.exportFormats);
    expect(second.unknownLegacy.vendorUnknown).toEqual({ x: 1 });
  });

  test('uses synthetic settings load/save boundaries and persists migration once', async () => {
    let stored: unknown = { noteImportFolder: 'LegacyNotes', exportFormats: [] };
    const save = jest.fn(async (value: unknown) => { stored = value; });
    const first = await loadSettingsWithMigration(async () => stored, save as any, {} as any);
    expect(first.migrated).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    const secondSave = jest.fn(async () => undefined);
    const second = await loadSettingsWithMigration(async () => stored, secondSave as any, {} as any);
    expect(second.migrated).toBe(false);
    expect(secondSave).not.toHaveBeenCalled();
  });

  test('retains invalid and unsupported source values instead of coercing them', () => {
    const invalid = migrateSettings({ noteImportFolder: '../unsafe', exportFormats: 'wrong' });
    expect(invalid.diagnostics.length).toBeGreaterThan(0);
    const invalidConfig = invalid.settings.configuration;
    if (!invalidConfig) throw new Error('Migration did not preserve a configuration record');
    expect(invalidConfig.unknownLegacy.exportFormats).toBe('wrong');
    expect(invalid.settings.noteImportFolder).toBe('../unsafe');
    const unsupported = makeDefaultConfiguration('References');
    (unsupported as any).schemaVersion = 9;
    expect(validateConfiguration(unsupported).status).toBe('invalid');
  });

  test('canonical snapshots and digest bindings are deterministic and revisions invalidate them', () => {
    const config = makeDefaultConfiguration('References');
    const one = buildPolicySnapshot(config, protectedStorage);
    const two = buildPolicySnapshot(JSON.parse(JSON.stringify(config)), protectedStorage);
    expect(one.policyDigest).toBe(two.policyDigest);
    expect(one.discoveryDigest).toBe(two.discoveryDigest);
    expect(one.policyDigest).toHaveLength(64);
    expect(canonicalJson({ z: 1, a: 2 })).toBe('{"a":2,"z":1}');
    expect(canonicalJson({ '\uE000': 1, '\u{10000}': 2 })).toBe('{"𐀀":2,"":1}');
    expect(canonicalJson({ nested: { '\uE000': 1, '\u{10000}': 2 } })).toBe('{"nested":{"𐀀":2,"":1}}');
    expect(() => canonicalJson('\uD800')).toThrow();
    expect(() => canonicalJson({ '\uDFFF': 1 })).toThrow();
    expect(canonicalJson(Number.MAX_SAFE_INTEGER)).toBe('9007199254740991');
    expect(canonicalJson(Number.MIN_SAFE_INTEGER)).toBe('-9007199254740991');
    expect(() => canonicalJson(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    const referenceCanonical='{"dependencies":[],"schema":"material.v1","source":"bytes-1"}';
    expect(createHash('sha256').update('org.obsidian-zotero-integration.reconciliation.material.v1\n').update(referenceCanonical).digest('hex')).toBe('4606d03b7df59814131c827abfd53a95a099a38ecc9a243e09918235f715c643');
    const renamed = updateProfile(config, { kind: 'rename', profileId: config.defaultProfileId, name: 'Renamed' });
    expect(renamed.status).toBe('valid');
    if (renamed.status === 'valid') {
      expect(renamed.value.profiles[0].id).toBe(config.defaultProfileId);
      expect(buildPolicySnapshot(renamed.value, protectedStorage).policyDigest).toBe(one.policyDigest);
      const changed = updateProfile(renamed.value, { kind: 'import-policy', profileId: config.defaultProfileId, policy: { organization: 'author', expression: '{{author}}/{{citekey}}.md' } });
      expect(changed.status).toBe('valid');
      if (changed.status === 'valid') expect(buildPolicySnapshot(changed.value, protectedStorage).policyDigest).not.toBe(one.policyDigest);
    }
  });

  test('refuses role conflicts and out-of-range discovery budgets', () => {
    const config = makeDefaultConfiguration('References');
    config.assetRoot.path = 'References/Media';
    expect(validateConfiguration(config).status).toBe('valid');
    expect(buildPolicySnapshot(config, null).ready).toBe(false);
    expect(validateDiscoveryBudget({ ...config.discoveryBudget, entries: 100001 }).status).toBe('invalid');
    expect(validateDiscoveryBudget({ ...config.discoveryBudget, spare: 1 }).status).toBe('invalid');
    const protectedSnapshot = buildPolicySnapshot(config, { configPath: '.obsidian', pluginPath: '.obsidian/plugins/zdc', recoveryPath: '.obsidian/plugins/zdc/recovery', stagingPath: '.obsidian/plugins/zdc/staging', physical: [] });
    expect(protectedSnapshot.ready).toBe(false);
    expect(protectedSnapshot.blockers).toContain('Runtime protected-storage physical identity evidence is incomplete or does not match protected paths');
  });

  test('retirement requires complete fresh matching acknowledgment and verified dependency evidence', () => {
    const config = makeDefaultConfiguration('References');
    config.profiles[0].lifecycle = 'disabled';
    const root = config.discoveryRoots[0];
    root.associations.forEach((association) => { association.lifecycle = 'disabled'; association.former = true; });
    const binding = buildPolicySnapshot(config, null);
    const request: any = { rootId: root.id, observation: { complete: true, policyDigest: binding.policyDigest, discoveryDigest: binding.discoveryDigest, observationDigest: 'b'.repeat(64), inventoryDigest: 'a'.repeat(64), identityConsequences: [] }, acknowledgment: { consequenceDigest: 'stale', acknowledged: true }, dependency: { status: 'unavailable', reason: 'not composed' }, reviewedAtRevision: config.discoveryRevision };
    expect(retireDiscoveryRoot(config, request).status).toBe('invalid');
    request.observation.complete = false;
    expect(retireDiscoveryRoot(config, request).diagnostics).toContain('Retirement requires a fresh complete observation bound to current policy and discovery revisions');
    request.observation.complete = true;
    request.reviewedAtRevision -= 1;
    expect(retireDiscoveryRoot(config, request).diagnostics).toContain('Retirement review is stale');
    request.reviewedAtRevision = config.discoveryRevision;
    expect(retirementConsequenceDigest(config, request)).not.toBe(request.acknowledgment.consequenceDigest);
  });

  test('profile lifecycle and replacement preserve old discovery responsibilities', () => {
    const config = makeDefaultConfiguration('References');
    const result = updateProfile(config, { kind: 'destination', profileId: config.defaultProfileId, path: 'Library/References' });
    expect(result.status).toBe('valid');
    if (result.status === 'valid') {
      expect(result.value.discoveryRoots).toHaveLength(2);
      expect(result.value.discoveryRoots.find((root) => root.path === 'References')?.responsibility).toBe('required');
      expect(result.value.discoveryRoots.find((root) => root.path === 'References')?.lifecycle).toBe('retained-former');
      expect(result.value.discoveryRevision).toBe(config.discoveryRevision + 1);
    }
  });

  test('disabling and deleting a non-default profile retain their roots', () => {
    const config = makeDefaultConfiguration('References');
    config.profiles.push({ id: 'profile.secondary', name: 'Secondary', revision: 1, lifecycle: 'enabled', destinationRootId: 'root.secondary', destinationPath: 'Archive', importPolicy: { organization: 'flat', expression: '{{citekey}}.md' }, diagnostics: [] });
    config.discoveryRoots.push({ id: 'root.secondary', path: 'Archive', lifecycle: 'active', responsibility: 'required', physical: null, associations: [{ id: 'association.secondary.destination', profileId: 'profile.secondary', role: 'destination', lifecycle: 'enabled', profileRevision: 1, former: false }, { id: 'association.secondary.discovery', profileId: 'profile.secondary', role: 'discovery', lifecycle: 'enabled', profileRevision: 1, former: false }] });
    const disabled = updateProfile(config, { kind: 'lifecycle', profileId: 'profile.secondary', lifecycle: 'disabled' });
    expect(disabled.status).toBe('valid');
    if (disabled.status === 'valid') {
      expect(disabled.value.discoveryRoots.find((root) => root.path === 'Archive')?.lifecycle).toBe('retained-former');
      expect(disabled.value.discoveryRoots.find((root) => root.path === 'Archive')?.responsibility).toBe('required');
    }
    const deleted = updateProfile(config, { kind: 'lifecycle', profileId: 'profile.secondary', lifecycle: 'deleted' });
    expect(deleted.status).toBe('valid');
  });

  test('represents bounded profile destination overlap for downstream identity resolution', () => {
    const config = makeDefaultConfiguration('References');
    config.profiles.push({ id: 'profile.secondary', name: 'Nested', revision: 1, lifecycle: 'enabled', destinationRootId: 'root.nested', destinationPath: 'References/Nested', importPolicy: { organization: 'flat', expression: '{{citekey}}.md' }, diagnostics: [] });
    config.discoveryRoots.push({ id: 'root.nested', path: 'References/Nested', lifecycle: 'active', responsibility: 'required', physical: null, associations: [{ id: 'association.nested.destination', profileId: 'profile.secondary', role: 'destination', lifecycle: 'enabled', profileRevision: 1, former: false }, { id: 'association.nested.discovery', profileId: 'profile.secondary', role: 'discovery', lifecycle: 'enabled', profileRevision: 1, former: false }] });
    const snapshot = buildPolicySnapshot(config, protectedStorage);
    expect(snapshot.ready).toBe(true);
    expect(overlappingDestinationPairs(config)).toEqual([[config.defaultProfileId, 'profile.secondary']]);
  });
});

describe('I01 shared identity discovery', () => {
  const completeNote = (citekey: string, uri: string) => `---\ncitekey: ${citekey}\nURI: ${uri}\n---\n\n## Bibliographic\n\n## Highlights and Annotations\n\n<!-- JoelOS Zotero managed annotations: v1 -->\n\n%% begin annotations %%\n%% end annotations %%\n`;
  const physicalEntry = (path: string, kind: 'file'|'directory', id: string) => {
    const components: Array<{logicalPrefix:string;objectType:'directory'|'file';deviceId:string;objectId:string}> = [{ logicalPrefix: '', objectType: 'directory', deviceId: '1', objectId: '1' }]; let current='';
    path.split('/').forEach((part,index,parts)=>{current=current?`${current}/${part}`:part;const oid=String(100+current.split('').reduce((a,c)=>a+c.charCodeAt(0),0)+(index===parts.length-1&&kind==='file'?Number(id):0));components.push({logicalPrefix:current,objectType:index===parts.length-1?kind:'directory',deviceId:'1',objectId:oid});});
    const terminal=components[components.length-1];if(!terminal)throw new Error('Missing synthetic terminal');
    return {provider:'synthetic',providerVersion:'1',volumeId:'v',components,terminal:{deviceId:terminal.deviceId,objectId:terminal.objectId,objectType:terminal.objectType},observedNoFollow:true as const};
  };
  const noteFile = (path: string, content: string, id='10') => ({ path, kind: 'file' as const, fileHandle: content, byteLength: new TextEncoder().encode(content).byteLength, physical: physicalEntry(path,'file',id), linkCount:1 });
  const root = (id: string, path: string): DiscoveryRoot => ({ id, path, lifecycle: 'active', responsibility: 'required', associations: [], physical: null });
  const physicalRoot = (path: string) => {
    const components: Array<{logicalPrefix:string;objectType:'directory'|'file';deviceId:string;objectId:string}> = [{logicalPrefix:'',objectType:'directory',deviceId:'1',objectId:'1'}]; let current='';
    path.split('/').forEach(part=>{current=current?`${current}/${part}`:part;components.push({logicalPrefix:current,objectType:'directory',deviceId:'1',objectId:String(100+current.split('').reduce((a,c)=>a+c.charCodeAt(0),0))});});
    const terminal=components[components.length-1];if(!terminal)throw new Error('Missing synthetic root terminal');return {provider:'synthetic',providerVersion:'1',volumeId:'v',components,terminal:{deviceId:terminal.deviceId,objectId:terminal.objectId,objectType:'directory' as const},observedNoFollow:true as const};
  };
  const args = (roots: any[], files: any[]) => ({ reader: { getAllLoadedFiles: () => { throw new Error('pre-materialized inventory must not be called'); }, enumerateInScope: async (_paths: string[], _limits: any, visit: any): Promise<any> => { for(const file of files) if(!(await visit(file))) return {status:'incomplete',entriesVisited:files.length,errors:['stopped'] as string[],unavailable:[] as string[]}; return {status:'complete',entriesVisited:files.length,errors:[] as string[],unavailable:[] as string[]}; }, cachedRead: async (handle: unknown) => String(handle), cachedReadBounded: async (handle:unknown,maxBytes:number) => { const content=String(handle),bytesRead=new TextEncoder().encode(content).byteLength;if(bytesRead>maxBytes)throw new Error('bounded read limit');return {content,bytesRead}; } }, roots, budget: { entries: 100, depth: 20, noteBytes: 10000, aggregateReadBytes: 20000, stateBytes: 30000, deadlineMs: 5000 }, policyRevision: 1, discoveryRevision: 1, policyDigest: 'p', discoveryDigest: 'd', physicalEvidence: { status: 'verified' as const, roots: roots.map((item) => ({ rootId: item.id, logicalPath: item.path, state: 'present' as const, physical: physicalRoot(item.path) })), aliasGroups: [] as string[][], hardLinkAmbiguities: [] as string[] } });

  test('deduplicates overlapping scopes and discovers the same identity once', async () => {
    const text = completeNote('same', 'http://zotero.org/users/1/items/ABCD');
    const files = [noteFile('References/a.md', text)];
    const result = await discoverSharedIdentities(args([root('r1', 'References')], files));
    expect(result.complete).toBe(true);
    expect(result.notes).toEqual([{ path: 'References/a.md', citekey: 'same', uri: 'http://zotero.org/users/1/items/ABCD', malformedIdentity: false }]);
  });

  test('accepts ordinary directory link counts while keeping regular-file hard-link refusal', async () => {
    const directory={path:'References/Sub',kind:'directory' as const,byteLength:0,linkCount:2,physical:physicalEntry('References/Sub','directory','0')};
    const result=await discoverSharedIdentities(args([root('r1','References')],[directory]));
    expect(result.complete).toBe(true);
    const missingDirectoryCount:any={...directory,linkCount:undefined};
    expect((await discoverSharedIdentities(args([root('r1','References')],[missingDirectoryCount]))).complete).toBe(true);
    const hardLinked=noteFile('References/a.md',completeNote('same','http://zotero.org/users/1/items/ABCD'));
    const linkedResult=await discoverSharedIdentities(args([root('r1','References')],[{...hardLinked,linkCount:2}]));
    expect(linkedResult.reason).toBe('unsafe-scope');
  });

  test('deduplicates consistent repeated paths and refuses contradictory repeated observations', async () => {
    const shared=[root('r1','References'),root('r2','References/Sub')];
    const file=noteFile('References/Sub/a.md',completeNote('same','http://zotero.org/users/1/items/ABCD'));
    const repeated:any=args(shared,[file,file]);
    const complete=await discoverSharedIdentities(repeated);
    expect(complete.complete).toBe(true);
    expect(complete.entries).toHaveLength(1);
    expect(complete.entries[0]?.rootIds).toEqual(['r1','r2']);
    const contradiction:any=args([root('r1','References')],[file,{...file,physical:physicalEntry(file.path,'file','22')}]);
    expect((await discoverSharedIdentities(contradiction)).reason).toBe('unsafe-scope');
    const content:any=args([root('r1','References')],[file,{...file,fileHandle:completeNote('same','http://zotero.org/users/1/items/DIFF')}]);
    expect((await discoverSharedIdentities(content)).reason).toBe('unsafe-scope');
    const kind:any=args([root('r1','References')],[file,{...file,kind:'directory',fileHandle:undefined,byteLength:0,linkCount:undefined,physical:physicalEntry(file.path,'directory','0')}]);
    expect((await discoverSharedIdentities(kind)).reason).toBe('unsafe-scope');
  });

  test('reports conflicting citekey and URI evidence without proving absence', async () => {
    const files = [
      noteFile('References/a.md', completeNote('same', 'http://zotero.org/users/1/items/AAAA'),'10'),
      noteFile('Archive/b.md', completeNote('same', 'http://zotero.org/users/1/items/BBBB'),'20'),
    ];
    const result = await discoverSharedIdentities(args([root('r1', 'References'), root('r2', 'Archive')], files));
    expect(result.complete).toBe(false);
    expect(result.reason).toBe('identity-conflict');
    expect(result.identityConflicts.length).toBeGreaterThan(0);
    expect(resolveSharedIdentity(result, { citekey: 'same', uri: 'http://zotero.org/users/1/items/AAAA' }, {policyRevision:1,discoveryRevision:1,policyDigest:'p',discoveryDigest:'d'}).status).toBe('conflict');
  });

  test('distinguishes complete absence from a matching cross-scope identity', async () => {
    const text = completeNote('same', 'http://zotero.org/users/1/items/ABCD');
    const result = await discoverSharedIdentities(args([root('r1', 'References')], [noteFile('References/a.md', text)]));
    expect(isSharedDiscoveryCurrent(result, { policyRevision: 1, discoveryRevision: 1, policyDigest: 'p', discoveryDigest: 'd' })).toBe(true);
    expect(isSharedDiscoveryCurrent(result, { policyRevision: 2, discoveryRevision: 1, policyDigest: 'changed', discoveryDigest: 'd' })).toBe(false);
    expect(resolveSharedIdentity(result, { citekey: 'same', uri: 'http://zotero.org/users/1/items/ABCD' }, { policyRevision: 2, discoveryRevision: 1, policyDigest: 'changed', discoveryDigest: 'd' })).toEqual({ status: 'incomplete', reason: 'stale-or-incomplete-observation' });
    expect(resolveSharedIdentity(result, { citekey: 'same', uri: 'http://zotero.org/users/1/items/ABCD' }, {policyRevision:1,discoveryRevision:1,policyDigest:'p',discoveryDigest:'d'})).toEqual({ status: 'found', path: 'References/a.md' });
    expect(resolveSharedIdentity(result, { citekey: 'other', uri: 'http://zotero.org/users/1/items/EFGH' }, {policyRevision:1,discoveryRevision:1,policyDigest:'p',discoveryDigest:'d'})).toEqual({ status: 'absent' });
  });

  test('requires agreement across both identity identifiers and a current observation binding', async () => {
    const current={policyRevision:1,discoveryRevision:1,policyDigest:'p',discoveryDigest:'d'};
    const observation=await discoverSharedIdentities(args([root('r1','References')],[noteFile('References/a.md',completeNote('same','http://zotero.org/users/1/items/ABCD'))]));
    expect(resolveSharedIdentity(observation,{citekey:'same',uri:'http://zotero.org/users/1/items/DIFFERENT'},current)).toEqual({status:'conflict'});
    expect(resolveSharedIdentity(observation,{citekey:'other',uri:'http://zotero.org/users/1/items/ABCD'},current)).toEqual({status:'conflict'});
    expect(resolveSharedIdentity(observation,{citekey:'same',uri:null},current)).toEqual({status:'conflict'});
    expect(resolveSharedIdentity(observation,{citekey:null,uri:'http://zotero.org/users/1/items/ABCD'},current)).toEqual({status:'conflict'});
    expect(resolveSharedIdentity(observation,{citekey:'same',uri:'http://zotero.org/users/1/items/ABCD'},current)).toEqual({status:'found',path:'References/a.md'});
    expect(resolveSharedIdentity(observation,{citekey:'same',uri:'http://zotero.org/users/1/items/ABCD'},{...current,discoveryRevision:2}).status).toBe('incomplete');
    const malformed=await discoverSharedIdentities(args([root('r1','References')],[noteFile('References/a.md','---\ncitekey: [bad\nURI: http://zotero.org/users/1/items/ABCD\n---\n')]));
    expect(resolveSharedIdentity(malformed,{citekey:'same',uri:'http://zotero.org/users/1/items/ABCD'},current).status).toBe('conflict');
  });

  test('refuses contradictory physical containment and missing bounded-read or link-count evidence', async () => {
    const file=noteFile('References/a.md',completeNote('same','http://zotero.org/users/1/items/ABCD'));
    const contradictory:any=args([root('r1','References')],[file]);contradictory.reader.enumerateInScope=async(_p:string[],_l:any,visit:any)=>{const changed={...file,physical:physicalEntry('Other/a.md','file','10')};await visit(changed);return {status:'complete',entriesVisited:1,errors:[] as string[],unavailable:[] as string[]};};
    expect((await discoverSharedIdentities(contradictory)).reason).toBe('unsafe-scope');
    const noLink:any=args([root('r1','References')],[{...file,linkCount:undefined}]);
    expect((await discoverSharedIdentities(noLink)).reason).toBe('physical-incomplete');
    const noBounded:any=args([root('r1','References')],[file]);delete noBounded.reader.cachedReadBounded;
    expect((await discoverSharedIdentities(noBounded)).reason).toBe('unsupported-provider');
  });

  test('enforces actual bounded bytes and state ceiling including final observation encoding', async () => {
    const file=noteFile('References/a.md',completeNote('same','http://zotero.org/users/1/items/ABCD'));
    const underreported:any=args([root('r1','References')],[{...file,byteLength:1}]);
    expect((await discoverSharedIdentities(underreported)).reason).toBe('inaccessible');
    const overNote:any=args([root('r1','References')],[file]);overNote.budget.noteBytes=10;
    expect((await discoverSharedIdentities(overNote)).reason).toBe('budget-exhausted');
    const overAggregate:any=args([root('r1','References')],[file]);overAggregate.budget.aggregateReadBytes=10;
    expect((await discoverSharedIdentities(overAggregate)).reason).toBe('budget-exhausted');
    const finalState:any=args([root('r1','References')],[file]);finalState.budget.stateBytes=1024;
    expect((await discoverSharedIdentities(finalState)).reason).toBe('budget-exhausted');
  });

  test('binds material entry content and identity evidence while excluding incidental time from root material evidence', async () => {
    const roots=[root('r1','References')];
    const firstArgs:any=args(roots,[noteFile('References/a.md',completeNote('one','http://zotero.org/users/1/items/AAAA'))]);
    const secondArgs:any=args(roots,[noteFile('References/a.md',completeNote('two','http://zotero.org/users/1/items/BBBB'))]);
    firstArgs.now=()=>100; secondArgs.now=()=>100;
    const first=await discoverSharedIdentities(firstArgs),second=await discoverSharedIdentities(secondArgs);
    expect(first.totalEntries).toBe(second.totalEntries); expect(first.bytesRead).toBe(second.bytesRead);
    expect(first.entrySetDigest).not.toBe(second.entrySetDigest);
    expect(first.roots[0]?.observationDigest).not.toBe(second.roots[0]?.observationDigest);
    const later:any=args(roots,[noteFile('References/a.md',completeNote('one','http://zotero.org/users/1/items/AAAA'))]); let tick=100;later.now=()=>tick++;
    const observed=await discoverSharedIdentities(later);
    expect(observed.entries).toEqual(first.entries);
    expect(observed.entrySetDigest).toBe(first.entrySetDigest);
  });

  test('refuses absence for unsupported acquisition, missing physical evidence, aliases, hard links, and incomplete traversal', async () => {
    const base:any=args([root('r1','References')],[]);
    const unsupported:any={...base,reader:{getAllLoadedFiles:():any[]=>[],cachedRead:async():Promise<string>=>''}};
    expect((await discoverSharedIdentities(unsupported)).reason).toBe('unsupported-provider');
    const missing:any=args([root('r1','References')],[]);missing.physicalEvidence.roots=[];
    expect((await discoverSharedIdentities(missing)).complete).toBe(false);
    const incomplete:any=args([root('r1','References')],[]);incomplete.reader.enumerateInScope=async():Promise<any>=>({status:'incomplete',entriesVisited:0,errors:[] as string[],unavailable:[] as string[]});
    expect((await discoverSharedIdentities(incomplete)).reason).toBe('incomplete-enumeration');
    const alias:any=args([root('r1','References')],[]);alias.physicalEvidence.aliasGroups=[['r1','r2']];
    expect((await discoverSharedIdentities(alias)).reason).toBe('unsafe-scope');
  });

  test('accounts non-Markdown retained rows and rejects invalid physical component chains', async () => {
    const low:any=args([root('r1','References')],[{path:'References/file.bin',kind:'file',byteLength:4,linkCount:1,physical:physicalEntry('References/file.bin','file','10')}]);
    low.budget.stateBytes=8192;
    const result=await discoverSharedIdentities(low); expect(result.totalEntries).toBe(1); expect(result.stateBytes).toBeGreaterThan(0);
    low.budget.stateBytes=1024; expect((await discoverSharedIdentities(low)).reason).toBe('budget-exhausted');
    const malformed=physicalEntry('References/a.md','file','10'); const intermediate=malformed.components[1]; if(intermediate)intermediate.objectType='file';
    expect(validatePhysicalIdentity(malformed)).toBe(false);
  });

  test('distinguishes unsafe, inaccessible, budget exhausted, and unsupported provider outcomes', async () => {
    const unsafe = await discoverSharedIdentities(args([root('r1', 'References')], [{ path: 'References/../outside.md', kind: 'file', fileHandle: '', byteLength: 0 }]));
    expect(unsafe.complete).toBe(false);
    expect(unsafe.reason).toBe('unsafe-scope');
    const inaccessible = await discoverSharedIdentities(args([root('r1', 'References')], [{ ...noteFile('References/a.md',''), fileHandle: undefined }]));
    expect(inaccessible.complete).toBe(false);
    expect(inaccessible.reason).toBe('inaccessible');
    const exhaustedArgs: any = args([root('r1', 'References')], [{ path: 'References/a.md', kind: 'file', fileHandle: '', byteLength: 0 }]);
    exhaustedArgs.budget.entries = 0;
    const exhausted = await discoverSharedIdentities(exhaustedArgs);
    expect(exhausted.reason).toBe('budget-exhausted');
    const unsupportedArgs: any = args([root('r1', 'References')], []);
    unsupportedArgs.physicalEvidence = { status: 'unsupported', reason: 'synthetic provider unavailable' };
    const unsupported = await discoverSharedIdentities(unsupportedArgs);
    expect(unsupported.reason).toBe('unsupported-provider');
    const aliasArgs: any = args([root('r1', 'References'), root('r2', 'Archive')], []);
    aliasArgs.physicalEvidence.aliasGroups = [['r1', 'r2']];
    const alias = await discoverSharedIdentities(aliasArgs);
    expect(alias.complete).toBe(false);
    expect(alias.reason).toBe('unsafe-scope');
    const hardLinkArgs: any = args([root('r1', 'References')], []);
    hardLinkArgs.physicalEvidence.hardLinkAmbiguities = ['Hard-linked note ownership is ambiguous'];
    const hardLink = await discoverSharedIdentities(hardLinkArgs);
    expect(hardLink.complete).toBe(false);
    expect(hardLink.reason).toBe('unsafe-scope');
  });
});
