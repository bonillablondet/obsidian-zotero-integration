import { exportToMarkdown, renderCiteTemplate } from '../export';

const mockNotices: string[] = [];
const mockGetCiteKeys = jest.fn();
const mockGetItemJSONFromCiteKeys = jest.fn<any, any[]>();
const mockGetItemJSONFromRelations = jest.fn<any, any[]>();
const mockGetBibFromCiteKey = jest.fn<Promise<any>, any[]>(
  async () => 'bibliography'
);
const mockGetCollectionFromCiteKey = jest.fn<Promise<any>, any[]>(
  async () => []
);
const mockGetIssueDateFromCiteKey = jest.fn<Promise<any>, any[]>(
  async () => ''
);
const mockGetAttachmentsFromCiteKey = jest.fn<Promise<any>, any[]>(
  async () => []
);
const mockApplyBasicTemplates = jest.fn<Promise<any>, any[]>(
  async (_path, data) => data
);
const mockRenderTemplate = jest.fn<Promise<any>, any[]>(
  async (_path, template, data) =>
    template === 'path'
      ? `${data.citekey}.md`
      : _path === ''
      ? JSON.stringify(data)
      : 'rendered note'
);

jest.mock(
  'obsidian',
  () => ({
    Notice: class Notice {
      constructor(message: string) {
        mockNotices.push(message);
      }
    },
    TFile: class TFile {},
    htmlToMarkdown: (value: string) => value,
    moment: require('moment'),
    normalizePath: (value: string) => value,
  }),
  { virtual: true }
);
jest.mock('../../helpers', () => ({
  doesEXEExist: () => false,
  getVaultRoot: () => '/vault',
}));
jest.mock('../basicTemplates/applyBasicTemplates', () => ({
  applyBasicTemplates: (...args: any[]) => mockApplyBasicTemplates(...args),
}));
jest.mock('../cayw', () => ({
  getCiteKeyFromAny: (item: any) =>
    item && (item.citekey || item.citationKey)
      ? { key: item.citekey || item.citationKey, library: item.libraryID }
      : null,
  getCiteKeys: (...args: any[]) => mockGetCiteKeys(...args),
}));
jest.mock('../exportNotes', () => ({
  processZoteroAnnotationNotes: jest.fn(),
}));
jest.mock('../extractAnnotations', () => ({ extractAnnotations: jest.fn() }));
jest.mock('../helpers', () => ({
  getColorCategory: jest.fn(),
  getLocalURI: () => '',
  mkMDDir: jest.fn(async () => undefined),
  sanitizeFilePath: (value: string) => value,
}));
jest.mock('../jsonRPC', () => ({
  getAttachmentsFromCiteKey: (...args: any[]) =>
    mockGetAttachmentsFromCiteKey(...args),
  getBibFromCiteKey: (...args: any[]) => mockGetBibFromCiteKey(...args),
  getCollectionFromCiteKey: (...args: any[]) =>
    mockGetCollectionFromCiteKey(...args),
  getIssueDateFromCiteKey: (...args: any[]) =>
    mockGetIssueDateFromCiteKey(...args),
  getItemJSONFromCiteKeys: (...args: any[]) =>
    mockGetItemJSONFromCiteKeys(...args),
  getItemJSONFromRelations: (...args: any[]) =>
    mockGetItemJSONFromRelations(...args),
}));
jest.mock('../template.env', () => ({
  PersistExtension: {
    hasPersist: () => false,
    prepareTemplateData: (data: any) => data,
  },
  renderTemplate: (...args: any[]) => mockRenderTemplate(...args),
}));
jest.mock('../template.helpers', () => ({
  appendExportDate: (value: string) => value,
  getExistingAnnotations: () => '',
  getLastExport: () => require('moment')(0),
  getTemplates: jest.fn(async () => ({ template: 'template' })),
  removeStartingSlash: (value: string) => value,
  wrapAnnotationTemplate: (value: string) => value,
}));

function zoteroItem(
  key: string,
  libraryID = 1,
  notes: any[] = [],
  options: Record<string, any> = {}
) {
  return {
    citekey: key,
    libraryID,
    itemKey: key,
    uri: `http://zotero.org/users/1/items/${key}`,
    notes,
    ...options,
  };
}

function relationNote(key: string, relationKeys: string[]) {
  return {
    uri: `http://zotero.org/users/1/items/NOTE-${key}`,
    relations: relationKeys.map(
      (relationKey) => `http://zotero.org/users/1/items/${relationKey}`
    ),
  };
}

const relationGraph = new Map<string, () => any>();

