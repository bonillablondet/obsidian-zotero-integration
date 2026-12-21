import { mkdtemp, readdir, rm, readFile, mkdir, writeFile, rename } from 'fs/promises';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { SafePersistenceStore, VaultExecutionCoordinator, coordinatorForVault, AdmissionRequest, FreshAdmissionObservation } from '../persistence';
import { assetObservationDigest, fingerprintMarker, inspectNote, normalizeSource, planBatch, planImport, repositoryObservationDigest } from '../engine';
import { ReconciliationPlan, RepositorySnapshot, SourceAnnotation, SourceIdentity } from '../types';
import { LinuxPhysicalAdmissionReader, nativeLinuxPhysicalFilesystem, selectMountIdentity } from '../physical';
import { ControlledPersistenceStore, makeDeterministicFixturePayload } from '../transaction';
import { createOperationJournalRecord, validateOperationJournalHistory } from '../journal';
import { NonDestructiveRecoveryService } from '../recovery';
type ExecutablePlan = Exclude<ReconciliationPlan, { action: 'refuse' }>;

const identity: SourceIdentity = { citekey: 'smith2024', uri: 'zotero://select/items/1', itemKey: '1' };
const source = normalizeSource({ identity, bibliographic: {}, retrieval: 'complete', attachments: [] });
const repository = (entries: RepositorySnapshot['entries'] = []): RepositorySnapshot => ({ root: 'refs', entries, observation: { complete: true, errors: [], unavailable: [] }, symlinkSafety: 'unverified' });
function createPlan(sourceSnapshot = source, repo = repository(), assetObservation?: FreshAdmissionObservation['assets']): ExecutablePlan {
  return planImport({ source: sourceSnapshot, repository: repo, renderedDestination: 'refs/smith2024.md', now: '2030-03-04T05:06:07Z', existingAssetPaths: assetObservation?.bytes, assetObservation: assetObservation ? { complete: assetObservation.complete, errors: assetObservation.errors, unavailable: assetObservation.unavailable, entries: assetObservation.entries } : undefined }) as ExecutablePlan;
}
function requestFor(plan: ReconciliationPlan = createPlan(), sourceSnapshot = source) {
  return { plan, source: sourceSnapshot, noteBytes: new TextEncoder().encode('synthetic prepared note'), assets: [] as NonNullable<AdmissionRequest['assets']> };
}
function observation(sourceSnapshot = source, repo = repository(), assets?: FreshAdmissionObservation['assets']): FreshAdmissionObservation { return { source: sourceSnapshot, repository: repo, assets }; }
function sourceFor(citekey: string, itemKey: string, annotations: Array<Record<string, unknown>> = []) {
  return normalizeSource({ identity: { citekey, uri: `zotero://select/items/${itemKey}`, itemKey }, bibliographic: {}, retrieval: 'complete', attachments: annotations.length ? [{ key: 'P', label: 'PDF', retrieval: 'complete', annotations: annotations.map((annotation) => ({ attachmentKey: 'P', ...annotation })) }] : [] });
}
function managedNote(sourceSnapshot: ReturnType<typeof sourceFor>, annotation: Record<string, unknown>) {
  const marker = fingerprintMarker({ attachmentKey: 'P', ...annotation } as SourceAnnotation);
  const id = String(annotation.id);
  return `---\ncitekey: ${sourceSnapshot.identity.citekey}\nURI: ${sourceSnapshot.identity.uri}\n---\n## Bibliographic\n\n### Imported Zotero Notes\n\n### Operator Commentary\n\n## Highlights and Annotations\n<!-- JoelOS Zotero managed annotations: v1 -->\n%% begin annotations %%\n<!-- JoelOS annotation session: old-session -->\n### 2024-01-01 — 10:00\n<!-- Zotero annotation identity: P::${id} -->\n<!-- JoelOS annotation source:start -->${marker}\n${String(annotation.text ?? '')}<!-- JoelOS annotation source:end -->\n<!-- JoelOS operator commentary:start -->\nkeep<!-- JoelOS operator commentary:end -->\n%% end annotations %%\n`;
}
const adapterAt = (base: string) => ({ getName: () => 'FileSystemAdapter', getBasePath: () => base });
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

