jest.mock('obsidian', () => ({ moment: require('moment') }), { virtual: true });

import { findBatchDestinationCollisions, fingerprintMarker, inspectNote, normalizeSource, planBatch, planImport, resolveIdentity, validateDestination } from '../engine';
import { discoverAssetBytes, discoverRepository } from '../discovery';
import { resolveDestination } from '../destination';
import { template as contentTemplate } from '../../bbt/template.env';
import { ReconciliationPlan } from '../types';

const preconditionsOf = (plan: ReconciliationPlan) => 'preconditions' in plan ? plan.preconditions : [];
const sessionTimeOf = (plan: ReconciliationPlan) => 'sessionTime' in plan ? plan.sessionTime : null;

function source(overrides: Record<string, unknown> = {}) {
  return normalizeSource({
    identity: { citekey: 'smith2020', uri: 'http://zotero.org/users/1/items/ABC', itemKey: 'ABC' },
    bibliographic: { title: 'A precise title', bibliography: 'Smith. A precise title.' },
    importedNotes: '',
    retrieval: 'complete',
    attachments: [{ key: 'ATT', label: 'Main PDF', retrieval: 'complete', annotations: [{ attachmentKey: 'ATT', id: 'a1', text: 'line one\nline two', comment: 'note\ncontinued', pageIndex: 0, pageLabel: 'iv' }] }],
    ...overrides,
  });
}

function note(content: string, path = 'refs/note.md') {
  return { path, kind: 'file' as const, content };
}

function repo(entries: Array<{ path: string; kind: 'file' | 'directory'; content?: string }>) { return { root: 'refs', entries, observation: { complete: true, errors: [] as string[], unavailable: [] as string[] }, symlinkSafety: 'unverified' as const }; }

function managed(identity = 'ATT::a1', body = 'line one\nline two') {
  const revision = fingerprintMarker({ attachmentKey: 'ATT', id: 'a1', text: body, comment: 'note\ncontinued', pageIndex: 0, pageLabel: 'iv' });
  return `---\ntitle: A precise title\ncitekey: smith2020\nURI: http://zotero.org/users/1/items/ABC\ndate_modified: 2020-01-01\n---\n## Bibliographic\nSmith. A precise title.\n### Imported Zotero Notes\n\n### Operator Commentary\nPersonal commentary\n## Highlights and Annotations\n<!-- JoelOS Zotero managed annotations: v1 -->\n%% begin annotations %%\n<!-- JoelOS annotation session: old-session -->\n### 2020-01-01 — 10:00\n<!-- Zotero annotation identity: ${identity} -->\n<!-- JoelOS annotation source:start -->${revision}\n${body}<!-- JoelOS annotation source:end -->\n<!-- JoelOS operator commentary:start -->\nkeep me\n<!-- JoelOS operator commentary:end -->\n%% end annotations %%\n## Operator Commentary\nuntouched\n`;
}