function setUpVault(existingFile: any = null) {
  const vault = {
    getAbstractFileByPath: jest.fn(() => existingFile),
    read: jest.fn(async () => 'existing reference content'),
    create: jest.fn(async () => undefined),
    modify: jest.fn(async () => undefined),
  };
  (global as any).app = { vault };
  return vault;
}

function exportParams(): any {
  return {
    database: { database: 'Zotero', port: 23119 },
    exportFormat: {
      templatePath: 'template',
      outputPathTemplate: 'path',
      cslStyle: 'apa',
      shouldConcat: false,
    },
    settings: { shouldConcat: false },
  };
}

beforeEach(() => {
  mockNotices.length = 0;
  relationGraph.clear();
  mockGetCiteKeys.mockReset();
  mockGetItemJSONFromCiteKeys.mockReset();
  mockGetItemJSONFromRelations.mockReset();
  mockGetItemJSONFromRelations.mockImplementation(async (_library, uris) =>
    uris.map((uri: string) => relationGraph.get(uri)?.() ?? { uri })
  );
  mockGetBibFromCiteKey.mockClear();
  mockGetCollectionFromCiteKey.mockClear();
  mockGetIssueDateFromCiteKey.mockClear();
  mockGetAttachmentsFromCiteKey.mockClear();
  mockApplyBasicTemplates.mockClear();
  mockRenderTemplate.mockClear();
});

describe('import data safety', () => {
  it('rejects absent item data before looking up or overwriting reference notes', async () => {
    const existing = { path: 'K.md' };
    const vault = setUpVault(existing);
    mockGetItemJSONFromCiteKeys.mockResolvedValue(null);

    await expect(
      exportToMarkdown(exportParams(), [{ key: 'K', library: 1 }])
    ).resolves.toEqual([]);

    expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(vault.modify).not.toHaveBeenCalled();
    expect(mockNotices.join(' ')).toMatch(/No reference notes were changed/);
  });

  it('rejects a matching citation key returned from the wrong library', async () => {
    const vault = setUpVault({ path: 'K.md' });
    mockGetItemJSONFromCiteKeys.mockResolvedValue([zoteroItem('K', 2)]);

    await expect(
      exportToMarkdown(exportParams(), [{ key: 'K', library: 1 }])
    ).resolves.toEqual([]);

    expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(vault.create).not.toHaveBeenCalled();
    expect(vault.modify).not.toHaveBeenCalled();
    expect(mockNotices.join(' ')).toMatch(/different or invalid library/);
  });

  it('rejects an explicitly null returned library identity', async () => {
    const vault = setUpVault();
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('K', 1, [], { libraryID: null }),
    ]);

    await expect(
      exportToMarkdown(exportParams(), [{ key: 'K', library: 1 }])
    ).resolves.toEqual([]);

    expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(vault.create).not.toHaveBeenCalled();
    expect(vault.modify).not.toHaveBeenCalled();
  });

  it('resolves omitted root library identity from the requested library contract', async () => {
    const vault = setUpVault();
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('K', 1, [], { libraryID: undefined }),
    ]);

    await expect(
      exportToMarkdown(exportParams(), [{ key: 'K', library: 1 }])
    ).resolves.toEqual(['K.md']);

    expect(mockGetItemJSONFromCiteKeys).toHaveBeenCalledWith(
      [{ key: 'K', library: 1 }],
      expect.anything(),
      1
    );
    expect(vault.create).toHaveBeenCalled();
  });

  it('rejects unknown or mixed library identity without querying Zotero', async () => {
    const vault = setUpVault({ path: 'K.md' });
    await expect(
      exportToMarkdown(exportParams(), [{ key: 'K', library: undefined }])
    ).resolves.toEqual([]);
    await expect(
      exportToMarkdown(exportParams(), [
        { key: 'K', library: 1 },
        { key: 'L', library: 2 },
      ])
    ).resolves.toEqual([]);

    expect(mockGetItemJSONFromCiteKeys).not.toHaveBeenCalled();
    expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(mockNotices).toHaveLength(2);
  });

  it('rejects partial required data before writing any selected note', async () => {
    const vault = setUpVault({ path: 'K.md' });
    mockGetItemJSONFromCiteKeys.mockResolvedValue([zoteroItem('K')]);

    await expect(
      exportToMarkdown(exportParams(), [
        { key: 'K', library: 1 },
        { key: 'L', library: 1 },
      ])
    ).resolves.toEqual([]);

    expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(vault.modify).not.toHaveBeenCalled();
    expect(mockNotices.join(' ')).toMatch(/only some selected items/);
  });

  it('does not overwrite a note when related-item retrieval fails', async () => {
    const vault = setUpVault({ path: 'K.md' });
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('K', 1, [relationNote('K', ['RELATED'])]),
    ]);
    mockGetItemJSONFromRelations.mockResolvedValue(null);

    await expect(
      exportToMarkdown(exportParams(), [{ key: 'K', library: 1 }])
    ).resolves.toEqual([]);

    expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(vault.modify).not.toHaveBeenCalled();
    expect(mockNotices.join(' ')).toMatch(/No reference notes were changed/);
  });

  it('processes an ordinary item with no attachment collection', async () => {
    const vault = setUpVault();
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('K', 1, [], { attachments: undefined }),
    ]);

    await expect(
      exportToMarkdown(exportParams(), [{ key: 'K', library: 1 }])
    ).resolves.toEqual(['K.md']);

    expect(vault.create).toHaveBeenCalledWith('K.md', 'rendered note');
    expect(vault.modify).not.toHaveBeenCalled();
  });
});