describe('N4.3.1 logical admission', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'joelos-n431-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  test('valid no-op and refusal need no rendered payload and perform no observation or writes', async () => {
    let reads = 0;
    const vault = {};
    const store = new SafePersistenceStore(vault, { observe: async () => { reads++; return observation(); } });
    const noop = { ...createPlan(), action: 'noop', sessionTime: null, operations: { note: 'none', assets: [], session: null } } as unknown as ReconciliationPlan;
    expect(await store.execute({ plan: noop })).toMatchObject({ status: 'noop', mutation: 'disabled' });
    const executable = createPlan();
    const refusal = { source: executable.source, existingNote: executable.existingNote, annotations: executable.annotations, differences: executable.differences, assets: executable.assets, requiredDirectories: executable.requiredDirectories, conflicts: ['synthetic refusal'], action: 'refuse', executable: false, destination: null } as unknown as ReconciliationPlan;
    expect(await store.execute({ plan: refusal })).toMatchObject({ status: 'refused', mutation: 'disabled' });
    expect(reads).toBe(0);
    expect(await readdir(root)).toEqual([]);
  });

  test('malformed no-op and malformed request variants return refusal without throwing', async () => {
    const store = new SafePersistenceStore({}, { observe: async () => observation() });
    const malformedNoop = { action: 'noop', executable: true, destination: 'refs/x.md', preconditions: [] } as unknown as ReconciliationPlan;
    await expect(store.execute({ plan: malformedNoop })).resolves.toMatchObject({ status: 'refused' });
    await expect(store.execute(null as never)).resolves.toMatchObject({ status: 'refused' });
    await expect(store.execute({ plan: { ...createPlan(), action: 'impossible' } as never })).resolves.toMatchObject({ status: 'refused' });
  });

  test('F10 malformed batch containers return typed refusal', async () => {
    const store = new SafePersistenceStore({}, { observe: async () => observation() });
    await expect(store.execute({ ...requestFor(createPlan()), batch: {} as never })).resolves.toMatchObject({ status: 'refused', mutation: 'disabled' });
    await expect(store.execute({ ...requestFor(createPlan()), batch: [null] as never })).resolves.toMatchObject({ status: 'refused', mutation: 'disabled' });
  });

  test('missing, contradictory, malformed and tampered preconditions refuse admission', async () => {
    let reads = 0;
    const store = new SafePersistenceStore({}, { observe: async () => { reads++; return observation(); } });
    const plan = createPlan();
    const missing = { ...plan, preconditions: plan.preconditions.filter((item) => item.kind !== 'source-revision') } as ReconciliationPlan;
    expect((await store.execute(requestFor(missing))).status).toBe('refused');
    const contradictory = { ...plan, operations: { ...plan.operations, note: 'append' } } as ReconciliationPlan;
    expect((await store.execute(requestFor(contradictory))).status).toBe('refused');
    const tampered = { ...plan, preconditions: plan.preconditions.map((condition) => condition.kind === 'repository-complete' ? { ...condition, sha256: '0'.repeat(64) } : condition) } as ReconciliationPlan;
    expect((await store.execute(requestFor(tampered))).status).toBe('refused');
    const badCondition = { ...plan, preconditions: [{ kind: 'future-condition' }] } as unknown as ReconciliationPlan;
    expect((await store.execute(requestFor(badCondition))).status).toBe('refused');
    expect(reads).toBe(1);
  });

  test('F06 altered additions and complete source identity cannot retain admission', async () => {
    const annotated = sourceFor('annotated2024', 'ANNOTATED', [{ id: 'approved', text: 'approved content' }]);
    const plan = createPlan(annotated);
    expect(plan.action).toBe('create');
    if (plan.action !== 'create') throw new Error('Expected create plan');
    const alteredAddition = { ...plan, annotations: { ...plan.annotations, added: [{ identity: 'P::forged', current: { attachmentKey: 'P', id: 'forged', text: 'forged content' } }] } } as ReconciliationPlan;
    const alteredStore = new SafePersistenceStore({}, { observe: async () => observation(annotated) });
    expect((await alteredStore.execute(requestFor(alteredAddition, annotated))).status).toBe('refused');
    const changedItemKey = { ...plan, source: { ...plan.source, itemKey: 'OTHER' } } as ReconciliationPlan;
    expect((await alteredStore.execute(requestFor(changedItemKey, annotated))).status).toBe('refused');
  });

  test('F07 batch targets are planner-derived and cannot omit, substitute, add or alias an asset target', async () => {
    const assetBytes = new Uint8Array([4, 5, 6]);
    const assetSource = sourceFor('asset2024', 'ASSET', [{ id: 'annotation', text: 'with asset', asset: { sourcePath: '/volatile/source.png', bytes: assetBytes, mimeType: 'image/png' } }]);
    const assets = { complete: true, errors: [] as string[], unavailable: [] as string[], entries: [] as RepositorySnapshot['entries'], bytes: {} as Record<string, Uint8Array> };
    const plan = createPlan(assetSource, repository(), assets);
    expect(plan.action).toBe('create');
    if (plan.action !== 'create') throw new Error('Expected asset create plan');
    const originalTargets = plan.preconditions.find((condition): condition is Extract<import('../types').ExecutionPrecondition, { kind: 'batch-collision-free' }> => condition.kind === 'batch-collision-free');
    if (!originalTargets) throw new Error('Expected batch target precondition');
    const preparedAssets = plan.operations.assets.map((asset) => ({ path: asset.path, digest: asset.digest, bytes: assetBytes }));
    const store = new SafePersistenceStore({}, { observe: async () => observation(assetSource, repository(), assets) });
    const variants = [
      originalTargets.paths.filter((path) => path !== plan.operations.assets[0].path),
      originalTargets.paths.map((path) => path === plan.operations.assets[0].path ? '998-Media/Zotero/substituted.png' : path),
      [...originalTargets.paths, 'refs/extra.md'],
      [...originalTargets.paths, plan.operations.assets[0].path.toUpperCase()],
    ];
    for (const paths of variants) {
      const tampered = { ...plan, preconditions: plan.preconditions.map((condition) => condition.kind === 'batch-collision-free' ? { ...condition, paths } : condition) } as ReconciliationPlan;
      expect((await store.execute({ ...requestFor(tampered, assetSource), assets: preparedAssets })).status).toBe('refused');
    }
  });

  test('complete fresh state admits logically and never enables mutation', async () => {
    const plan = createPlan();
    const store = new SafePersistenceStore({}, { observe: async () => observation() });
    expect(await store.execute(requestFor(plan))).toMatchObject({ status: 'admitted', mutation: 'disabled', path: 'refs/smith2024.md' });
    expect(await readdir(root)).toEqual([]);
  });

  test('incomplete and stale repository or source observations refuse without rebasing', async () => {
    const plan = createPlan();
    const incompleteStore = new SafePersistenceStore({}, { observe: async () => observation(source, { ...repository(), observation: { complete: false, errors: ['partial'], unavailable: [] } }) });
    expect((await incompleteStore.execute(requestFor(plan))).status).toBe('refused');
    const staleRepository = repository([{ path: 'refs/other.md', kind: 'file', content: 'new external file' }]);
    const staleStore = new SafePersistenceStore({}, { observe: async () => observation(source, staleRepository) });
    expect((await staleStore.execute(requestFor(plan))).status).toBe('refused');
    const destinationExists = repository([{ path: 'refs/smith2024.md', kind: 'file', content: 'external destination' }]);
    const destinationStore = new SafePersistenceStore({}, { observe: async () => observation(source, destinationExists) });
    expect((await destinationStore.execute(requestFor(plan))).status).toBe('refused');
    const directoryChanged = repository([{ path: 'refs', kind: 'directory' }]);
    const directoryStore = new SafePersistenceStore({}, { observe: async () => observation(source, directoryChanged) });
    expect((await directoryStore.execute(requestFor(plan))).status).toBe('refused');
    const staleSource = normalizeSource({ identity, bibliographic: { title: 'Changed' }, retrieval: 'complete', attachments: [] });
    const staleSourceStore = new SafePersistenceStore({}, { observe: async () => observation(staleSource) });
    expect((await staleSourceStore.execute(requestFor(plan))).status).toBe('refused');
  });

  test('stale note identity or bytes refuse append admission', async () => {
    const appendSource = normalizeSource({ identity, bibliographic: {}, retrieval: 'complete', attachments: [{ key: 'A', label: 'PDF', retrieval: 'complete', annotations: [{ attachmentKey: 'A', id: 'old', text: 'old' }, { attachmentKey: 'A', id: 'new', text: 'new' }] }] });
    const oldAnnotation = { attachmentKey: 'A', id: 'old', text: 'old' };
    const note = `---\ncitekey: ${identity.citekey}\nURI: ${identity.uri}\n---\n## Bibliographic\n\n### Imported Zotero Notes\n\n### Operator Commentary\n\n## Highlights and Annotations\n<!-- JoelOS Zotero managed annotations: v1 -->\n%% begin annotations %%\n<!-- JoelOS annotation session: old-session -->\n### 2024-01-01 — 10:00\n<!-- Zotero annotation identity: A::old -->\n<!-- JoelOS annotation source:start -->${fingerprintMarker(oldAnnotation)}\nold<!-- JoelOS annotation source:end -->\n<!-- JoelOS operator commentary:start -->\nkeep<!-- JoelOS operator commentary:end -->\n%% end annotations %%\n`;
    const observedRepo = repository([{ path: 'refs/existing.md', kind: 'file', content: note }]);
    const plan = planImport({ source: appendSource, repository: observedRepo, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('append');
    const store = new SafePersistenceStore({}, { observe: async () => observation(appendSource, repository([{ path: 'refs/existing.md', kind: 'file', content: `${note}\noperator edit` }])) });
    expect((await store.execute(requestFor(plan, appendSource))).status).toBe('refused');
  });

  test('asset observations are required and stale asset state refuses', async () => {
    const assetSource = normalizeSource({ identity, bibliographic: {}, retrieval: 'complete', attachments: [{ key: 'A', label: 'PDF', retrieval: 'complete', annotations: [{ attachmentKey: 'A', id: 'n1', asset: { sourcePath: null, bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' } }] }] });
    const emptyAssets = { complete: true, errors: [] as string[], unavailable: [] as string[], entries: [] as RepositorySnapshot['entries'], bytes: {} as Record<string, Uint8Array> };
    const plan = createPlan(assetSource, repository(), emptyAssets);
    expect(plan.action).toBe('create');
    const prepared = plan.action === 'create' ? { path: plan.operations.assets[0].path, digest: plan.operations.assets[0].digest, bytes: new Uint8Array([1, 2, 3]) } : null;
    const request = { ...requestFor(plan, assetSource), assets: prepared ? [prepared] : [] };
    const missingStore = new SafePersistenceStore({}, { observe: async () => observation(assetSource) });
    expect((await missingStore.execute(request)).status).toBe('refused');
    const changedAssets = { complete: true, errors: [] as string[], unavailable: [] as string[], entries: [{ path: plan.operations.assets[0].path, kind: 'file' as const }], bytes: { [plan.operations.assets[0].path]: new Uint8Array([9]) } };
    const changedStore = new SafePersistenceStore({}, { observe: async () => observation(assetSource, repository(), changedAssets) });
    expect((await changedStore.execute(request)).status).toBe('refused');
  });

  test('F08 valid create/create, append/append and mixed create/append/noop batches preserve planner dispositions', async () => {
    const scenarios: Array<Array<'create' | 'append' | 'noop'>> = [['create', 'create'], ['append', 'append'], ['create', 'append', 'noop']];
    for (const kinds of scenarios) {
      const specifications = kinds.map((kind, index) => {
        const citekey = `batch${kind}${index}`; const itemKey = `B${kind}${index}`;
        const old = { id: 'old', text: 'old' }; const added = { id: 'added', text: 'added' };
        const itemSource = kind === 'create' ? sourceFor(citekey, itemKey) : sourceFor(citekey, itemKey, kind === 'append' ? [old, added] : [old]);
        return { kind, source: itemSource, destination: `refs/${citekey}.md`, existing: kind === 'create' ? null : managedNote(itemSource, old) };
      });
      const observedRepository = repository(specifications.filter((item) => item.existing).map((item) => ({ path: item.destination, kind: 'file' as const, content: item.existing as string })));
      const planned = planBatch(specifications.map((item) => ({ source: item.source, repository: observedRepository, renderedDestination: item.destination, now: '2030-03-04T05:06:07Z' })));
      expect(planned.map((item) => item.action)).toEqual(kinds);
      const sourceMap = new Map(specifications.map((item) => [item.source.identity.uri, item.source]));
      const store = new SafePersistenceStore({}, { observe: async (freshIdentity) => observation(sourceMap.get(freshIdentity.uri), observedRepository) });
      for (let index = 0; index < planned.length; index++) {
        const member = { plan: planned[index], source: specifications[index].source };
        if (member.plan.action === 'noop') {
          expect((await store.execute({ plan: member.plan })).status).toBe('noop');
          continue;
        }
        const siblings = planned.flatMap((plan, siblingIndex) => siblingIndex === index ? [] : [{ plan, source: specifications[siblingIndex].source }]);
        const result = await store.execute({ ...requestFor(member.plan, member.source), batch: siblings });
        if (result.status !== 'admitted') throw new Error(result.message);
      }
    }
  });

  test('planner batch collisions and stale batch observations refuse', async () => {
    const first = sourceFor('collision1', 'C1'); const second = sourceFor('collision2', 'C2');
    for (const destinations of [['refs/shared.md', 'refs/shared.md'], ['refs/shared.md', 'refs/SHARED.md'], ['refs/caf\u00e9.md', 'refs/cafe\u0301.md']]) {
      const colliding = planBatch([first, second].map((item, index) => ({ source: item, repository: repository(), renderedDestination: destinations[index], now: '2030-03-04T05:06:07Z' })));
      expect(colliding.every((plan) => plan.action === 'refuse')).toBe(true);
    }
    const duplicateCitekey = sourceFor('collision1', 'DIFFERENT_URI');
    expect(planBatch([first, duplicateCitekey].map((item, index) => ({ source: item, repository: repository(), renderedDestination: `refs/identity${index}.md`, now: '2030-03-04T05:06:07Z' }))).every((plan) => plan.action === 'refuse')).toBe(true);
    const duplicateUri = normalizeSource({ identity: { citekey: 'different-citekey', uri: first.identity.uri, itemKey: 'OTHER' }, bibliographic: {}, retrieval: 'complete', attachments: [] });
    expect(planBatch([first, duplicateUri].map((item, index) => ({ source: item, repository: repository(), renderedDestination: `refs/uri${index}.md`, now: '2030-03-04T05:06:07Z' }))).every((plan) => plan.action === 'refuse')).toBe(true);
    const original = planBatch([first, second].map((item, index) => ({ source: item, repository: repository(), renderedDestination: `refs/${index}.md`, now: '2030-03-04T05:06:07Z' })));
    const changedRepository = repository([{ path: 'refs/external.md', kind: 'file', content: 'arrived after planning' }]);
    const sourceMap = new Map([[first.identity.uri, first], [second.identity.uri, second]]);
    const store = new SafePersistenceStore({}, { observe: async (freshIdentity) => observation(sourceMap.get(freshIdentity.uri), changedRepository) });
    expect((await store.execute({ ...requestFor(original[0], first), batch: [{ plan: original[1], source: second }] })).status).toBe('refused');
  });

  test('request snapshot prevents caller mutation after submission from changing authorization', async () => {
    const plan = createPlan();
    const entered = deferred<void>(); const resume = deferred<void>();
    const store = new SafePersistenceStore({}, { observe: async () => { entered.resolve(); await resume.promise; return observation(); } });
    const request = requestFor(plan);
    const pending = store.execute(request);
    await entered.promise;
    (request.plan as { destination: string }).destination = 'refs/changed.md';
    if (request.noteBytes) request.noteBytes[0] = 0;
    resume.resolve();
    expect(await pending).toMatchObject({ status: 'admitted', path: 'refs/smith2024.md', mutation: 'disabled' });
    expect(await readdir(root)).toEqual([]);
  });

  test('F09 own __proto__ data and inherited request fields cannot create authority', async () => {
    let reads = 0;
    const store = new SafePersistenceStore({}, { observe: async () => { reads++; return observation(); } });
    const legitimate = requestFor(createPlan());
    const wrapped = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(wrapped, '__proto__', { value: legitimate, enumerable: true, writable: true, configurable: true });
    expect((await store.execute(wrapped as unknown as AdmissionRequest)).status).toBe('refused');
    const inherited = Object.create({ plan: legitimate.plan, source: legitimate.source }) as AdmissionRequest;
    expect((await store.execute(inherited)).status).toBe('refused');
    expect(reads).toBe(0);
  });
});

describe('vault execution coordination', () => {
  test('coordinator is shared within one vault identity and separated across vaults', () => {
    const first = {}; const second = {};
    expect(coordinatorForVault(first)).toBe(coordinatorForVault(first));
    expect(coordinatorForVault(first)).not.toBe(coordinatorForVault(second));
  });

  test('queued cancellation removes its waiter without bypassing the active predecessor', async () => {
    const queue = new VaultExecutionCoordinator(); const entered = deferred<void>(); const resume = deferred<void>(); const order: string[] = [];
    const first = queue.run(async () => { order.push('first-start'); entered.resolve(); await resume.promise; order.push('first-end'); return 'first'; });
    await entered.promise;
    const controller = new AbortController();
    const cancelled = queue.run(async () => { order.push('cancelled-start'); return 'cancelled'; }, controller.signal);
    const third = queue.run(async () => { order.push('third-start'); return 'third'; });
    controller.abort();
    expect(await cancelled).toBeNull();
    expect(order).toEqual(['first-start']);
    resume.resolve();
    await expect(first).resolves.toBe('first');
    await expect(third).resolves.toBe('third');
    expect(order).toEqual(['first-start', 'first-end', 'third-start']);
  });

  test('cancellation before admission and during observation release queue ownership after errors', async () => {
    const vault = {}; const before = new AbortController(); before.abort();
    const cancelledStore = new SafePersistenceStore(vault, { observe: async () => { throw new Error('must not observe'); } });
    expect((await cancelledStore.execute(requestFor(createPlan()), before.signal)).status).toBe('cancelled');
    const during = new AbortController();
    const entered = deferred<void>();
    const store = new SafePersistenceStore(vault, { observe: async (_identity, signal) => { entered.resolve(); await new Promise<void>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); return observation(); } });
    const active = store.execute(requestFor(createPlan()), during.signal);
    await entered.promise; during.abort();
    expect((await active).status).toBe('cancelled');
    const afterError = new SafePersistenceStore(vault, { observe: async () => { throw new Error('read error'); } });
    expect((await afterError.execute(requestFor(createPlan()))).status).toBe('refused');
  });

  test('F11 failed sequential batch observation retains ownership and never starts later members', async () => {
    const firstSource = sourceFor('f11a', 'F11A'); const secondSource = sourceFor('f11b', 'F11B');
    const plans = planBatch([firstSource, secondSource].map((item, index) => ({ source: item, repository: repository(), renderedDestination: `refs/f11-${index}.md`, now: '2030-03-04T05:06:07Z' })));
    const failed = deferred<void>(); const resume = deferred<void>(); const started: string[] = [];
    const vault = {};
    const observer = { observe: async (who: SourceIdentity) => { started.push(who.uri ?? ''); if (started.length === 1) { failed.resolve(); await resume.promise; throw new Error('first physical observation failed'); } return observation(who.uri === firstSource.identity.uri ? firstSource : secondSource); } };
    const store = new SafePersistenceStore(vault, observer);
    const p1 = store.execute({ ...requestFor(plans[0], firstSource), batch: [{ plan: plans[1], source: secondSource }] });
    await failed.promise;
    const p2 = new SafePersistenceStore(vault, { observe: async () => { started.push('next-admission'); return observation(); } }).execute(requestFor(createPlan()));
    expect(started).toEqual([firstSource.identity.uri]);
    resume.resolve();
    await expect(p1).resolves.toMatchObject({ status: 'refused' });
    await expect(p2).resolves.toMatchObject({ status: 'admitted' });
    expect(started).toEqual([firstSource.identity.uri, 'next-admission']);
  });

  test('two stores for one vault serialize fresh reads; separate vaults can proceed independently', async () => {
    const sharedVault = {}; const otherVault = {}; const entered = deferred<void>(); const resume = deferred<void>(); let reads = 0;
    const observer = { observe: async () => { reads++; if (reads === 1) { entered.resolve(); await resume.promise; } return observation(); } };
    const first = new SafePersistenceStore(sharedVault, observer); const second = new SafePersistenceStore(sharedVault, observer); const independent = new SafePersistenceStore(otherVault, observer);
    const p1 = first.execute(requestFor(createPlan())); await entered.promise;
    const p2 = second.execute(requestFor(createPlan()));
    const p3 = independent.execute(requestFor(createPlan()));
    await p3;
    expect(reads).toBe(2);
    resume.resolve(); await Promise.all([p1, p2]);
    expect(reads).toBe(3);
  });
});

describe('read-only physical admission observation', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'joelos-n432-')); await mkdir(join(root, 'refs')); await mkdir(join(root, '998-Media')); await mkdir(join(root, '.obsidian')); await mkdir(join(root, '.obsidian', 'plugins')); await mkdir(join(root, '.obsidian', 'plugins', 'zotero-integration')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });
  const context = (base: string) => ({ vaultIdentity: {}, adapter: adapterAt(base), physicalRoot: base, configDirectory: '.obsidian', pluginDirectory: '.obsidian/plugins/zotero-integration', literatureRoot: 'refs', assetRoot: '998-Media' });
  const sourceReader = { observe: async () => source };

  test('real Linux inventory includes hidden and unindexed files and preserves exact supported bytes', async () => {
    await writeFile(join(root, 'refs', '.hidden.md'), Buffer.from('---\r\ncitekey: hidden\r\n---\r\nBody\r\n', 'utf8'));
    await writeFile(join(root, 'refs', 'plain.md'), Buffer.from('# Exact\ncontent\n', 'utf8'));
    await writeFile(join(root, '998-Media', 'asset.bin'), Buffer.from([0, 255, 10, 128]));
    const reader = await LinuxPhysicalAdmissionReader.create(context(root), sourceReader);
    const found = await reader.observe(identity);
    expect(found.repository.entries.map((item) => item.path)).toEqual(['refs', 'refs/.hidden.md', 'refs/plain.md']);
    expect(found.repository.entries[1].content).toBe('---\r\ncitekey: hidden\r\n---\r\nBody\r\n');
    expect(Array.from(found.assets?.bytes['998-Media/asset.bin'] ?? [])).toEqual([0, 255, 10, 128]);
    expect(found.repository.observation.complete).toBe(true);
    expect(repositoryObservationDigest(found.repository.entries)).toBe(repositoryObservationDigest([
      { path: 'refs', kind: 'directory' },
      { path: 'refs/.hidden.md', kind: 'file', content: '---\r\ncitekey: hidden\r\n---\r\nBody\r\n' },
      { path: 'refs/plain.md', kind: 'file', content: '# Exact\ncontent\n' },
    ]));
    expect(assetObservationDigest(found.assets?.entries ?? [], found.assets?.bytes ?? {})).toBe(assetObservationDigest([
      { path: '998-Media', kind: 'directory' },
      { path: '998-Media/asset.bin', kind: 'file' },
    ], { '998-Media/asset.bin': new Uint8Array([0, 255, 10, 128]) }));
  });

  test('refuses symlink roots, ancestor, target, dangling links, hard links and aliases', async () => {
    const external = await mkdtemp(join(tmpdir(), 'joelos-n432-out-'));
    try {
      const alias = `${root}-alias`; const { symlink, link } = await import('fs/promises');
      await symlink(root, alias);
      await expect(LinuxPhysicalAdmissionReader.create(context(alias), sourceReader)).rejects.toThrow();
      await symlink(external, join(root, 'refs', 'escape'));
      expect((await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).observe(identity)).repository.observation.complete).toBe(false);
      await rm(join(root, 'refs', 'escape'));
      await symlink(join(root, 'absent'), join(root, 'refs', 'dangling'));
      expect((await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).observe(identity)).repository.observation.complete).toBe(false);
      await rm(join(root, 'refs', 'dangling'));
      const file = join(root, 'refs', 'hard.md'); await writeFile(file, 'x'); await link(file, join(root, 'refs', 'hard2.md'));
      expect((await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).observe(identity)).repository.observation.complete).toBe(false);
    } finally { await rm(`${root}-alias`, { force: true }); await rm(external, { recursive: true, force: true }); }
  });

  test('refuses case and Unicode aliases, invalid UTF-8, and configured storage overlap', async () => {
    await writeFile(join(root, 'refs', 'Case.md'), 'one'); await writeFile(join(root, 'refs', 'case.md'), 'two');
    expect((await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).observe(identity)).repository.observation.complete).toBe(false);
    await rm(join(root, 'refs', 'Case.md')); await rm(join(root, 'refs', 'case.md'));
    await writeFile(join(root, 'refs', 'café.md'), 'one'); await writeFile(join(root, 'refs', 'cafe\u0301.md'), 'two');
    expect((await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).observe(identity)).repository.observation.complete).toBe(false);
    await rm(join(root, 'refs', 'café.md')); await rm(join(root, 'refs', 'cafe\u0301.md'));
    await writeFile(join(root, 'refs', 'bad.md'), Buffer.from([0xc3, 0x28]));
    const result = await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).observe(identity);
    expect(result.repository.observation.complete).toBe(false);
    await expect(LinuxPhysicalAdmissionReader.create({ ...context(root), configDirectory: 'refs/private' }, sourceReader)).rejects.toThrow();
  });

  test('missing configured asset root is complete only after trusted ancestors are checked', async () => {
    await rm(join(root, '998-Media'), { recursive: true });
    const observed = await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).observe(identity);
    expect(observed.assets).toMatchObject({ complete: true, entries: [], bytes: {} });
  });

  test('unsupported adapters and physical root substitution refuse observation', async () => {
    await expect(LinuxPhysicalAdmissionReader.create({ ...context(root), adapter: {} }, sourceReader)).rejects.toThrow();
    const reader = await LinuxPhysicalAdmissionReader.create(context(root), sourceReader);
    const moved = `${root}-moved`;
    const { rename } = await import('fs/promises');
    await rename(root, moved);
    await mkdir(root); await mkdir(join(root, 'refs')); await mkdir(join(root, '998-Media')); await mkdir(join(root, '.obsidian'));
    try { await expect(reader.observe(identity)).rejects.toThrow(); }
    finally { await rm(root, { recursive: true, force: true }); await rename(moved, root); }
  });

  test('F12 refuses existing and conflicting prospective directory aliases', async () => {
    await mkdir(join(root, 'refs', 'Author'));
    const lower = planImport({ source, repository: repository(), renderedDestination: 'refs/author/smith.md', now: '2030-03-04T05:06:07Z' });
    const reader = await LinuxPhysicalAdmissionReader.create(context(root), sourceReader);
    await expect(reader.validatePlans([lower])).rejects.toThrow();
    await rm(join(root, 'refs', 'Author'), { recursive: true });
    const first = sourceFor('diralias1', 'DIR1'); const second = sourceFor('diralias2', 'DIR2');
    const plans = planBatch([first, second].map((item, index) => ({ source: item, repository: repository(), renderedDestination: index === 0 ? 'refs/Author/one.md' : 'refs/author/two.md', now: '2030-03-04T05:06:07Z' })));
    expect(plans.every((item) => item.action === 'create')).toBe(true);
    await expect(reader.validatePlans(plans)).rejects.toThrow(/prospective directory spelling/i);
    const unicodePlans = [
      planImport({ source: first, repository: repository(), renderedDestination: 'refs/café/one.md', now: '2030-03-04T05:06:07Z' }),
      planImport({ source: second, repository: repository(), renderedDestination: 'refs/cafe\u0301/two.md', now: '2030-03-04T05:06:07Z' }),
    ];
    await expect(reader.validatePlans(unicodePlans)).rejects.toThrow();
  });

  test('F13 rejects private symlinks, file configuration paths, asset-root substitution and config substitution', async () => {
    const { symlink, rename } = await import('fs/promises');
    const external = await mkdtemp(join(tmpdir(), 'joelos-n432-private-'));
    try {
      const plugin = join(root, '.obsidian', 'plugins', 'zotero-integration');
      await rm(plugin, { recursive: true }); await symlink(external, plugin);
      await expect(LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).rejects.toThrow();
      await rm(plugin); await mkdir(plugin);
      const physical = await LinuxPhysicalAdmissionReader.create(context(root), sourceReader);
      await rename(join(root, '998-Media'), join(root, 'asset-old')); await mkdir(join(root, '998-Media'));
      await expect(physical.observe(identity)).rejects.toThrow(/storage scope changed/i);
      await rm(join(root, '998-Media'), { recursive: true }); await rename(join(root, 'asset-old'), join(root, '998-Media'));
      const afterRestore = await LinuxPhysicalAdmissionReader.create(context(root), sourceReader);
      await rename(join(root, '.obsidian'), join(root, '.obsidian-old')); await mkdir(join(root, '.obsidian')); await mkdir(join(root, '.obsidian', 'plugins')); await mkdir(join(root, '.obsidian', 'plugins', 'zotero-integration'));
      await expect(afterRestore.observe(identity)).rejects.toThrow(/storage scope changed/i);
      await rm(join(root, '.obsidian'), { recursive: true }); await rename(join(root, '.obsidian-old'), join(root, '.obsidian'));
      await rm(join(root, '.obsidian'), { recursive: true }); await writeFile(join(root, '.obsidian'), 'not a directory');
      await expect(LinuxPhysicalAdmissionReader.create(context(root), sourceReader)).rejects.toThrow();
    } finally { await rm(external, { recursive: true, force: true }); }
  });

  test('F14 preserves BOM and exact Markdown bytes; same-length rewrite and disappearance are incomplete', async () => {
    const markdownPath = join(root, 'refs', 'bom.md'); const original = new TextEncoder().encode('\uFEFF---\r\ncitekey: bom\r\n---\r\nbody\r\n');
    await writeFile(markdownPath, original);
    const reader = await LinuxPhysicalAdmissionReader.create(context(root), sourceReader);
    const found = await reader.observe(identity);
    const content = found.repository.entries.find((entry) => entry.path === 'refs/bom.md')?.content;
    expect(content).toBe('\uFEFF---\r\ncitekey: bom\r\n---\r\nbody\r\n');
    expect(new TextEncoder().encode(content)).toEqual(original);
    const rewritingFs = { ...nativeLinuxPhysicalFilesystem, readFile: async (path: string) => {
      const before = await nativeLinuxPhysicalFilesystem.lstat(path);
      await writeFile(path, 'same length edit');
      const bytes = await nativeLinuxPhysicalFilesystem.readFile(path);
      return { bytes: bytes.bytes, before, after: bytes.after };
    } };
    const changed = await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader, rewritingFs)).observe(identity);
    expect(changed.repository.observation.complete).toBe(false);
    await writeFile(markdownPath, 'disappear');
    const disappearingFs = { ...nativeLinuxPhysicalFilesystem, readdir: async (path: string) => {
      const entries = await nativeLinuxPhysicalFilesystem.readdir(path);
      if (path === join(root, 'refs')) await rm(markdownPath);
      return entries;
    } };
    const disappeared = await (await LinuxPhysicalAdmissionReader.create(context(root), sourceReader, disappearingFs)).observe(identity);
    expect(disappeared.repository.observation.complete).toBe(false);
  });

  test('F14 refuses a target that disappears after positive sibling evidence', async () => {
    const target = join(root, 'refs', 'vanishing.md'); await writeFile(target, 'present');
    let targetStats = 0;
    const fs = { ...nativeLinuxPhysicalFilesystem, lstat: async (path: string) => {
      if (path === target && ++targetStats === 2) { await rm(target); const error = new Error('disappeared') as NodeJS.ErrnoException; error.code = 'ENOENT'; throw error; }
      return nativeLinuxPhysicalFilesystem.lstat(path);
    } };
    const reader = await LinuxPhysicalAdmissionReader.create(context(root), sourceReader, fs);
    await expect(reader.inspectPath('refs/vanishing.md', true)).rejects.toThrow(/previously observed.*disappeared/i);
  });

  test('F15 rejects unsupported filesystem types and selects root/nested escaped mount points', async () => {
    const nfs = { ...nativeLinuxPhysicalFilesystem, statfsType: async () => 0x6969 };
    await expect(LinuxPhysicalAdmissionReader.create(context(root), sourceReader, nfs)).rejects.toThrow(/unsupported.*filesystem/i);
    const mountInfo = [
      '1 0 0:1 / / rw - rootfs rootfs rw',
      '2 1 0:2 / /workspace rw - btrfs /dev/test rw',
      '3 2 0:3 / /workspace/mount\\040point rw - nfs server:/x rw',
    ].join('\n');
    expect(selectMountIdentity('/tmp/file', mountInfo)).toContain(':0:1:/');
    expect(selectMountIdentity('/workspace/file', mountInfo)).toMatch(/^2:0:2:.*:\/workspace$/);
    expect(selectMountIdentity('/workspace/mount point/file', mountInfo)).toMatch(/^3:0:3:.*:\/workspace\/mount point$/);
  });

  test('physical observation feeds read-only admission and cannot authorize permanent mutation', async () => {
    const trusted = context(root);
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, sourceReader);
    const observed = await physical.observe(identity);
    const plan = createPlan(source, observed.repository);
    const store = new SafePersistenceStore(trusted.vaultIdentity, physical);
    const before = await readdir(join(root, 'refs'));
    const result = await store.execute(requestFor(plan));
    expect(result).toMatchObject({ status: 'admitted', mutation: 'disabled' });
    expect(await readdir(join(root, 'refs'))).toEqual(before);
  });

  test('controlled fixture create uses private journal/staging and verified no-replacement publication', async () => {
    const trusted = context(root);
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/smith2024.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('create');
    const process = { editableState: async () => 'closed' as const, process: async () => { throw new Error('create must not call Vault.process'); } };
    const admission = new SafePersistenceStore(trusted.vaultIdentity, physical);
    const store = new ControlledPersistenceStore(admission, physical, { vaultIdentity: trusted.vaultIdentity, process }, makeDeterministicFixturePayload);
    const result = await store.execute({ plan, source });
    if (result.status !== 'committed') throw new Error(result.message);
    expect(result).toMatchObject({ status: 'committed', mutation: 'completed', path: plan.destination });
    const noteContent = await readFile(join(root, plan.destination), 'utf8');
    expect(inspectNote({ path: plan.destination, kind: 'file', content: noteContent })).toMatchObject({ citekey: source.identity.citekey, uri: source.identity.uri, managed: true, managedMalformed: false });
    expect(await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'staging'))).toEqual([]);
    expect((await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery'))).length).toBeGreaterThan(1);
    const beforeNoop = await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery'));
    const noopFresh = await physical.observe(source.identity);
    const noopPlan = planImport({ source, repository: noopFresh.repository, existingAssetPaths: noopFresh.assets?.bytes, assetObservation: noopFresh.assets ? { complete: noopFresh.assets.complete, errors: noopFresh.assets.errors, unavailable: noopFresh.assets.unavailable, entries: noopFresh.assets.entries } : undefined, renderedDestination: plan.destination, now: '2030-03-04T05:06:07Z' });
    expect(noopPlan.action).toBe('noop');
    expect(await store.execute({ plan: noopPlan, source })).toMatchObject({ status: 'noop', mutation: 'disabled' });
    expect(await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery'))).toEqual(beforeNoop);
  });

  test('F18 rejects renderers that mutate admitted plan or source snapshots before any journal effect', async () => {
    const annotated = sourceFor('tximmutable', 'TXIMMUTABLE', [{ id: 'approved', text: 'trusted text' }]);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => annotated });
    const fresh = await physical.observe(annotated.identity);
    const plan = planImport({ source: annotated, repository: fresh.repository, renderedDestination: 'refs/tximmutable.md', now: '2030-03-04T05:06:07Z' });
    const renderers = [
      (renderPlan: ReconciliationPlan, renderSource: ReturnType<typeof sourceFor>, existing?: string) => { (renderPlan as { destination: string }).destination = 'refs/forged.md'; return makeDeterministicFixturePayload(renderPlan, renderSource, existing); },
      (renderPlan: ReconciliationPlan, renderSource: ReturnType<typeof sourceFor>, existing?: string) => { renderSource.attachments[0].annotations[0].text = 'mutated source'; return makeDeterministicFixturePayload(renderPlan, renderSource, existing); },
      (renderPlan: ReconciliationPlan, renderSource: ReturnType<typeof sourceFor>, existing?: string) => { const payload = makeDeterministicFixturePayload(renderPlan, renderSource, existing); payload.noteBytes[payload.noteBytes.length - 2] ^= 1; return payload; },
    ];
    for (const renderer of renderers) {
      const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, renderer as typeof makeDeterministicFixturePayload);
      expect(await store.execute({ plan, source: annotated })).toMatchObject({ status: 'refused', mutation: 'disabled' });
      await expect(readFile(join(root, plan.destination))).rejects.toThrow();
      expect(await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration'))).toEqual([]);
    }
  });

  test('F18 retained payload is privately authorized and generic coordinator callbacks cannot declare completion', async () => {
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'refs/txpayload-private.md', now: '2030-03-04T05:06:07Z' });
    const admission = new SafePersistenceStore(trusted.vaultIdentity, physical);
    const generic = await admission.executeControlled({ plan, source }, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, async () => undefined);
    expect(generic).toMatchObject({ status: 'admitted', mutation: 'disabled' });
    const producer = (renderPlan: ReconciliationPlan, renderSource: ReturnType<typeof sourceFor>, existing?: string) => {
      const retained = makeDeterministicFixturePayload(renderPlan, renderSource, existing);
      setTimeout(() => retained.noteBytes.fill(0), 0);
      return retained;
    };
    const store = new ControlledPersistenceStore(admission, physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, producer as typeof makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source })).toMatchObject({ status: 'committed', mutation: 'completed', path: plan.destination });
    const note = await readFile(join(root, plan.destination), 'utf8');
    expect(inspectNote({ path: plan.destination, kind: 'file', content: note })).toMatchObject({ citekey: source.identity.citekey, uri: source.identity.uri, managedMalformed: false });
  });

  test('F17 cancellation from the renderer stops before private storage or journal preparation', async () => {
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'refs/cancel-before-intent.md', now: '2030-03-04T05:06:07Z' });
    const controller = new AbortController();
    const producer = (renderPlan: ReconciliationPlan, renderSource: ReturnType<typeof sourceFor>, existing?: string) => { const prepared = makeDeterministicFixturePayload(renderPlan, renderSource, existing); controller.abort(); return prepared; };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, producer as typeof makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source }, controller.signal)).toMatchObject({ status: 'cancelled', mutation: 'disabled' });
    expect(await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration'))).toEqual([]);
    await expect(readFile(join(root, plan.destination))).rejects.toThrow();
  });

  test('F20 creates an authorized missing literature root and nested planned directories', async () => {
    const trusted = { ...context(root), literatureRoot: 'Library' };
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'Library/nested/tx-root.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('create');
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    const result = await store.execute({ plan, source });
    if (result.status !== 'committed') throw new Error(result.message);
    expect((await physical.inspectPath('Library', false))?.isDirectory()).toBe(true);
    expect((await physical.inspectPath('Library/nested', false))?.isDirectory()).toBe(true);
    const restarted = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const recoveryReport = await new NonDestructiveRecoveryService(restarted).inspect();
    expect(recoveryReport.operations).toContainEqual(expect.objectContaining({ classification: 'confirmed-complete', historyState: 'completed' }));
  });

  test('F20 directory substitution after authorized creation remains unresolved and blocks note publication', async () => {
    const trusted = { ...context(root), literatureRoot: 'Library' };
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'Library/nested/tx-substitute.md', now: '2030-03-04T05:06:07Z' });
    const authorize = physical.authorizeCreatedRepositoryRoot.bind(physical);
    physical.authorizeCreatedRepositoryRoot = async (path) => {
      const result = await authorize(path);
      if (path === 'Library') { await rename(join(root, 'Library'), join(root, 'Library-original')); await mkdir(join(root, 'Library')); }
      return result;
    };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source })).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    await expect(readFile(join(root, plan.destination))).rejects.toThrow();
  });

  test('F19 catches an exact preimage change after the final editor check and before process', async () => {
    const appendSource = sourceFor('txf19', 'TXF19', [{ id: 'old', text: 'old text' }, { id: 'new', text: 'new text' }]);
    const original = managedNote(appendSource, { id: 'old', text: 'old text' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    let editorChecks = 0; let processCalls = 0;
    const runtime = {
      editableState: async () => {
        editorChecks++;
        if (editorChecks === 3) await writeFile(join(root, plan.destination), `${original}\nexternal edit`);
        return 'closed' as const;
      },
      process: async () => { processCalls++; },
    };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: runtime }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source: appendSource })).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    expect(processCalls).toBe(0);
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(`${original}\nexternal edit`);
  });

  test('F21 shared journal contract rejects incomplete and malformed completion histories', () => {
    const id = '00000000-0000-4000-8000-000000000001'; const digest = createHash('sha256').update('note').digest('hex');
    const intent = createOperationJournalRecord(id, 0, 'intent', { planDigest: 'a'.repeat(64), sourceDigest: 'b'.repeat(64), sourceIdentity: { citekey: 'a', uri: 'zotero://a', itemKey: 'A' }, target: { path: 'refs/a.md', action: 'create', expected: 'absent', preimage: null, preimageDigest: null, planPreimageDigest: null, intended: 'note', intendedDigest: digest }, assets: [], directories: [], publicationSequence: ['refs/a.md'], privateStorage: { recovery: '/tmp/v/recovery', staging: '/tmp/v/staging' }, vaultAndStorageScope: { root: '/tmp/vault', rootDevice: '1', rootInode: '2', filesystemType: 1, mount: 'test', scopes: {} } }, null);
    expect(validateOperationJournalHistory(id, [intent])).toHaveLength(1); // Valid interrupted history remains inspectable.
    const incompleteComplete = createOperationJournalRecord(id, 1, 'complete', { note: 'refs/a.md', digest }, intent.recordDigest);
    expect(() => validateOperationJournalHistory(id, [intent, incompleteComplete])).toThrow(/completion|publication/i);
    const unknown = createOperationJournalRecord(id, 1, 'complete', { note: 'refs/a.md', digest }, intent.recordDigest);
    expect(() => validateOperationJournalHistory(id, [intent, { ...unknown, event: 'finished-ish' }])).toThrow(/malformed|digest/i);
  });

  test('F21 accepts a verified completed history on the next fresh per-item transaction', async () => {
    const trusted = context(root);
    await rm(join(root, '998-Media'), { recursive: true });
    const firstSource = sourceFor('txjournalfirst', 'TXJOURNAL1');
    const firstPhysical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => firstSource });
    const firstObservation = await firstPhysical.observe(firstSource.identity);
    const firstPlan = planImport({ source: firstSource, repository: firstObservation.repository, renderedDestination: 'refs/txjournalfirst.md', now: '2030-03-04T05:06:07Z' });
    const firstStore = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, firstPhysical), firstPhysical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect((await firstStore.execute({ plan: firstPlan, source: firstSource })).status).toBe('committed');

    const secondSource = sourceFor('txjournalsecond', 'TXJOURNAL2', [{ id: 'asset', text: 'second import creates the asset repository', asset: { sourcePath: null, bytes: new Uint8Array([91, 92, 93]), mimeType: 'image/png' } }]);
    const secondPhysical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => secondSource });
    const secondObservation = await secondPhysical.observe(secondSource.identity);
    const secondPlan = planImport({ source: secondSource, repository: secondObservation.repository, existingAssetPaths: secondObservation.assets?.bytes, assetObservation: secondObservation.assets ? { complete: secondObservation.assets.complete, errors: secondObservation.assets.errors, unavailable: secondObservation.assets.unavailable, entries: secondObservation.assets.entries } : undefined, renderedDestination: 'refs/txjournalsecond.md', now: '2030-03-04T05:06:07Z' });
    const secondStore = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, secondPhysical), secondPhysical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await secondStore.execute({ plan: secondPlan, source: secondSource })).toMatchObject({ status: 'committed', path: secondPlan.destination });

    const restarted = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => secondSource });
    const recovery = new NonDestructiveRecoveryService(restarted);
    const afterRepositoryCreation = await recovery.inspect();
    expect(afterRepositoryCreation.blocksManagedMutation).toBe(false);
    expect(afterRepositoryCreation.operations).toHaveLength(2);
    expect(afterRepositoryCreation.operations.every((operation) => operation.historyState === 'completed' && operation.classification === 'confirmed-complete')).toBe(true);

    const thirdSource = sourceFor('txjournalthird', 'TXJOURNAL3');
    const thirdPhysical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => thirdSource });
    const thirdObservation = await thirdPhysical.observe(thirdSource.identity);
    const thirdPlan = planImport({ source: thirdSource, repository: thirdObservation.repository, renderedDestination: 'refs/txjournalthird.md', now: '2030-03-04T05:06:07Z' });
    const thirdStore = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, thirdPhysical), thirdPhysical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await thirdStore.execute({ plan: thirdPlan, source: thirdSource })).toMatchObject({ status: 'committed', path: thirdPlan.destination });
    const afterThird = await new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => thirdSource })).inspect();
    expect(afterThird.blocksManagedMutation).toBe(false);
    expect(afterThird.operations).toHaveLength(3);
  });

  test('N4.3.4 inspection is read-only, classifies an interrupted append, and records explicit resolution', async () => {
    const appendSource = sourceFor('txrecoveryappend', 'TXRECAPP', [{ id: 'old', text: 'old text' }, { id: 'new', text: 'new text' }]);
    const original = managedNote(appendSource, { id: 'old', text: 'old text' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    const failingRuntime = { editableState: async () => 'closed' as const, process: async () => { throw new Error('synthetic failure before callback'); } };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: failingRuntime }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source: appendSource })).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    const recovery = new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource }));
    const privateRecovery = join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery');
    const before = await Promise.all((await readdir(privateRecovery)).map(async (name) => [name, await readFile(join(privateRecovery, name))] as const));
    const report = await recovery.inspect();
    expect(report.blocksManagedMutation).toBe(true);
    expect(report.operations).toContainEqual(expect.objectContaining({ classification: 'no-permanent-effects', historyState: 'unresolved', resolutionEligible: true }));
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(original);
    for (const [name, bytes] of before) expect(await readFile(join(privateRecovery, name))).toEqual(bytes);
    const operation = report.operations.find((entry) => entry.historyState === 'unresolved');
    if (!operation) throw new Error('Expected unresolved operation report');
    expect(await recovery.resolve({ operationId: operation.operationId, decision: 'acknowledge-observed-state', reportDigest: operation.reportDigest, rationale: 'The note remains at its exact recorded preimage.' })).toMatchObject({ status: 'resolved' });
    const afterResolution = await recovery.inspect();
    expect(afterResolution.blocksManagedMutation).toBe(false);
    expect(afterResolution.operations).toContainEqual(expect.objectContaining({ historyState: 'operator-resolved' }));
    const nextPhysical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const nextObservation = await nextPhysical.observe(appendSource.identity);
    const nextPlan = planImport({ source: appendSource, repository: nextObservation.repository, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    const nextStore = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, nextPhysical), nextPhysical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async (path, callback) => { const current = await readFile(join(root, path), 'utf8'); await writeFile(join(root, path), callback(current)); } } }, makeDeterministicFixturePayload);
    expect((await nextStore.execute({ plan: nextPlan, source: appendSource })).status).toBe('committed');
  });

  test('restart inspection preserves a later operator edit to a historically complete note', async () => {
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'refs/txrecoverycomplete.md', now: '2030-03-04T05:06:07Z' });
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect((await store.execute({ plan, source })).status).toBe('committed');
    await writeFile(join(root, plan.destination), `${await readFile(join(root, plan.destination), 'utf8')}\noperator edit after import`);
    const restarted = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const report = await new NonDestructiveRecoveryService(restarted).inspect();
    expect(report.blocksManagedMutation).toBe(false);
    expect(report.operations).toContainEqual(expect.objectContaining({ classification: 'confirmed-complete', historyState: 'completed' }));
  });

  test('F26 keeps historical recovery records when one directory observation is unavailable', async () => {
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'refs/f26-nested/note.md', now: '2030-03-04T05:06:07Z' });
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect((await store.execute({ plan, source })).status).toBe('committed');
    const restarted = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const originalInspect = restarted.inspectPath.bind(restarted);
    restarted.inspectPath = async (path, allowMissing, expectedLinks) => {
      if (path === 'refs/f26-nested') throw new Error('synthetic unsupported directory observation');
      return originalInspect(path, allowMissing, expectedLinks);
    };
    const report = await new NonDestructiveRecoveryService(restarted).inspect();
    expect(report.operations).toHaveLength(1);
    expect(report.operations[0]).toMatchObject({ historyState: 'completed', classification: 'confirmed-complete', observationComplete: false });
    expect(report.operations[0].directories).toContainEqual(expect.objectContaining({ path: 'refs/f26-nested', observed: 'unreadable' }));
    expect(report.operations[0].findings.join(' ')).toMatch(/Directory observation is incomplete/);
    expect(report.blocksManagedMutation).toBe(true);
  });

  test('N4.3.5 journal intent failure remains unresolved before publication and preserves append preimage', async () => {
    const appendSource = sourceFor('txwal-fault', 'TXWALFAULT', [{ id: 'old', text: 'operator text' }, { id: 'new', text: 'new text' }]);
    const original = managedNote(appendSource, { id: 'old', text: 'operator text' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    const internal = store as unknown as { appendEvent: (writer: unknown, event: string, payload: Record<string, unknown>, signal?: AbortSignal) => Promise<void> };
    const appendEvent = internal.appendEvent.bind(store);
    internal.appendEvent = async (writer, event, payload, signal) => {
      await appendEvent(writer, event, payload, signal);
      if (event === 'intent') throw new Error('synthetic journal preparation response failure after durable record');
    };
    const result = await store.execute({ plan, source: appendSource });
    expect(result).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(original);
    const report = await new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource })).inspect();
    expect(report.blocksManagedMutation).toBe(true);
    expect(report.operations).toContainEqual(expect.objectContaining({ historyState: 'interrupted', classification: 'no-permanent-effects', note: expect.objectContaining({ observed: 'original' }) }));
  });

  test('N4.3.5 private stage content mismatch preserves operator note and is diagnosed after restart', async () => {
    const bytes = new Uint8Array([101, 102, 103]);
    const appendSource = sourceFor('txstage-fault', 'TXSTAGEFAULT', [{ id: 'old', text: 'preserved text' }, { id: 'new', text: 'new asset', asset: { sourcePath: null, bytes, mimeType: 'image/png' } }]);
    const original = managedNote(appendSource, { id: 'old', text: 'preserved text' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    if (plan.action !== 'append') throw new Error('Expected an asset-bearing append plan');
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    const internal = store as unknown as { appendEvent: (writer: unknown, event: string, payload: Record<string, unknown>, signal?: AbortSignal) => Promise<void> };
    const appendEvent = internal.appendEvent.bind(store); let tampered = false;
    internal.appendEvent = async (writer, event, payload, signal) => {
      await appendEvent(writer, event, payload, signal);
      if (event === 'staged-asset' && !tampered) { tampered = true; await writeFile(String(payload.path), Buffer.from('tampered-stage')); }
    };
    expect(await store.execute({ plan, source: appendSource })).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(original);
    const report = await new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource })).inspect();
    expect(report.blocksManagedMutation).toBe(true);
    expect(report.operations).toContainEqual(expect.objectContaining({ historyState: 'unresolved', resolutionEligible: false, artifacts: [expect.objectContaining({ attributable: false, observed: 'present' })] }));
    await expect(readFile(join(root, plan.operations.assets[0].path))).rejects.toThrow();
  });

  test('N4.3.5 staging preparation record failure preserves attributable stage and blocks mutation', async () => {
    const bytes = new Uint8Array([111, 112, 113]);
    const appendSource = sourceFor('txstage-record-fault', 'TXSTAGERECORD', [{ id: 'old', text: 'operator-authored' }, { id: 'new', text: 'new asset', asset: { sourcePath: null, bytes, mimeType: 'image/png' } }]);
    const original = managedNote(appendSource, { id: 'old', text: 'operator-authored' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    if (plan.action !== 'append') throw new Error('Expected a plan with an authorized staging asset');
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    const internal = store as unknown as { appendEvent: (writer: unknown, event: string, payload: Record<string, unknown>, signal?: AbortSignal) => Promise<void> };
    const appendEvent = internal.appendEvent.bind(store);
    internal.appendEvent = async (writer, event, payload, signal) => { await appendEvent(writer, event, payload, signal); if (event === 'staged-asset') throw new Error('synthetic staging record response failure'); };
    expect(await store.execute({ plan, source: appendSource })).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(original);
    const report = await new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource })).inspect();
    expect(report.blocksManagedMutation).toBe(true);
    const operation = report.operations.find((entry) => entry.historyState === 'unresolved');
    expect(operation?.artifacts).toContainEqual(expect.objectContaining({ attributable: true, observed: 'present' }));
    expect(await readFile(join(root, plan.operations.assets[0].path)).catch(() => null)).toBeNull();
  });

  test('N4.3.5 completion record failure after permanent effects stays unresolved on restart', async () => {
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'refs/n43-complete-fault.md', now: '2030-03-04T05:06:07Z' });
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    const internal = store as unknown as { appendEvent: (writer: unknown, event: string, payload: Record<string, unknown>, signal?: AbortSignal) => Promise<void> };
    const appendEvent = internal.appendEvent.bind(store);
    internal.appendEvent = async (writer, event, payload, signal) => { if (event === 'complete') throw new Error('synthetic failure while recording completion'); await appendEvent(writer, event, payload, signal); };
    expect(await store.execute({ plan, source })).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    expect(await readFile(join(root, plan.destination), 'utf8')).toContain('citekey: "smith2024"');
    const report = await new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source })).inspect();
    expect(report.blocksManagedMutation).toBe(true);
    expect(report.operations).toContainEqual(expect.objectContaining({ historyState: 'unresolved', classification: 'intended-effects-observed', observationComplete: true }));
  });

  test('N4.3.5 operator-resolution record collision is preserved and blocks mutation', async () => {
    const appendSource = sourceFor('txresolve-fault', 'TXRESOLVEFAULT', [{ id: 'old', text: 'operator-owned' }, { id: 'new', text: 'new text' }]);
    const original = managedNote(appendSource, { id: 'old', text: 'operator-owned' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => { throw new Error('synthetic append failure'); } } }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source: appendSource })).toMatchObject({ status: 'unresolved' });
    const restartedPhysical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const recovery = new NonDestructiveRecoveryService(restartedPhysical); const report = await recovery.inspect();
    const operation = report.operations.find((entry) => entry.historyState === 'unresolved');
    if (!operation) throw new Error('Expected an unresolved operation before resolution recording');
    const originalInspect = restartedPhysical.inspectPath.bind(restartedPhysical); let recoveryChecks = 0;
    restartedPhysical.inspectPath = async (path, allowMissing, expectedLinks) => {
      const result = await originalInspect(path, allowMissing, expectedLinks);
      if (path === restartedPhysical.getPrivateStorageRelativePath('recovery') && allowMissing === false && ++recoveryChecks === 2) {
        const records = await readdir(restartedPhysical.getPrivateStoragePath('recovery'));
        const sequence = records.filter((name) => name.startsWith(`${operation.operationId}.`)).length;
        await writeFile(join(restartedPhysical.getPrivateStoragePath('recovery'), `${operation.operationId}.${sequence.toString().padStart(6, '0')}.json`), 'operator-resolution collision', { flag: 'wx', mode: 0o600 });
      }
      return result;
    };
    await expect(recovery.resolve({ operationId: operation.operationId, decision: 'acknowledge-observed-state', reportDigest: operation.reportDigest, rationale: 'Record this explicit final resolution.' })).rejects.toThrow();
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(original);
    const afterRestart = await new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource })).inspect();
    expect(afterRestart.blocksManagedMutation).toBe(true);
    expect(afterRestart.operations.some((entry) => entry.operationId === operation.operationId && entry.historyState === 'invalid')).toBe(true);
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(original);
  });

  test('private stage retirement requires operation identity and a fresh matching diagnosis', async () => {
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'refs/txstageinterrupted.md', now: '2030-03-04T05:06:07Z' });
    const originalInspect = physical.inspectPath.bind(physical); let stageObserved = false;
    physical.inspectPath = async (path, allowMissing, expectedLinks) => {
      const value = await originalInspect(path, allowMissing, expectedLinks);
      if (path.includes('.note.stage') && value?.isFile()) stageObserved = true;
      if (stageObserved && path === plan.destination) throw new Error('synthetic interruption before publication');
      return value;
    };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source })).toMatchObject({ status: 'unresolved' });
    const recovery = new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source }));
    const report = await recovery.inspect(); const operation = report.operations.find((entry) => entry.historyState === 'unresolved');
    if (!operation) throw new Error('Expected interrupted staged operation');
    const artifact = operation.artifacts.find((entry) => entry.attributable);
    if (!artifact) throw new Error('Expected operation-owned private stage evidence');
    const stale = await recovery.resolve({ operationId: operation.operationId, decision: 'retire-proven-private-stage', reportDigest: '0'.repeat(64), rationale: 'This request deliberately uses stale evidence.', artifactPath: artifact.path });
    expect(stale.status).toBe('refused');
    const resolved = await recovery.resolve({ operationId: operation.operationId, decision: 'retire-proven-private-stage', reportDigest: operation.reportDigest, rationale: 'Retire only the verified operation-owned private stage.', artifactPath: artifact.path });
    expect(resolved.status).toBe('resolved');
    expect(await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'staging'))).toEqual([]);
    await expect(readFile(join(root, plan.destination))).rejects.toThrow();
  });

  test('empty private bootstrap residue is inspected without creation or mutation', async () => {
    const trusted = context(root); const privateRoot = join(root, '.obsidian', 'plugins', 'zotero-integration');
    await mkdir(join(privateRoot, 'recovery'), { mode: 0o700 }); await mkdir(join(privateRoot, 'staging'), { mode: 0o700 });
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const before = await readdir(privateRoot);
    const report = await new NonDestructiveRecoveryService(physical).inspect();
    expect(report).toMatchObject({ operations: [], artifacts: [], blocksManagedMutation: false });
    expect(await readdir(privateRoot)).toEqual(before);
    expect(await readdir(join(privateRoot, 'recovery'))).toEqual([]);
    expect(await readdir(join(privateRoot, 'staging'))).toEqual([]);
  });

  test('restart classifies an intent-only history as interrupted and preserves malformed evidence', async () => {
    const trusted = context(root); const privateRoot = join(root, '.obsidian', 'plugins', 'zotero-integration');
    const recoveryRoot = join(privateRoot, 'recovery'); await mkdir(recoveryRoot, { mode: 0o700 });
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const opId = '00000000-0000-4000-8000-000000000010'; const intended = 'future exact note';
    const noteDigest = createHash('sha256').update(intended).digest('hex'); const scope = await physical.trustedScopeEvidence();
    const intent = createOperationJournalRecord(opId, 0, 'intent', { planDigest: 'a'.repeat(64), sourceDigest: 'b'.repeat(64), sourceIdentity: source.identity, vaultAndStorageScope: scope, target: { path: 'refs/future.md', action: 'create', expected: 'absent', preimage: null, preimageDigest: null, intended, intendedDigest: noteDigest, planPreimageDigest: null }, assets: [], directories: [], publicationSequence: ['refs/future.md'], privateStorage: { recovery: join(privateRoot, 'recovery'), staging: join(privateRoot, 'staging') } }, null);
    await writeFile(join(recoveryRoot, `${opId}.000000.json`), `${JSON.stringify(intent)}\n`, { mode: 0o600 });
    const restarted = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const recovery = new NonDestructiveRecoveryService(restarted); const report = await recovery.inspect();
    expect(report.operations).toContainEqual(expect.objectContaining({ operationId: opId, historyState: 'interrupted', classification: 'no-permanent-effects', resolutionEligible: true }));
    expect(report.blocksManagedMutation).toBe(true);
    const badId = '00000000-0000-4000-8000-000000000011';
    await writeFile(join(recoveryRoot, `${badId}.000000.json`), `${JSON.stringify({ ...intent, operationId: badId, schemaVersion: 1 })}\n`, { mode: 0o600 });
    const malformed = await recovery.inspect();
    expect(malformed.operations).toContainEqual(expect.objectContaining({ operationId: badId, classification: 'invalid-or-unsupported', resolutionEligible: false }));
    expect(malformed.blocksManagedMutation).toBe(true);
  });

  test('restart distinguishes append postimage and later divergent operator content', async () => {
    const appendSource = sourceFor('txrecoverypost', 'TXRECPOST', [{ id: 'old', text: 'old text' }, { id: 'new', text: 'new text' }]);
    const original = managedNote(appendSource, { id: 'old', text: 'old text' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    const runtime = { editableState: async () => 'closed' as const, process: async (path: string, callback: (content: string) => string) => { const file = join(root, path); await writeFile(file, callback(await readFile(file, 'utf8'))); throw new Error('synthetic post-effect error'); } };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: runtime }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source: appendSource })).toMatchObject({ status: 'unresolved' });
    const restarted = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const recovery = new NonDestructiveRecoveryService(restarted); const postimage = await recovery.inspect();
    expect(postimage.operations).toContainEqual(expect.objectContaining({ classification: 'intended-effects-observed', historyState: 'unresolved', note: expect.objectContaining({ observed: 'intended' }) }));
    const changed = `${await readFile(join(root, plan.destination), 'utf8')}\nnew operator text`;
    await writeFile(join(root, plan.destination), changed);
    const originalReport = postimage.operations.find((entry) => entry.historyState === 'unresolved');
    if (!originalReport) throw new Error('Expected the diagnosed append report');
    expect(await recovery.resolve({ operationId: originalReport.operationId, decision: 'acknowledge-observed-state', reportDigest: originalReport.reportDigest, rationale: 'This evidence is now stale after an external note change.' })).toMatchObject({ status: 'refused' });
    const divergent = await recovery.inspect();
    expect(divergent.operations).toContainEqual(expect.objectContaining({ classification: 'divergent', note: expect.objectContaining({ observed: 'divergent' }) }));
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(changed);
  });

  test('recovery inspection waits on the same vault coordinator as persistence', async () => {
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const recovery = new NonDestructiveRecoveryService(physical); const entered = deferred<void>(); const release = deferred<void>(); let inspectionSettled = false;
    const predecessor = coordinatorForVault(trusted.vaultIdentity).run(async () => { entered.resolve(); await release.promise; return 'held'; });
    await entered.promise;
    const inspection = recovery.inspect().then((report) => { inspectionSettled = true; return report; });
    await Promise.resolve();
    expect(inspectionSettled).toBe(false);
    release.resolve();
    await predecessor;
    expect((await inspection).blocksManagedMutation).toBe(false);
  });

  test('a published asset with an unpublished intended note is classified as partial', async () => {
    const bytes = new Uint8Array([45, 46, 47]);
    const assetSource = sourceFor('txrecoveryasset', 'TXRECASSET', [{ id: 'img', text: 'asset note', asset: { sourcePath: null, bytes, mimeType: 'image/png' } }]);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => assetSource });
    const fresh = await physical.observe(assetSource.identity);
    const plan = planImport({ source: assetSource, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/txrecoveryasset.md', now: '2030-03-04T05:06:07Z' });
    if (plan.action !== 'create') throw new Error('Expected create plan');
    const assetPath = plan.operations.assets[0].path; const inspect = physical.inspectPath.bind(physical); let assetLinked = false;
    physical.inspectPath = async (path, allowMissing, expectedLinks) => {
      const result = await inspect(path, allowMissing, expectedLinks);
      if (path === assetPath && expectedLinks === 2 && result?.isFile()) assetLinked = true;
      if (assetLinked && path === plan.destination && allowMissing) throw new Error('synthetic interruption before note publication');
      return result;
    };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source: assetSource })).toMatchObject({ status: 'unresolved' });
    const recovery = new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => assetSource }));
    const report = await recovery.inspect();
    expect(report.operations).toContainEqual(expect.objectContaining({ classification: 'partially-completed', note: expect.objectContaining({ observed: 'absent' }), assets: [expect.objectContaining({ observed: 'matching-digest' })] }));
    expect(Array.from(await readFile(join(root, assetPath)))).toEqual(Array.from(bytes));
    await expect(readFile(join(root, plan.destination))).rejects.toThrow();
  });

  test('restart recognizes and explicitly retires only the private link after interrupted no-replacement publication', async () => {
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'refs/txlinkedstage.md', now: '2030-03-04T05:06:07Z' });
    const inspect = physical.inspectPath.bind(physical); let failAfterLink = true;
    physical.inspectPath = async (path, allowMissing, expectedLinks) => {
      const result = await inspect(path, allowMissing, expectedLinks);
      if (failAfterLink && path === plan.destination && expectedLinks === 2 && result?.isFile()) { failAfterLink = false; throw new Error('synthetic interruption after no-replacement link'); }
      return result;
    };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source })).toMatchObject({ status: 'unresolved' });
    const restartedPhysical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    expect((await restartedPhysical.inspectPath(plan.destination, false, 2))?.nlinkToken).toBe('2');
    const recovery = new NonDestructiveRecoveryService(restartedPhysical);
    const report = await recovery.inspect(); const operation = report.operations.find((entry) => entry.historyState === 'unresolved');
    if (!operation) throw new Error('Expected a publication-interrupted operation');
    expect(operation.classification).toBe('intended-effects-observed');
    const linkedStage = operation.artifacts.find((artifact) => artifact.attributable && artifact.linkCount === 2);
    if (!linkedStage) throw new Error('Expected a proven temporary two-link staging artifact');
    expect(await recovery.resolve({ operationId: operation.operationId, decision: 'retire-proven-private-stage', reportDigest: operation.reportDigest, rationale: 'The published link and private stage have matching recorded identity.', artifactPath: linkedStage.path })).toMatchObject({ status: 'resolved' });
    expect((await readFile(join(root, plan.destination), 'utf8')).length).toBeGreaterThan(0);
    expect(await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'staging'))).toEqual([]);
    const afterRetirement = await recovery.inspect();
    const outstanding = afterRetirement.operations.find((entry) => entry.operationId === operation.operationId);
    if (!outstanding) throw new Error('Expected retirement to preserve the outstanding operation history');
    expect(outstanding.historyState).toBe('interrupted');
    expect(await recovery.resolve({ operationId: operation.operationId, decision: 'acknowledge-observed-state', reportDigest: outstanding.reportDigest, rationale: 'The permanent note is observed and the private link is retired.' })).toMatchObject({ status: 'resolved' });
  });

  test('F22 separates observed intended effects from historical completion and F23/F24 recover multiple stages across interruption', async () => {
    const firstBytes = new Uint8Array([17, 18, 19]); const secondBytes = new Uint8Array([27, 28, 29]);
    const multiSource = sourceFor('txmultiartifact', 'TXMULTI', [
      { id: 'first', text: 'first asset', asset: { sourcePath: null, bytes: firstBytes, mimeType: 'image/png' } },
      { id: 'second', text: 'second asset', asset: { sourcePath: null, bytes: secondBytes, mimeType: 'image/png' } },
    ]);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => multiSource });
    const fresh = await physical.observe(multiSource.identity);
    const plan = planImport({ source: multiSource, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/txmultiartifact.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('create');
    if (plan.action !== 'create') throw new Error('Expected a create plan containing both assets');
    const stageRoot = join(root, '.obsidian', 'plugins', 'zotero-integration', 'staging'); let interrupted = false;
    const inspect = physical.inspectPath.bind(physical);
    physical.inspectPath = async (path, allowMissing, expectedLinks) => {
      if (!interrupted && plan.operations.assets.some((asset) => asset.path === path) && (await readdir(stageRoot).catch(() => [])).length >= 2) { interrupted = true; throw new Error('synthetic stop after staging both assets'); }
      return inspect(path, allowMissing, expectedLinks);
    };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source: multiSource })).toMatchObject({ status: 'unresolved' });
    const recovery = new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => multiSource }));
    let report = await recovery.inspect(); let operation = report.operations.find((entry) => entry.historyState === 'unresolved');
    if (!operation) throw new Error('Expected interrupted multi-artifact history');
    expect(operation.classification).toBe('partially-completed');
    expect(operation.artifacts.filter((artifact) => artifact.attributable && artifact.observed === 'present')).toHaveLength(3);
    const firstArtifact = operation.artifacts.find((artifact) => artifact.attributable && artifact.observed === 'present');
    if (!firstArtifact) throw new Error('Expected first private staging artifact');
    const staleDiagnosis = operation.reportDigest;
    const originalSync = recovery['syncDir'].bind(recovery); let stopAfterUnlink = true;
    recovery['syncDir'] = async (path) => { if (stopAfterUnlink) { stopAfterUnlink = false; throw new Error('synthetic interruption after private unlink'); } return originalSync(path); };
    await expect(recovery.resolve({ operationId: operation.operationId, decision: 'retire-proven-private-stage', reportDigest: operation.reportDigest, rationale: 'Retire this individually verified private artifact.', artifactPath: firstArtifact.path })).rejects.toThrow('synthetic interruption');
    const restarted = new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => multiSource }));
    report = await restarted.inspect(); operation = report.operations.find((entry) => entry.operationId === operation?.operationId);
    if (!operation) throw new Error('Expected history after interrupted recovery action');
    expect(await restarted.resolve({ operationId: operation.operationId, decision: 'retire-proven-private-stage', reportDigest: staleDiagnosis, rationale: 'This prior diagnosis must be rejected after stage state changed.', artifactPath: firstArtifact.path })).toMatchObject({ status: 'refused' });
    const absentArtifact = operation.artifacts.find((artifact) => artifact.path === firstArtifact.path);
    expect(absentArtifact).toMatchObject({ observed: 'absent', attributable: true });
    expect(await restarted.resolve({ operationId: operation.operationId, decision: 'retire-proven-private-stage', reportDigest: operation.reportDigest, rationale: 'Finish the previously authorized private retirement.', artifactPath: firstArtifact.path })).toMatchObject({ status: 'resolved' });
    report = await restarted.inspect(); operation = report.operations.find((entry) => entry.operationId === operation?.operationId);
    if (!operation) throw new Error('Expected operation after first artifact retirement');
    let retiredCount = 1;
    for (;;) {
      const nextArtifact = operation.artifacts.find((artifact) => artifact.attributable && artifact.observed === 'present');
      if (!nextArtifact) break;
      expect(await restarted.resolve({ operationId: operation.operationId, decision: 'retire-proven-private-stage', reportDigest: operation.reportDigest, rationale: `Retire individually verified private artifact ${retiredCount + 1}.`, artifactPath: nextArtifact.path })).toMatchObject({ status: 'resolved' });
      retiredCount++;
      report = await restarted.inspect(); operation = report.operations.find((entry) => entry.operationId === operation?.operationId);
      if (!operation) throw new Error('Expected operation after a private artifact decision');
    }
    expect(retiredCount).toBe(3);
    expect(operation.operatorResolutions).toHaveLength(0);
    expect(operation.artifacts.every((artifact) => artifact.observed === 'absent')).toBe(true);
    expect(operation.classification).toBe('partially-completed');
    const historyNames = await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery'));
    const operationHistory = await Promise.all(historyNames.filter((name) => name.startsWith(`${operation?.operationId}.`)).map(async (name) => JSON.parse(await readFile(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery', name), 'utf8')) as { event: string }));
    expect(operationHistory.filter((record) => record.event === 'operator-artifact-retirement')).toHaveLength(3);
    expect(await restarted.resolve({ operationId: operation.operationId, decision: 'acknowledge-observed-state', reportDigest: operation.reportDigest, rationale: 'All private artifacts are retired; the recorded directory transition is preserved.' })).toMatchObject({ status: 'resolved' });
    const final = await restarted.inspect();
    const resolved = final.operations.find((entry) => entry.operationId === operation?.operationId);
    expect(resolved?.historyState).toBe('operator-resolved');
    expect(resolved?.operatorResolutions).toHaveLength(1);
    expect(final.blocksManagedMutation).toBe(false);
  }, 30000);

  test('controlled create publishes assets before note and binds bytes to source identity', async () => {
    const assetBytes = new Uint8Array([11, 12, 13, 255]);
    const assetSource = sourceFor('txasset2024', 'TXASSET', [{ id: 'img', text: 'image annotation', asset: { sourcePath: null, bytes: assetBytes, mimeType: 'image/png' } }]);
    const trusted = context(root);
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => assetSource });
    const fresh = await physical.observe(assetSource.identity);
    const plan = planImport({ source: assetSource, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/txasset2024.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('create');
    if (plan.action !== 'create') throw new Error('Expected create plan');
    const runtime = { editableState: async () => 'closed' as const, process: async () => { throw new Error('not an append'); } };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: runtime }, makeDeterministicFixturePayload);
    const result = await store.execute({ plan, source: assetSource });
    if (result.status !== 'committed') throw new Error(result.message);
    expect(result.status).toBe('committed');
    const assetPath = plan.operations.assets[0].path;
    expect(Array.from(await readFile(join(root, assetPath)))).toEqual(Array.from(assetBytes));
    expect(await readFile(join(root, plan.destination), 'utf8')).toContain(plan.assets[0].permanentLink as string);
    const events = await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery'));
    const records = await Promise.all(events.map(async (file) => JSON.parse(await readFile(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery', file), 'utf8')) as { event: string; payload: Record<string, unknown> }));
    const publication = records.filter((record) => record.event === 'published').map((record) => record.payload.destination);
    expect(publication).toEqual([assetPath, plan.destination]);
  });

  test('controlled reuse verifies asset bytes and leaves its object unchanged', async () => {
    const assetBytes = new Uint8Array([2, 4, 6]);
    const assetSource = sourceFor('txreuse2024', 'TXREUSE', [{ id: 'img', text: 'existing image', asset: { sourcePath: null, bytes: assetBytes, mimeType: 'image/png' } }]);
    const emptyAssets = { complete: true, errors: [] as string[], unavailable: [] as string[], entries: [] as RepositorySnapshot['entries'], bytes: {} as Record<string, Uint8Array> };
    const initial = createPlan(assetSource, repository(), emptyAssets);
    if (initial.action !== 'create') throw new Error('Expected initial asset create plan');
    const assetPath = initial.operations.assets[0].path; const absoluteAsset = join(root, assetPath);
    await mkdir(dirname(absoluteAsset), { recursive: true }); await writeFile(absoluteAsset, assetBytes);
    const before = await (await import('fs/promises')).stat(absoluteAsset);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => assetSource });
    const fresh = await physical.observe(assetSource.identity);
    const plan = planImport({ source: assetSource, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/txreuse2024.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('create');
    if (plan.action !== 'create') throw new Error('Expected create plan');
    expect(plan.operations.assets[0].operation).toBe('reuse');
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect((await store.execute({ plan, source: assetSource })).status).toBe('committed');
    const after = await (await import('fs/promises')).stat(absoluteAsset);
    expect(after.ino).toBe(before.ino); expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  test('controlled append inserts only one authorized session and preserves the exact operator preimage', async () => {
    const appendSource = sourceFor('txappend2024', 'TXAPPEND', [{ id: 'old', text: 'old text' }, { id: 'new', text: 'new text' }]);
    const original = managedNote(appendSource, { id: 'old', text: 'old text' });
    await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root);
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('append');
    const duringTransaction = new AbortController();
    const runtimeProcess = {
      editableState: async () => 'closed' as const,
      // Simulate cancellation after the consequential callback has begun. The
      // operation must finish its verification and journal completion.
      process: async (path: string, callback: (current: string) => string) => {
        const file = join(root, path); const current = await readFile(file, 'utf8'); const intended = callback(current); await writeFile(file, intended, 'utf8'); duringTransaction.abort();
      },
    };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: runtimeProcess }, makeDeterministicFixturePayload);
    const result = await store.execute({ plan, source: appendSource }, duringTransaction.signal);
    if (result.status !== 'committed') throw new Error(result.message);
    const updated = await readFile(join(root, plan.destination), 'utf8');
    expect(updated.startsWith(original.slice(0, inspectNote({ path: plan.destination, kind: 'file', content: original }).annotationInsertionOffset as number))).toBe(true);
    expect(updated).toContain('keep');
    expect(inspectNote({ path: plan.destination, kind: 'file', content: updated }).annotations.size).toBe(2);
    expect(inspectNote({ path: plan.destination, kind: 'file', content: updated }).importSessions).toHaveLength(2);
  });

  test('same-vault coordinator remains owned across append persistence and stale successor refusal', async () => {
    const appendSource = sourceFor('txserial2024', 'TXSERIAL', [{ id: 'old', text: 'old text' }, { id: 'new', text: 'new text' }]);
    const original = managedNote(appendSource, { id: 'old', text: 'old text' }); await writeFile(join(root, 'refs', 'serial.md'), original);
    let observations = 0; const enteredProcess = deferred<void>(); const resumeProcess = deferred<void>();
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => { observations++; return appendSource; } });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, renderedDestination: 'refs/serial.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('append');
    const runtime = {
      editableState: async () => 'closed' as const,
      process: async (path: string, callback: (current: string) => string) => {
        enteredProcess.resolve(); await resumeProcess.promise;
        const file = join(root, path); const current = await readFile(file, 'utf8'); await writeFile(file, callback(current), 'utf8');
      },
    };
    const admissionA = new SafePersistenceStore(trusted.vaultIdentity, physical); const admissionB = new SafePersistenceStore(trusted.vaultIdentity, physical);
    const first = new ControlledPersistenceStore(admissionA, physical, { vaultIdentity: trusted.vaultIdentity, process: runtime }, makeDeterministicFixturePayload);
    const second = new ControlledPersistenceStore(admissionB, physical, { vaultIdentity: trusted.vaultIdentity, process: runtime }, makeDeterministicFixturePayload);
    const operation1 = first.execute({ plan, source: appendSource }); await enteredProcess.promise;
    const operation2 = second.execute({ plan, source: appendSource });
    expect(observations).toBe(2); // planning observation plus operation one; successor is still queued
    resumeProcess.resolve();
    expect((await operation1).status).toBe('committed');
    expect((await operation2).status).toBe('refused'); // old append plan is stale; caller must replan
    expect(observations).toBe(3);
  });

  test('asset publication precedes a later append refusal and preserves the note', async () => {
    const bytes = new Uint8Array([7, 8, 9]);
    const appendSource = sourceFor('txappendasset', 'TXAPPENDA', [{ id: 'old', text: 'old text' }, { id: 'new', text: 'new asset', asset: { sourcePath: null, bytes, mimeType: 'image/png' } }]);
    const original = managedNote(appendSource, { id: 'old', text: 'old text' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    expect(plan.action).toBe('append');
    if (plan.action !== 'append') throw new Error('Expected append plan');
    let editorChecks = 0;
    const runtime = { editableState: async () => (++editorChecks === 1 ? 'closed' as const : 'open-editable' as const), process: async () => { throw new Error('editable target should refuse before process'); } };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: runtime }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source: appendSource })).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    expect(await readFile(join(root, plan.destination), 'utf8')).toBe(original);
    expect(Array.from(await readFile(join(root, plan.operations.assets[0].path)))).toEqual(Array.from(bytes));
    const report = await new NonDestructiveRecoveryService(await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource })).inspect();
    expect(report.blocksManagedMutation).toBe(true);
    expect(report.operations).toContainEqual(expect.objectContaining({ historyState: 'unresolved', classification: 'partially-completed', note: expect.objectContaining({ observed: 'original' }), assets: [expect.objectContaining({ observed: 'matching-digest' })] }));
  });

  test('asset destination collision during admission prevents note publication', async () => {
    const bytes = new Uint8Array([21, 22, 23]);
    const assetSource = sourceFor('txcollisionasset', 'TXCOLLIDE', [{ id: 'img', text: 'image', asset: { sourcePath: null, bytes, mimeType: 'image/png' } }]);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => assetSource });
    const planObservation = await physical.observe(assetSource.identity);
    const initialPlan = planImport({ source: assetSource, repository: planObservation.repository, existingAssetPaths: planObservation.assets?.bytes, assetObservation: planObservation.assets ? { complete: planObservation.assets.complete, errors: planObservation.assets.errors, unavailable: planObservation.assets.unavailable, entries: planObservation.assets.entries } : undefined, renderedDestination: 'refs/txcollisionasset.md', now: '2030-03-04T05:06:07Z' });
    if (initialPlan.action !== 'create') throw new Error('Expected asset create plan');
    const destination = initialPlan.operations.assets[0].path;
    await mkdir(dirname(join(root, destination)), { recursive: true });
    const originalValidate = physical.validatePlans.bind(physical);
    physical.validatePlans = async (plans, signal) => { await originalValidate(plans, signal); await writeFile(join(root, destination), 'external collision'); };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan: initialPlan, source: assetSource })).toMatchObject({ status: 'refused', mutation: 'disabled' });
    await expect(readFile(join(root, destination), 'utf8')).rejects.toThrow();
    await expect(readFile(join(root, initialPlan.destination))).rejects.toThrow();
  });

  test('append postcondition failure preserves the later external edit and records unresolved state', async () => {
    const appendSource = sourceFor('txpostfail', 'TXPOSTFAIL', [{ id: 'old', text: 'old text' }, { id: 'new', text: 'new text' }]);
    const original = managedNote(appendSource, { id: 'old', text: 'old text' }); await writeFile(join(root, 'refs', 'existing.md'), original);
    const trusted = context(root); const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => appendSource });
    const fresh = await physical.observe(appendSource.identity);
    const plan = planImport({ source: appendSource, repository: fresh.repository, renderedDestination: 'refs/unused.md', now: '2030-03-04T05:06:07Z' });
    const runtime = {
      editableState: async () => 'closed' as const,
      process: async (path: string, callback: (current: string) => string) => {
        const file = join(root, path); const current = await readFile(file, 'utf8'); await writeFile(file, callback(current), 'utf8'); await writeFile(file, `${await readFile(file, 'utf8')}\nexternal concurrent edit`, 'utf8');
      },
    };
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: runtime }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source: appendSource })).toMatchObject({ status: 'unresolved', mutation: 'unresolved' });
    expect(await readFile(join(root, plan.destination), 'utf8')).toContain('external concurrent edit');
  });

  test('unauthorized note images and unresolved journal records block without permanent writes', async () => {
    const trusted = context(root);
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, existingAssetPaths: fresh.assets?.bytes, assetObservation: fresh.assets ? { complete: fresh.assets.complete, errors: fresh.assets.errors, unavailable: fresh.assets.unavailable, entries: fresh.assets.entries } : undefined, renderedDestination: 'refs/smith2024.md', now: '2030-03-04T05:06:07Z' });
    const admission = new SafePersistenceStore(trusted.vaultIdentity, physical);
    const forged = new ControlledPersistenceStore(admission, physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, () => ({ noteBytes: new TextEncoder().encode('---\ncitekey: forged\nURI: forged\n---\n'), assets: [] }));
    expect(await forged.execute({ plan, source })).toMatchObject({ status: 'refused', mutation: 'disabled' });
    expect(await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration'))).toEqual([]);
    await mkdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery'), { mode: 0o700 });
    await mkdir(join(root, '.obsidian', 'plugins', 'zotero-integration', 'staging'), { mode: 0o700 });
    const unresolvedId = '00000000-0000-4000-8000-000000000000';
    await writeFile(join(root, '.obsidian', 'plugins', 'zotero-integration', 'recovery', `${unresolvedId}.000000.json`), JSON.stringify({ schemaVersion: 1, operationId: unresolvedId, sequence: 0, event: 'intent', timestamp: new Date().toISOString(), payload: {} }), { mode: 0o600 });
    const physicalWithUnresolved = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const blockedAdmission = new SafePersistenceStore(trusted.vaultIdentity, physicalWithUnresolved);
    const blocked = new ControlledPersistenceStore(blockedAdmission, physicalWithUnresolved, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await blocked.execute({ plan, source })).toMatchObject({ status: 'refused', mutation: 'disabled' });
    await expect(readFile(join(root, plan.destination))).rejects.toThrow();
  });

  test('F17 cancellation after physical validation prevents journal and transaction start', async () => {
    const trusted = context(root); const controller = new AbortController();
    const physical = await LinuxPhysicalAdmissionReader.create(trusted, { observe: async () => source });
    const originalValidate = physical.validatePlans.bind(physical);
    physical.validatePlans = async (plans, signal) => { await originalValidate(plans, signal); controller.abort(); };
    const fresh = await physical.observe(source.identity);
    const plan = planImport({ source, repository: fresh.repository, renderedDestination: 'refs/smith2024.md', now: '2030-03-04T05:06:07Z' });
    const store = new ControlledPersistenceStore(new SafePersistenceStore(trusted.vaultIdentity, physical), physical, { vaultIdentity: trusted.vaultIdentity, process: { editableState: async () => 'closed', process: async () => undefined } }, makeDeterministicFixturePayload);
    expect(await store.execute({ plan, source }, controller.signal)).toMatchObject({ status: 'cancelled', mutation: 'disabled' });
    expect(await readdir(join(root, '.obsidian', 'plugins', 'zotero-integration'))).toEqual([]);
    await expect(readFile(join(root, plan.destination))).rejects.toThrow();
  });
});
