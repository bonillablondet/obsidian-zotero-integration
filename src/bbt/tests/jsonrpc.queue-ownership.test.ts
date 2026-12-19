import { getCiteKeyExport } from '../jsonRPC';
import { ZQueue } from '../queue';

const mockRequest = jest.fn();
const mockNotices: string[] = [];

jest.mock(
  'obsidian',
  () => ({
    Notice: class Notice {
      constructor(message: string) {
        mockNotices.push(message);
      }
    },
    htmlToMarkdown: (value: string) => value,
    moment: require('moment'),
    request: (...args: any[]) => mockRequest(...args),
  }),
  { virtual: true }
);
jest.mock('../../helpers', () => ({
  padNumber: (value: number) => String(value),
}));
jest.mock('../helpers', () => ({
  defaultHeaders: {},
  getPort: () => '23119',
}));
jest.mock('../LoadingModal', () => ({
  LoadingModal: class LoadingModal {
    open() {}
    close() {}
  },
}));
jest.mock('../cayw', () => ({
  getCiteKeyFromAny: jest.fn(),
  isZoteroRunning: jest.fn(),
}));

beforeEach(() => {
  mockRequest.mockReset();
  mockNotices.length = 0;
  (global as any).app = {};
});

it('releases its slot once for malformed export data and permits a successful follow-up', async () => {
  mockRequest
    .mockResolvedValueOnce('{ malformed')
    .mockResolvedValueOnce('[{"citation-key":"K","title":"Title"}]');

  await expect(
    getCiteKeyExport({ database: 'Zotero', port: 23119 } as any, '1', 'Group')
  ).resolves.toBeNull();
  expect(ZQueue.stat()).toMatchObject({ running: 0, waiting: 0 });

  await expect(
    getCiteKeyExport({ database: 'Zotero', port: 23119 } as any, '1', 'Group')
  ).resolves.toEqual([{ libraryID: 1, citekey: 'K', title: 'Title' }]);
  expect(ZQueue.stat()).toMatchObject({ running: 0, waiting: 0 });
  expect(mockRequest).toHaveBeenCalledTimes(2);
  expect(mockNotices).toHaveLength(1);
});