describe('active-path relationship traversal', () => {
  it('terminates reciprocal note relationships and preserves the cycle edge', async () => {
    const rootURI = 'http://zotero.org/users/1/items/A';
    const relatedURI = 'http://zotero.org/users/1/items/B';
    mockGetCiteKeys.mockResolvedValue([{ key: 'A', library: 1 }]);
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('A', 1, [relationNote('A', ['B'])]),
    ]);
    relationGraph.set(relatedURI, () =>
      zoteroItem('B', 1, [relationNote('B', ['A'])])
    );
    relationGraph.set(rootURI, () =>
      // Equivalent composite identity without a URI still closes the cycle.
      ({
        ...zoteroItem('A', 1, [relationNote('A', ['B'])]),
        uri: undefined,
      })
    );

    const rendered = await renderCiteTemplate({
      database: { database: 'Zotero', port: 23119 },
      format: { template: 'template', cslStyle: 'apa' },
    } as any);
    const result = JSON.parse(rendered);
    const related = result.notes[0].relations[0];
    const cycleEdge = related.notes[0].relations[0];

    expect(related.citekey).toBe('B');
    expect(cycleEdge.citekey).toBe('A');
    expect(related.notes[0].relations).toHaveLength(1);
    expect(cycleEdge.notes[0].relations).toEqual([
      'http://zotero.org/users/1/items/B',
    ]);
    expect(mockGetItemJSONFromRelations).toHaveBeenCalledTimes(2);
  });

  it('preserves a valid acyclic chain longer than ten items', async () => {
    const keys = Array.from({ length: 13 }, (_, index) => `C${index}`);
    mockGetCiteKeys.mockResolvedValue([{ key: keys[0], library: 1 }]);
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem(keys[0], 1, [relationNote(keys[0], [keys[1]])]),
    ]);
    keys.slice(1, -1).forEach((key, index) => {
      relationGraph.set(
        `http://zotero.org/users/1/items/${keys[index + 1]}`,
        () => zoteroItem(key, 1, [relationNote(key, [keys[index + 2]])])
      );
    });
    relationGraph.set(
      `http://zotero.org/users/1/items/${keys[keys.length - 1]}`,
      () => zoteroItem(keys[keys.length - 1])
    );

    const rendered = await renderCiteTemplate({
      database: { database: 'Zotero', port: 23119 },
      format: { template: 'template', cslStyle: 'apa' },
    } as any);
    const result = JSON.parse(rendered);
    let current = result.notes[0].relations[0];
    const visited = [current.citekey];
    while (current.notes?.[0]?.relations?.length) {
      current = current.notes[0].relations[0];
      visited.push(current.citekey);
    }

    expect(visited).toEqual(keys.slice(1));
  });

  it('re-expands a shared item through separate branches', async () => {
    mockGetCiteKeys.mockResolvedValue([{ key: 'ROOT', library: 1 }]);
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('ROOT', 1, [
        relationNote('ROOT-1', ['LEFT']),
        relationNote('ROOT-2', ['RIGHT']),
      ]),
    ]);
    relationGraph.set('http://zotero.org/users/1/items/LEFT', () =>
      zoteroItem('LEFT', 1, [relationNote('LEFT', ['SHARED'])])
    );
    relationGraph.set('http://zotero.org/users/1/items/RIGHT', () =>
      zoteroItem('RIGHT', 1, [relationNote('RIGHT', ['SHARED'])])
    );
    relationGraph.set('http://zotero.org/users/1/items/SHARED', () =>
      zoteroItem('SHARED')
    );

    const rendered = await renderCiteTemplate({
      database: { database: 'Zotero', port: 23119 },
      format: { template: 'template', cslStyle: 'apa' },
    } as any);
    const result = JSON.parse(rendered);

    expect(result.notes[0].relations[0].notes[0].relations[0].citekey).toBe(
      'SHARED'
    );
    expect(result.notes[1].relations[0].notes[0].relations[0].citekey).toBe(
      'SHARED'
    );
    expect(
      (mockGetBibFromCiteKey.mock.calls as any[][]).filter(
        ([citeKey]) => citeKey.key === 'SHARED'
      )
    ).toHaveLength(2);
  });

  it('resets active traversal state for separately selected roots', async () => {
    mockGetCiteKeys.mockResolvedValue([
      { key: 'SAME', library: 1 },
      { key: 'ROOT2', library: 1 },
    ]);
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('SAME', 1, [relationNote('SAME', ['SAME'])]),
      zoteroItem('ROOT2', 1, [relationNote('ROOT2', ['SAME'])]),
    ]);
    const sameURI = 'http://zotero.org/users/1/items/SAME';
    relationGraph.set(sameURI, () =>
      zoteroItem('SAME', 1, [relationNote('SAME', [])])
    );

    const rendered = await renderCiteTemplate({
      database: { database: 'Zotero', port: 23119 },
      format: { template: 'template', cslStyle: 'apa' },
    } as any);

    expect(rendered).toContain('"citekey":"ROOT2"');
    expect(
      (mockGetBibFromCiteKey.mock.calls as any[][]).filter(
        ([citeKey]) => citeKey.key === 'SAME'
      )
    ).toHaveLength(3);
  });

  it('preserves cross-library references without passing them to the retrieval boundary', async () => {
    const crossLibraryURI = 'http://zotero.org/groups/22/items/SAME';
    mockGetCiteKeys.mockResolvedValue([{ key: 'ROOT', library: 1 }]);
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('ROOT', 1, [
        {
          uri: 'http://zotero.org/users/1/items/NOTE-ROOT',
          relations: [crossLibraryURI],
        },
      ]),
    ]);

    const rendered = await renderCiteTemplate({
      database: { database: 'Zotero', port: 23119 },
      format: { template: 'template', cslStyle: 'apa' },
    } as any);
    const result = JSON.parse(rendered);

    expect(mockGetItemJSONFromRelations).not.toHaveBeenCalled();
    expect(result.notes[0].relations).toEqual([crossLibraryURI]);
  });

  it('preserves a returned item with a conflicting library without expanding it', async () => {
    const uri = 'http://zotero.org/users/1/items/RELATED';
    mockGetCiteKeys.mockResolvedValue([{ key: 'ROOT', library: 1 }]);
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('ROOT', 1, [relationNote('ROOT', ['RELATED'])]),
    ]);
    mockGetItemJSONFromRelations.mockResolvedValue([
      zoteroItem('RELATED', 2, [relationNote('RELATED', ['DEEP'])], { uri }),
    ]);

    const rendered = await renderCiteTemplate({
      database: { database: 'Zotero', port: 23119 },
      format: { template: 'template', cslStyle: 'apa' },
    } as any);
    const result = JSON.parse(rendered);

    expect(result.notes[0].relations[0].uri).toBe(uri);
    expect(mockGetItemJSONFromRelations).toHaveBeenCalledTimes(1);
    expect(
      (mockGetBibFromCiteKey.mock.calls as any[][]).map(
        ([citeKey]) => citeKey.key
      )
    ).toEqual(['ROOT']);
  });

  it('passes URI-hint identity into recursive processing at the cycle boundary', async () => {
    const uriA = 'http://zotero.org/users/1/items/A';
    const uriB = 'http://zotero.org/users/1/items/B';
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    mockGetCiteKeys.mockResolvedValue([{ key: 'A', library: 1 }]);
    mockGetItemJSONFromCiteKeys.mockResolvedValue([
      zoteroItem('A', 1, [relationNote('A', ['B'])]),
    ]);
    relationGraph.set(uriB, () => ({
      citekey: 'B',
      libraryID: 1,
      itemKey: 'B',
      uri: undefined,
      notes: [relationNote('B', ['A'])],
    }));
    relationGraph.set(uriA, () => ({
      citekey: 'A',
      libraryID: 1,
      itemKey: 'A',
      uri: undefined,
      notes: [relationNote('A-cycle', ['B'])],
    }));

    try {
      const rendered = await renderCiteTemplate({
        database: { database: 'Zotero', port: 23119 },
        format: { template: 'template', cslStyle: 'apa' },
      } as any);
      const result = JSON.parse(rendered);

      expect(result.notes[0].relations[0].notes[0].relations[0].citekey).toBe(
        'A'
      );
      expect(mockGetItemJSONFromRelations).toHaveBeenCalledTimes(2);
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining('identity is unavailable'),
        expect.anything()
      );
    } finally {
      warn.mockRestore();
    }
  });
});