describe('native import reconciliation core', () => {
  test('F16 recognizes an initial BOM for exact identity without changing byte-bound note content', () => {
    const bomNote = `\uFEFF${managed()}`;
    expect(inspectNote(note(bomNote)).citekey).toBe('smith2020');
    expect(inspectNote(note(bomNote)).uri).toBe('http://zotero.org/users/1/items/ABC');
    expect(resolveIdentity(source(), [note(bomNote), note(managed(), 'refs/duplicate.md')]).conflicts.join(' ')).toMatch(/duplicate/i);
    expect(inspectNote(note('\uFEFF---\ncitekey: [broken\n---\n')).malformedIdentity).toBe(true);
    const withAddition = source({ attachments: [{ key: 'ATT', label: 'Main PDF', retrieval: 'complete', annotations: [
      { attachmentKey: 'ATT', id: 'a1', text: 'line one\nline two', comment: 'note\ncontinued', pageIndex: 0, pageLabel: 'iv' },
      { attachmentKey: 'ATT', id: 'a2', text: 'authorized addition' },
    ] }] });
    const result = planImport({ source: withAddition, repository: repo([{ path: 'refs/note.md', kind: 'file', content: bomNote }]), renderedDestination: 'refs/ignored.md', now: '2030-01-02T03:04:05Z' });
    expect(result.action).toBe('append');
    const noteCondition = preconditionsOf(result).find((item) => item.kind === 'note-identity-and-digest');
    expect(noteCondition?.kind === 'note-identity-and-digest' && noteCondition.sha256).toBe(require('crypto').createHash('sha256').update(bomNote, 'utf8').digest('hex'));
    expect(new TextEncoder().encode(bomNote)).toEqual(new TextEncoder().encode(`\uFEFF${managed()}`));
  });

  test('recursively discovers nested Markdown with a read-only vault observer', async () => {
    const reads: string[] = [];
    const snapshot = await discoverRepository({
      getAllLoadedFiles: () => [
        { path: 'refs', kind: 'directory' },
        { path: 'refs/a.md', kind: 'file', fileHandle: 'a' },
        { path: 'refs/deep', kind: 'directory' },
        { path: 'refs/deep/b.md', kind: 'file', fileHandle: 'b' },
        { path: 'outside.md', kind: 'file', fileHandle: 'outside' },
      ],
      cachedRead: async (handle) => { reads.push(String(handle)); return String(handle); },
    }, 'refs');
    expect(snapshot.entries.map((entry) => entry.path)).toEqual(['refs', 'refs/a.md', 'refs/deep', 'refs/deep/b.md']);
    expect(reads).toEqual(['a', 'b']);
  });

  test('reads existing asset bytes without mutation for equivalence planning', async () => {
    const assets = await discoverAssetBytes({
      getAllLoadedFiles: () => [
        { path: '998-Media/existing.png', kind: 'file', fileHandle: 'asset' },
        { path: 'elsewhere/a.png', kind: 'file', fileHandle: 'outside' },
      ],
      cachedRead: async () => '',
      readBinary: async () => new Uint8Array([4, 5]),
    }, '998-Media');
    expect(Object.keys(assets)).toEqual(['998-Media/existing.png']);
    expect([...assets['998-Media/existing.png']]).toEqual([4, 5]);
    await expect(discoverAssetBytes({ getAllLoadedFiles: () => [{ path: '998-Media/missing.png', kind: 'file' }], cachedRead: async () => '', readBinary: async () => new Uint8Array([1]) }, '998-Media')).rejects.toThrow(/Missing asset handle/);
  });

  test('normalizes absent, empty, malformed and incomplete source fields distinctly', () => {
    expect(source({ importedNotes: undefined }).importedNotes.state).toBe('absent');
    expect(source({ importedNotes: '' }).importedNotes.state).toBe('empty');
    expect(source({ importedNotes: 4 }).importedNotes.state).toBe('malformed');
    expect(source({ retrieval: 'partial' }).retrieval).toBe('partial');
    const absentCollections = normalizeSource({ identity: {}, bibliographic: {}, retrieval: 'complete' });
    expect(absentCollections.attachmentsState).toBe('absent');
    expect(absentCollections.retrieval).toBe('complete');
    expect(absentCollections.errors).toContain('Attachment collection is absent');
    expect(normalizeSource({ identity: {}, attachments: [], retrieval: undefined }).retrieval).toBe('unknown');
  });

  test('recursively observed notes require both exact identifiers on one unique note', () => {
    const exact = note(managed());
    expect(resolveIdentity(source(), [exact]).note?.path).toBe(exact.path);
    expect(resolveIdentity(source(), [note(managed(), 'nested/deep/note.md')]).note?.path).toBe('nested/deep/note.md');
    expect(resolveIdentity(source(), [exact, note(managed(), 'elsewhere.md')]).conflicts.join(' ')).toMatch(/Duplicate citekey/);
    expect(resolveIdentity(source(), [note(managed().replace('users/1/items/ABC', 'users/1/items/XYZ'))]).conflicts.join(' ')).toMatch(/different notes|Partial identity/);
    expect(resolveIdentity(source({ identity: { citekey: 'smith2020', uri: null, itemKey: 'ABC' } }), [exact]).conflicts.join(' ')).toMatch(/both source identifiers/);
  });

  test('preserves note bytes and plans a single session for additions across attachments', () => {
    const initial = planImport({ source: source(), repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' });
    expect(initial.action).toBe('create');
    expect(initial.annotations.added).toHaveLength(1);
    expect(sessionTimeOf(initial)).toBe('2030-03-04T05:06:07Z');
    const existingContent = managed();
    const appendSource = source({ attachments: [
      { key: 'ATT', label: 'Main PDF', retrieval: 'complete', annotations: [{ attachmentKey: 'ATT', id: 'a1', text: 'line one\nline two', comment: 'note\ncontinued', pageIndex: 0, pageLabel: 'iv' }, { attachmentKey: 'ATT', id: 'a2', text: '', comment: 'comment only' }] },
      { key: 'SUP', label: 'Supplement', retrieval: 'complete', annotations: [{ attachmentKey: 'SUP', id: 'b1', text: '', asset: { sourcePath: '/tmp/a.png', bytes: new Uint8Array([1, 2, 3]) } }] },
    ] });
    const append = planImport({ source: appendSource, repository: repo([note(existingContent)]), renderedDestination: 'unused.md', now: '2030-03-04T05:06:07Z', assetObservation: { complete: true, errors: [], unavailable: [], entries: [] } });
    expect(append.action).toBe('append');
    expect(append.annotations.added.map((item) => item.identity)).toEqual(['ATT::a2', 'SUP::b1']);
    expect(append.annotations.unchanged[0].current?.pageIndex).toBe(0);
    expect(sessionTimeOf(append)).toBe('2030-03-04T05:06:07Z');
    expect(existingContent).toContain('keep me');
  });

  test('repeated imports are no-op; changed and deleted records are report-only', () => {
    const repeated = planImport({ source: source(), repository: repo([note(managed())]), renderedDestination: null, now: 'later' });
    expect(repeated.action).toBe('noop');
    expect(sessionTimeOf(repeated)).toBeNull();
    expect(repeated.assets).toHaveLength(0);
    expect(preconditionsOf(repeated).some((item) => item.kind === 'note-identity-and-digest')).toBe(true);
    expect(repeated.annotations.added).toHaveLength(0);
    const changedDeletedContent = managed().replace('%% end annotations %%', '<!-- Zotero annotation identity: ATT::gone -->\n<!-- JoelOS annotation source:start -->gone<!-- JoelOS annotation source:end -->\n<!-- JoelOS operator commentary:start --><!-- JoelOS operator commentary:end -->\n%% end annotations %%');
    const changedDeleted = planImport({ source: source({ attachments: [{ key: 'ATT', label: 'Main PDF', retrieval: 'complete', annotations: [{ attachmentKey: 'ATT', id: 'a1', text: 'edited', pageIndex: 0 }] }] }), repository: repo([note(changedDeletedContent)]), renderedDestination: null, now: 'later' });
    expect(changedDeleted.annotations.changed).toHaveLength(1);
    expect(changedDeleted.annotations.deleted).toHaveLength(1);
    expect(changedDeleted.action).toBe('noop');
  });

  test('incomplete retrieval makes absence indeterminate and refuses execution', () => {
    const incompleteContent = managed().replace('%% end annotations %%', '<!-- Zotero annotation identity: ATT::not-returned -->\n<!-- JoelOS annotation source:start -->retained<!-- JoelOS annotation source:end -->\n<!-- JoelOS operator commentary:start --><!-- JoelOS operator commentary:end -->\n%% end annotations %%');
    const result = planImport({ source: source({ retrieval: 'partial' }), repository: repo([note(incompleteContent)]), renderedDestination: null, now: 'later' });
    expect(result.action).toBe('refuse');
    expect(result.annotations.indeterminate.length).toBeGreaterThan(0);
    expect(result.executable).toBe(false);
  });

  test('detects malformed structures and invalid or duplicate annotation identities', () => {
    expect(inspectNote(note(managed().replace('%% end annotations %%', ''))).managedMalformed).toBe(true);
    const duplicate = source({ attachments: [
      { key: 'ATT', label: '', retrieval: 'complete', annotations: [{ attachmentKey: 'ATT', id: 'x' }, { attachmentKey: 'ATT', id: 'x' }, { attachmentKey: null, id: null }] },
    ] });
    const result = planImport({ source: duplicate, repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' });
    expect(result.annotations.invalid).toHaveLength(2);
    expect(result.executable).toBe(false);
  });

  test('preserves existing location and exact title differences', () => {
    const existing = note(managed().replace('A precise title', 'Edited title'), 'refs/nested/current.md');
    const result = planImport({ source: source(), repository: repo([existing]), renderedDestination: 'new-config/location.md', now: '2030-03-04T05:06:07Z' });
    expect(result.destination).toBe('refs/nested/current.md');
    expect(result.differences).toContain('title');
  });

  test('validates flat, nested, absolute, traversal and ambiguous paths', () => {
    expect(validateDestination('root', 'flat.md').error).toBeNull();
    expect(validateDestination('root', 'Author/2020/paper.md').error).toBeNull();
    expect(validateDestination('root', '/absolute.md').error).not.toBeNull();
    expect(validateDestination('root', '../outside.md').error).not.toBeNull();
    expect(validateDestination('root', 'Author:Institution/paper.md').error).not.toBeNull();
    expect(validateDestination('root', 'a\\b.md').error).not.toBeNull();
    expect(validateDestination('root//nested', 'paper.md').error).not.toBeNull();
  });

  test('renders configured Nunjucks hierarchy and rejects separators introduced by values', async () => {
    const result = await resolveDestination('300-References/Zotero', '{{ creator }}/{{ date | format("YYYY") }}/{{ title | upper }}.md', { creator: 'Smith', date: require('moment')('2020-07-02'), title: 'Paper' });
    expect(result.path).toBe('300-References/Zotero/Smith/2020/PAPER.md');
    const unsafe = await resolveDestination('300-References/Zotero', '{{ creator }}/{{ title }}.md', { creator: 'Smith/Elsewhere', title: 'Paper' });
    expect(unsafe.path).toBeNull();
    expect(unsafe.error).toMatch(/introduced a path separator/);
    const missing = await resolveDestination('300-References/Zotero', '{{ missing }}/Paper.md', {});
    expect(missing.path).toBeNull();
  });

  test('checks actual Nunjucks output with original branch and filter semantics', async () => {
    const template = '{% if itemType == "journalArticle" %}{{ creators[0].lastName }}/{{ citekey }}.md{% else %}{{ citekey }}.md{% endif %}';
    const unsafe = await resolveDestination('refs', template, { itemType: 'journalArticle', creators: [{ lastName: 'A/B' }], citekey: 'smith2020' });
    expect(unsafe.path).toBeNull();
    expect(unsafe.error).toMatch(/dynamic Nunjucks output introduced a path separator/);
    const safe = await resolveDestination('refs', template, { itemType: 'journalArticle', creators: [{ lastName: 'Smith' }], citekey: 'smith2020' });
    expect(safe.path).toBe('refs/Smith/smith2020.md');
    const nested = await resolveDestination('refs', '{% for creator in creators %}{{ creator.lastName }}/{% endfor %}{{ citekey }}.md', { creators: [{ lastName: 'A' }, { lastName: 'B' }], citekey: 'paper' });
    expect(nested.path).toBe('refs/A/B/paper.md');
    const nestedLoops = await resolveDestination('refs', '{% for creator in creators %}{% for year in years %}{{ creator.lastName }}/{{ year }}/{% endfor %}{% endfor %}paper.md', { creators: [{ lastName: 'Smith' }], years: [2020] });
    expect(nestedLoops.path).toBe('refs/Smith/2020/paper.md');
    const transformed = await resolveDestination('refs', '{{ title | replace("x", "/") }}.md', { title: 'x' });
    expect(transformed.path).toBeNull();
    const privateUse = await resolveDestination('refs', '{{ title }}.md', { title: '\uE001' });
    expect(privateUse.path).toBe('refs/\uE001.md');
    const literal = await resolveDestination('refs', 'Author/{{ citekey }}.md', { citekey: 'paper' });
    expect(literal.path).toBe('refs/Author/paper.md');
    const length = await resolveDestination('refs', '{% if title.length == 3 %}{{ title }}{% else %}fallback{% endif %}.md', { title: 'A/B' });
    expect(length.path).toBeNull();
    const date = await resolveDestination('refs', '{{ date | format("YYYY") }}/paper.md', { date: require('moment')('2020-07-02') });
    expect(date.path).toBe('refs/2020/paper.md');
    const malformed = await resolveDestination('refs', '{{ title | totallyMissingFilter }}.md', { title: 'paper' });
    expect(malformed.path).toBeNull();
    const include = await resolveDestination('refs', '{% include "dynamic.md" %}', { title: 'paper' });
    expect(include.path).toBeNull();
    expect(include.error).toMatch(/not qualified for destination safety/);
  });

  test('mixed-purpose vault entries outside a root do not invalidate scoped discovery', async () => {
    const mixed = await discoverRepository({
      getAllLoadedFiles: () => [
        { path: 'refs/a.md', kind: 'file', fileHandle: 'in' },
        { path: 'refs-sibling/b.md', kind: 'file', fileHandle: 'sibling' },
        { path: 'assets/image.png', kind: 'file', fileHandle: 'asset' },
      ],
      cachedRead: async () => '# note',
    }, 'refs');
    expect(mixed.observation.complete).toBe(true);
    expect(mixed.entries.map((entry) => entry.path)).toEqual(['refs/a.md']);
    const malformed = await discoverRepository({ getAllLoadedFiles: () => [{ path: 'broken' } as any], cachedRead: async () => '' }, 'refs');
    expect(malformed.observation.complete).toBe(false);
    const unsafe = await discoverRepository({ getAllLoadedFiles: () => [{ path: 'refs/../outside.md', kind: 'file', fileHandle: 1 }], cachedRead: async () => '' }, 'refs');
    expect(unsafe.observation.complete).toBe(false);
  });

  test('YAML repeated nested keys follow parser mapping scope and duplicate identity is malformed', () => {
    const valid = managed().replace('citekey: smith2020', 'creators:\n  first:\n    lastName: A\n  second:\n    lastName: B\ncitekey: "smith2020" # quoted key');
    expect(inspectNote(note(valid)).malformedIdentity).toBe(false);
    const duplicate = managed().replace('citekey: smith2020', 'citekey: one\ncitekey: two');
    expect(inspectNote(note(duplicate)).malformedIdentity).toBe(true);
    const quotedDuplicate = managed().replace('citekey: smith2020', 'citekey: one\n"citekey": two');
    expect(inspectNote(note(quotedDuplicate)).malformedIdentity).toBe(true);
  });

  test('managed markers require order and reject duplicate revision markers and unclosed fences', () => {
    const reversed = managed().replace('<!-- JoelOS Zotero managed annotations: v1 -->\n%% begin annotations %%', '%% begin annotations %%\n<!-- JoelOS Zotero managed annotations: v1 -->');
    expect(inspectNote(note(reversed)).managedMalformed).toBe(true);
    const duplicatedRevision = managed().replace('<!-- JoelOS annotation source:start -->', '<!-- JoelOS annotation source:start -->' + fingerprintMarker({ attachmentKey: 'ATT', id: 'a1', text: 'line one\nline two', comment: 'note\ncontinued', pageIndex: 0, pageLabel: 'iv' }));
    expect(inspectNote(note(duplicatedRevision)).managedMalformed).toBe(true);
    const unclosedFence = managed().replace('%% end annotations %%', '```md\n<!-- Zotero annotation identity: ATT::forged -->\n<!-- JoelOS annotation source:start -->\nforged\n<!-- JoelOS annotation source:end -->');
    expect(inspectNote(note(unclosedFence)).annotations.has('ATT::forged')).toBe(false);
    expect(inspectNote(note(unclosedFence)).managedMalformed).toBe(true);
  });

  test('fingerprints distinguish asset states and batch refuses duplicate source identities', () => {
    const base = { attachmentKey: 'ATT', id: 'a1' };
    const absent = fingerprintMarker(base);
    const explicitNull = fingerprintMarker({ ...base, asset: null });
    const valid = fingerprintMarker({ ...base, asset: { sourcePath: 'tmp/a', bytes: new Uint8Array([1]) } });
    const unavailable = fingerprintMarker({ ...base, asset: { sourcePath: null, bytes: null } });
    expect(new Set([absent, explicitNull, valid, unavailable]).size).toBe(4);
    const items = [source(), source({ bibliographic: { title: 'Other' } })].map((item) => ({ source: item, repository: repo([]), renderedDestination: 'refs/one.md', now: '2030-03-04T05:06:07Z' }));
    const plans = planBatch(items);
    expect(plans.every((plan) => plan.action === 'refuse')).toBe(true);
    expect(plans.every((plan) => !('sessionTime' in plan) && !('preconditions' in plan))).toBe(true);
    const sharedKey = [source(), source({ identity: { citekey: 'smith2020', uri: 'http://zotero.org/users/1/items/XYZ', itemKey: 'XYZ' } })].map((item, index) => ({ source: item, repository: repo([]), renderedDestination: `refs/${index}.md`, now: '2030-03-04T05:06:07Z' }));
    expect(planBatch(sharedKey).every((plan) => plan.action === 'refuse')).toBe(true);
    const sharedUri = [source(), source({ identity: { citekey: 'other2020', uri: 'http://zotero.org/users/1/items/ABC', itemKey: 'ABC' } })].map((item, index) => ({ source: item, repository: repo([]), renderedDestination: `refs/${index}.md`, now: '2030-03-04T05:06:07Z' }));
    expect(planBatch(sharedUri).every((plan) => plan.action === 'refuse')).toBe(true);
  });

  test('reuses byte-equivalent assets independent of source path and refuses collisions', () => {
    const item = source({ attachments: [{ key: 'ATT', label: '', retrieval: 'complete', annotations: [{ attachmentKey: 'ATT', id: 'image', asset: { sourcePath: '/tmp/extract-1.png', bytes: new Uint8Array([1, 2, 3]) } }] }] });
    const reused = planImport({ source: item, repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z', existingAssetPaths: { '998-Media/existing.png': new Uint8Array([1, 2, 3]) }, assetObservation: { complete: true, errors: [], unavailable: [], entries: [note('asset', '998-Media/existing.png')] } });
    expect(reused.assets[0].operation).toBe('reuse');
    expect(reused.assets[0].destination).toBe('998-Media/existing.png');
    expect(reused.assets[0].permanentLink).toBe('![[998-Media/existing.png]]');
    expect(preconditionsOf(reused).some((item) => item.kind === 'source-revision')).toBe(true);
    const inconsistent = planImport({ source: item, repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z', existingAssetPaths: {}, assetObservation: { complete: true, errors: [], unavailable: [], entries: [note('asset', '998-Media/existing.png')] } });
    expect(inconsistent.action).toBe('refuse');
    expect(inconsistent.conflicts.join(' ')).toMatch(/does not match an inventoried file|unavailable for inventoried file/);
  });

  test('reports missing assets and destination collisions without choosing a replacement', () => {
    const item = source({ attachments: [{ key: 'ATT', label: '', retrieval: 'complete', annotations: [{ attachmentKey: 'ATT', id: 'image', asset: { sourcePath: null, bytes: null } }] }] });
    const missing = planImport({ source: item, repository: repo([{ path: 'refs/new.md', kind: 'file' }]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' });
    expect(missing.assets[0].operation).toBe('missing');
    expect(missing.executable).toBe(false);
    expect(missing.conflicts.join(' ')).toMatch(/collides/);
    expect(findBatchDestinationCollisions(['refs/a.md', 'refs/A.md'])).toEqual(['refs/A.md', 'refs/a.md']);
  });

  test('refuses both items in a same-batch destination collision', () => {
    const items = [source(), source({ identity: { citekey: 'jones2021', uri: 'http://zotero.org/users/1/items/XYZ', itemKey: 'XYZ' } })]
      .map((item) => ({ source: item, repository: repo([]), renderedDestination: 'refs/same.md', now: '2030-03-04T05:06:07Z' }));
    const batch = planBatch(items);
    expect(batch.every((plan) => plan.action === 'refuse' && !plan.executable)).toBe(true);
    expect(batch.every((plan) => plan.destination === null)).toBe(true);
  });

  test('malformed source identity and malformed frontmatter fail closed', () => {
    const malformed = source({ identity: { citekey: ['bad'], uri: 'http://zotero.org/users/1/items/ABC', itemKey: 'ABC' } });
    const result = planImport({ source: malformed, repository: repo([note('---\ncitekey: [one, two\nURI: "bad\n---\n')]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' });
    expect(result.action).toBe('refuse');
    expect(result.conflicts.join(' ')).toMatch(/Malformed citekey|Malformed identity/);
  });

  test('reports imported-note changes independently from operator commentary without mutation', () => {
    const original = managed().replace('### Imported Zotero Notes\n', '### Imported Zotero Notes\n### Source note\nOriginal source text\n').replace('### Operator Commentary\nPersonal commentary', '### Operator Commentary\nPersonal commentary');
    const before = JSON.stringify(original);
    const result = planImport({ source: source({ importedNotes: '### Source note\nUpdated source text' }), repository: repo([note(original)]), renderedDestination: null, now: 'later' });
    expect(result.differences).toContain('Imported Zotero Notes');
    expect(original).toContain('Personal commentary');
    expect(JSON.stringify(original)).toBe(before);
  });

  test('incomplete note discovery refuses creation and records an actionable observation error', async () => {
    const snapshot = await discoverRepository({ getAllLoadedFiles: () => [{ path: 'refs/hidden.md', kind: 'file' }], cachedRead: async () => '' }, 'refs');
    expect(snapshot.observation.complete).toBe(false);
    expect(snapshot.observation.unavailable).toContain('Missing Markdown handle: refs/hidden.md');
    const result = planImport({ source: source(), repository: snapshot, renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' });
    expect(result.action).toBe('refuse');
    expect(result.executable).toBe(false);
    expect(result.destination).toBeNull();
    expect(preconditionsOf(result)).toHaveLength(0);
  });

  test('YAML scalar comments and quotes retain exact identity without rewriting frontmatter', () => {
    const original = managed().replace('citekey: smith2020', 'citekey: "smith2020" # stable key').replace('URI: http://zotero.org/users/1/items/ABC', "URI: 'http://zotero.org/users/1/items/ABC' # stable URI");
    const inspected = inspectNote(note(original));
    expect(inspected.citekey).toBe('smith2020');
    expect(inspected.uri).toBe('http://zotero.org/users/1/items/ABC');
    expect(resolveIdentity(source(), [note(original)]).note?.path).toBe('refs/note.md');
    expect(note(original).content).toBe(original);
  });

  test('marker-like text in code fences and operator commentary is ignored', () => {
    const original = managed().replace('## Operator Commentary\nuntouched', '## Operator Commentary\n```md\n%% begin annotations %%\n<!-- Zotero annotation identity: ATT::fake -->\n<!-- JoelOS annotation source:start -->fake<!-- JoelOS annotation source:end -->\n%% end annotations %%\n```\nuntouched');
    const inspected = inspectNote(note(original));
    expect(inspected.annotations.has('ATT::fake')).toBe(false);
    expect(inspected.managedMalformed).toBe(false);
    const authored = managed().replace('keep me', 'keep me\n<!-- Zotero annotation identity: ATT::forged -->\n<!-- JoelOS annotation source-revision: zotero-source-v1:' + 'a'.repeat(64) + ' -->');
    const authoredInspection = inspectNote(note(authored));
    expect(authoredInspection.annotations.has('ATT::forged')).toBe(false);
    expect(authoredInspection.managedMalformed).toBe(false);
    const nestedFence = managed().replace('keep me', 'keep me\n````md\n```\n<!-- Zotero annotation identity: ATT::nested-fake -->\n```\n````');
    expect(inspectNote(note(nestedFence)).annotations.has('ATT::nested-fake')).toBe(false);
    const quote = managed().replace('keep me', 'keep me\n> <!-- Zotero annotation identity: ATT::quoted-fake -->');
    expect(inspectNote(note(quote)).annotations.has('ATT::quoted-fake')).toBe(false);
    const indentedCode = managed().replace('keep me', 'keep me\n    <!-- Zotero annotation identity: ATT::indented-fake -->');
    expect(inspectNote(note(indentedCode)).annotations.has('ATT::indented-fake')).toBe(false);
    const ambiguousImportedHeading = managed().replace('### Imported Zotero Notes\n', '### Imported Zotero Notes\n### Operator Commentary\nsource text\n');
    expect(inspectNote(note(ambiguousImportedHeading)).managedMalformed).toBe(true);
  });

  test('fingerprint is deterministic, source-sensitive, and independent of presentation template data', () => {
    const a = source().attachments[0].annotations[0];
    const b = { ...a, text: 'different upstream text' };
    expect(fingerprintMarker(a)).toBe(fingerprintMarker({ ...a }));
    expect(fingerprintMarker(a)).not.toBe(fingerprintMarker(b));
    expect(fingerprintMarker(a)).toMatch(/^<!-- JoelOS annotation source-revision: zotero-source-v1:[a-f0-9]{64} -->$/);
  });

  test('legacy annotation identity with no historical fingerprint is retained while a distinct addition can append', () => {
    const legacy = managed().replace(/<!-- JoelOS annotation source-revision: zotero-source-v1:[a-f0-9]{64} -->\n/, '');
    const incoming = source({ attachments: [{ key: 'ATT', label: 'Main PDF', retrieval: 'complete', annotations: [source().attachments[0].annotations[0], { attachmentKey: 'ATT', id: 'new', text: 'new note' }] }] });
    const result = planImport({ source: incoming, repository: repo([note(legacy)]), renderedDestination: null, now: '2030-03-04T05:06:07Z' });
    expect(result.action).toBe('append');
    expect(result.annotations.indeterminate.map((item) => item.identity)).toEqual(['ATT::a1']);
    expect(result.annotations.added.map((item) => item.identity)).toEqual(['ATT::new']);
  });

  test('attachment mismatches and malformed bibliographic values refuse execution', () => {
    const mismatch = source({ attachments: [{ key: 'ATT', label: '', retrieval: 'complete', annotations: [{ attachmentKey: 'OTHER', id: 'x' }] }] });
    expect(planImport({ source: mismatch, repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' }).executable).toBe(false);
    const malformed = source({ bibliographic: { title: { nested: true } } });
    expect(planImport({ source: malformed, repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' }).action).toBe('refuse');
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    expect(planImport({ source: source({ bibliographic: cyclic }), repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' }).action).toBe('refuse');
    const ambiguousId = source({ attachments: [{ key: 'A::B', label: '', retrieval: 'complete', annotations: [{ attachmentKey: 'A::B', id: 'C' }] }] });
    expect(planImport({ source: ambiguousId, repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' }).action).toBe('refuse');
  });

  test('Nunjucks loops cannot turn source separators into folder hierarchy', async () => {
    const result = await resolveDestination('refs', '{% for creator in creators %}{{ creator.name }}/{% endfor %}Paper.md', { creators: [{ name: 'A/B' }] });
    expect(result.path).toBeNull();
    expect(result.error).toMatch(/dynamic Nunjucks output introduced a path separator/);
    const filtered = await resolveDestination('refs', "{{ creator.name | replace('A', '/') }}.md", { creator: { name: 'A' } });
    expect(filtered.path).toBeNull();
  });

  test('same-batch asset collisions refuse all affected operations and clear preconditions', () => {
    const attachment = (bytes: number[]) => source({ attachments: [{ key: 'SAME', label: '', retrieval: 'complete', annotations: [{ attachmentKey: 'SAME', id: 'image', asset: { sourcePath: 'tmp/a.png', bytes: new Uint8Array(bytes), mimeType: 'image/png' } }] }] });
    const plans = planBatch([attachment([1]), attachment([2])].map((item, index) => ({ source: item, repository: repo([]), renderedDestination: `refs/${index}.md`, now: '2030-03-04T05:06:07Z', assetObservation: { complete: true, errors: [], unavailable: [], entries: [] } })));
    expect(plans.every((plan) => !plan.executable && plan.action === 'refuse')).toBe(true);
    expect(plans.every((plan) => preconditionsOf(plan).length === 0 && plan.assets.every((asset) => asset.operation === 'conflict'))).toBe(true);
  });

  test('unsafe reused asset path and incomplete asset inventory refuse execution', () => {
    const item = source({ attachments: [{ key: 'ATT', label: '', retrieval: 'complete', annotations: [{ attachmentKey: 'ATT', id: 'image', asset: { sourcePath: 'temp/a.png', bytes: new Uint8Array([1]), mimeType: 'image/png' } }] }] });
    const unsafe = planImport({ source: item, repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z', existingAssetPaths: { '../escape.png': new Uint8Array([1]) }, assetObservation: { complete: true, errors: [], unavailable: [], entries: [note('asset', '../escape.png')] } });
    expect(unsafe.executable).toBe(false);
    expect(unsafe.assets[0].operation).toBe('conflict');
    const incomplete = planImport({ source: item, repository: repo([]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' });
    expect(incomplete.executable).toBe(false);
    expect(preconditionsOf(incomplete)).toHaveLength(0);
  });

  test('attachment-free complete source creates without a session', () => {
    const empty = source({ attachments: [] });
    const result = planImport({ source: empty, repository: repo([]), renderedDestination: 'refs/no-attachment.md', now: '2030-03-04T05:06:07Z' });
    expect(result.action).toBe('create');
    expect(sessionTimeOf(result)).toBeNull();
    expect(result.annotations.added).toHaveLength(0);
    expect('operations' in result && result.operations.session).toBeNull();
    const refused = planImport({ source: source({ retrieval: 'partial' }), repository: repo([]), renderedDestination: 'refs/no.md', now: '2030-03-04T05:06:07Z' });
    expect(refused.action).toBe('refuse');
    expect('operations' in refused).toBe(false);
    expect('sessionTime' in refused).toBe(false);
    expect('preconditions' in refused).toBe(false);
  });

  test('planning leaves source and repository observations byte-for-byte unchanged', () => {
    const existing = note(managed());
    const snapshot = repo([existing]);
    const input = source({ attachments: [{ key: 'ATT', label: 'Main PDF', retrieval: 'complete', annotations: [{ attachmentKey: 'ATT', id: 'a1', text: 'line one\nline two', comment: 'note\ncontinued', pageIndex: 0, pageLabel: 'iv' }, { attachmentKey: 'ATT', id: 'added', text: 'new' }] }] });
    const sourceBefore = JSON.stringify(input);
    const repositoryBefore = JSON.stringify(snapshot);
    const noteBefore = existing.content;
    planImport({ source: input, repository: snapshot, renderedDestination: null, now: '2030-03-04T05:06:07Z' });
    expect(JSON.stringify(input)).toBe(sourceBefore);
    expect(JSON.stringify(snapshot)).toBe(repositoryBefore);
    expect(existing.content).toBe(noteBefore);
  });

  test('destination environment isolates filters, rejects persistence and unresolved output, and permits intentional fallback', async () => {
    const originalFilter = (contentTemplate as any).filters.__zotero_destination_component;
    const persist = await resolveDestination('refs', '{% persist "x" %}{{ creator }}{% endpersist %}.md', { creator: 'safe' });
    expect(persist.path).toBeNull();
    expect(persist.error).toMatch(/persist|extension|unknown tag/i);
    expect((contentTemplate as any).filters.__zotero_destination_component).toBe(originalFilter);
    expect((await resolveDestination('refs', '{{ missing }}.md', {})).path).toBeNull();
    expect((await resolveDestination('refs', '{{ creator | default("unknown") }}.md', {})).path).toBe('refs/unknown.md');
    expect((await resolveDestination('refs', '{{ value }}.md', { value: null })).path).toBeNull();
  });

  test('destination evaluation refuses mutating filters and calls without changing supplied metadata', async () => {
    const moment = require('moment');
    const date = moment('2020-01-01');
    const data = { item: { nested: { value: 'before' }, values: ['before'] }, date };
    const beforeDate = date.valueOf();
    const before = JSON.stringify(data.item);

    const cases = [
      '{{ item | setAttribute("added", "yes") }}.md',
      '{{ date.add(1, "day") | format("YYYY-MM-DD") }}.md',
      '{% if item | setAttribute("condition", "changed") %}x{% else %}y{% endif %}.md',
      '{% set changed = date.add(1, "day") %}{{ changed | format("YYYY-MM-DD") }}.md',
      '{{ item.nested | setAttribute("value", "changed") }}.md',
      '{{ item.values | setAttribute("0", "changed") }}.md',
      '{{ item.values | sort | join(",") }}.md',
      '{{ item.values | random }}.md',
    ];
    for (const template of cases) expect((await resolveDestination('refs', template, data)).path).toBeNull();
    expect(JSON.stringify(data.item)).toBe(before);
    expect(date.valueOf()).toBe(beforeDate);

    const safeData = { item: { nested: { value: 'kept' }, values: ['kept'] }, date: moment('2020-01-01') };
    const safeBefore = JSON.stringify(safeData.item);
    const safeDate = safeData.date.valueOf();
    const successful = await resolveDestination('refs', '{% if item.nested.value == "kept" %}{{ item.values[0] }}{% else %}fallback{% endif %}/{{ date | format("YYYY") }}.md', safeData);
    expect(successful.path).toBe('refs/kept/2020.md');
    expect(JSON.stringify(safeData.item)).toBe(safeBefore);
    expect(safeData.date.valueOf()).toBe(safeDate);
    expect((contentTemplate as any).filters.setAttribute).toBeDefined();
  });

  test('destination evaluator refuses unqualified AST constructs and validates captured output', async () => {
    const macro = await resolveDestination('refs', '{% macro name() %}{{ creator }}{% endmacro %}{{ name() }}.md', { creator: 'A/B' });
    expect(macro.path).toBeNull();
    const included = await resolveDestination('refs', '{% include "unsafe.njk" %}', {});
    expect(included.path).toBeNull();
    const captured = await resolveDestination('refs', '{% set name %}{{ creator }}{% endset %}{{ name }}.md', { creator: 'A/B' });
    expect(captured.path).toBeNull();
    const safe = await resolveDestination('refs', '{% if creators | length == 1 %}{% for c in creators %}{{ c.name }}{% endfor %}{% else %}unknown{% endif %}/{{ citekey }}.md', { creators: [{ name: 'Smith' }], citekey: 'smith2020' });
    expect(safe.path).toBe('refs/Smith/smith2020.md');
    expect((await resolveDestination('refs', '{{ title | replace("x", "/") }}.md', { title: 'x' })).path).toBeNull();
  });

  test('YAML identity follows document mapping semantics and refuses merge, aliases, duplicates and non-scalars', () => {
    const valid = managed().replace('citekey: smith2020', '"citekey": "smith2020" # quoted identity').replace('URI: http://zotero.org/users/1/items/ABC', 'URI: "http://zotero.org/users/1/items/ABC" # uri').replace('date_modified: 2020-01-01', 'date_modified:\n  nested:\n    citekey: unrelated\n    URI: also-unrelated');
    expect(inspectNote(note(valid)).malformedIdentity).toBe(false);
    const duplicate = valid.replace('"citekey": "smith2020"', '"citekey": "smith2020"\ncitekey: other');
    expect(inspectNote(note(duplicate)).malformedIdentity).toBe(true);
    const merge = valid.replace('"citekey": "smith2020" # quoted identity', 'base: &base\n  citekey: inherited\n  URI: http://zotero.org/users/1/items/OTHER\n<<: *base\n"citekey": "smith2020" # quoted identity');
    expect(inspectNote(note(merge)).malformedIdentity).toBe(true);
    const alias = valid.replace('"citekey": "smith2020" # quoted identity', 'aliasValue: &key smith2020\n"citekey": *key');
    expect(inspectNote(note(alias)).malformedIdentity).toBe(true);
    const sequence = valid.replace('"citekey": "smith2020" # quoted identity', '"citekey": [smith2020]');
    expect(inspectNote(note(sequence)).malformedIdentity).toBe(true);
    expect(inspectNote(note(valid)).path).toBe('refs/note.md');
    expect(note(valid).content).toBe(valid);
  });

  test('managed grammar associates sessions and annotations and refuses ambiguous boundaries', () => {
    const second = '<!-- JoelOS annotation session: 2000000000000 -->\n### 2033-05-06 — 07:08\n<!-- Zotero annotation identity: ATT::second -->\n<!-- JoelOS annotation source:start -->new<!-- JoelOS annotation source:end -->\n<!-- JoelOS operator commentary:start -->operator<!-- JoelOS operator commentary:end -->';
    const multiple = managed().replace('%% end annotations %%', `${second}\n%% end annotations %%`);
    const inspected = inspectNote(note(multiple));
    expect(inspected.managedMalformed).toBe(false);
    expect(inspected.importSessions).toEqual(['old-session', '2000000000000']);
    expect([...inspected.annotations.keys()]).toEqual(['ATT::a1', 'ATT::second']);
    const ambiguous = managed().replace('line two<!-- JoelOS annotation source:end -->', 'line two<!-- JoelOS annotation source:end --> extra source<!-- JoelOS annotation source:end -->');
    expect(inspectNote(note(ambiguous)).managedMalformed).toBe(true);
    const reversed = managed().replace('<!-- JoelOS operator commentary:start -->', '<!-- JoelOS operator commentary:end --><!-- JoelOS operator commentary:start -->');
    expect(inspectNote(note(reversed)).managedMalformed).toBe(true);
    const nested = managed().replace('keep me', 'keep me\n<!-- Zotero annotation identity: ATT::commentary-forged -->');
    expect(inspectNote(note(nested)).annotations.has('ATT::commentary-forged')).toBe(false);
    expect(inspectNote(note(nested)).managedMalformed).toBe(false);
    const markerText = managed().replace('line two', 'line two\n<!-- JoelOS annotation session: forged -->\n<!-- Zotero annotation identity: ATT::forged -->\n%% end annotations %%');
    expect(inspectNote(note(markerText)).annotations.has('ATT::forged')).toBe(false);
    expect(inspectNote(note(markerText)).managedMalformed).toBe(false);
    const nestedBoundary = managed().replace('line two', 'line two\n<!-- JoelOS annotation source:start -->');
    expect(inspectNote(note(nestedBoundary)).managedMalformed).toBe(true);
    const ambiguousIdentity = managed('ATT::annotation::suffix');
    expect(inspectNote(note(ambiguousIdentity)).managedMalformed).toBe(true);
  });

  test('managed region ending rejects duplicate endings and trailing structural records but preserves ordinary Markdown', () => {
    const ordinaryAfter = managed() + '\nOrdinary operator prose after the managed region.\n';
    expect(inspectNote(note(ordinaryAfter)).managedMalformed).toBe(false);
    expect(inspectNote(note(managed().replace('%% end annotations %%', '%% end annotations %%\n%% end annotations %%'))).managedMalformed).toBe(true);

    const tails = [
      '<!-- Zotero annotation identity: ATT::a2 -->',
      '<!-- JoelOS annotation session: later -->',
      '<!-- JoelOS annotation source:start -->',
      '<!-- JoelOS operator commentary:start -->',
    ];
    for (const tail of tails) {
      const withinSection = managed().replace('%% end annotations %%', `%% end annotations %%\n${tail}`);
      expect(inspectNote(note(withinSection)).managedMalformed).toBe(true);
    }

    const forged = managed().replace('keep me', 'keep me\nordinary mention of ATT::a2 and <!-- text -->');
    expect(inspectNote(note(forged)).managedMalformed).toBe(false);
    const sessionless = managed().replace('<!-- JoelOS annotation session: old-session -->\n### 2020-01-01 — 10:00\n', '');
    expect(inspectNote(note(sessionless)).managedMalformed).toBe(false);
  });

  test('trailing annotation after apparent region end cannot produce duplicate append authority', () => {
    const original = managed('ATT::a1');
    const trailing = original.replace('%% end annotations %%', '%% end annotations %%\n<!-- Zotero annotation identity: ATT::a2 -->');
    const result = planImport({
      source: source({ attachments: [{ key: 'ATT', label: 'Main PDF', retrieval: 'complete', annotations: [
        { attachmentKey: 'ATT', id: 'a1', text: 'line one\nline two', comment: 'note\ncontinued', pageIndex: 0, pageLabel: 'iv' },
        { attachmentKey: 'ATT', id: 'a2', text: 'new source' },
      ] }] }),
      repository: repo([note(trailing)]), renderedDestination: null, now: '2030-03-04T05:06:07Z',
    });
    expect(result.action).toBe('refuse');
    expect(result.executable).toBe(false);
    expect('operations' in result).toBe(false);
    expect('preconditions' in result).toBe(false);
  });

  test('identity YAML tags must have ordinary string semantics while unrelated tagged metadata remains valid', () => {
    const ordinary = managed().replace('date_modified: 2020-01-01', 'date_modified: !custom value');
    expect(inspectNote(note(ordinary)).malformedIdentity).toBe(false);
    const tagged = [
      managed().replace('citekey: smith2020', 'citekey: !custom smith2020'),
      managed().replace('URI: http://zotero.org/users/1/items/ABC', 'URI: !custom http://zotero.org/users/1/items/ABC'),
      managed().replace('citekey: smith2020', '!custom citekey: smith2020'),
      managed().replace('URI: http://zotero.org/users/1/items/ABC', '!custom URI: http://zotero.org/users/1/items/ABC'),
    ];
    for (const content of tagged) expect(inspectNote(note(content)).malformedIdentity).toBe(true);
    const standard = managed().replace('citekey: smith2020', '!!str citekey: !!str smith2020').replace('URI: http://zotero.org/users/1/items/ABC', '!!str URI: !!str http://zotero.org/users/1/items/ABC');
    expect(inspectNote(note(standard)).malformedIdentity).toBe(false);
    const refused = planImport({ source: source(), repository: repo([note(tagged[0])]), renderedDestination: 'refs/new.md', now: '2030-03-04T05:06:07Z' });
    expect(refused.action).toBe('refuse');
    expect(refused.executable).toBe(false);
  });
});
