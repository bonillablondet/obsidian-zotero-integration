import { getCAYWJSON } from '../cayw';
import { Queue, ZQueue } from '../queue';

const mockRequest = jest.fn();
const mockNotices: string[] = [];
const mockShowWindow = jest.fn();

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
  getCurrentWindow: () => ({ show: mockShowWindow }),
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
jest.mock('../jsonRPC', () => ({ getBibFromCiteKeys: jest.fn() }));

beforeEach(() => {
  mockRequest.mockReset();
  mockNotices.length = 0;
  mockShowWindow.mockClear();
  (global as any).app = {};
});

describe('queue ownership', () => {
  it('releases exactly once after successful and rejected jobs, and keeps duplicate detection strict', async () => {
    const queue = new Queue(1);
    const end = jest.spyOn(queue, 'end');

    await expect(queue.run(async () => 'ok')).resolves.toBe('ok');
    expect(end).toHaveBeenCalledTimes(1);

    end.mockClear();
    await expect(
      queue.run(async () => {
        throw new Error('request failed');
      })
    ).rejects.toThrow('request failed');
    expect(end).toHaveBeenCalledTimes(1);
    expect(queue.stat()).toMatchObject({ running: 0, waiting: 0 });
    expect(() => queue.end('never-acquired')).toThrow();
  });

  it('recovers from malformed and rejected CAYW responses, then completes a later request', async () => {
    mockRequest
      .mockResolvedValueOnce('ready')
      .mockResolvedValueOnce('{ malformed')
      .mockRejectedValueOnce(new Error('stub request rejected'))
      .mockResolvedValueOnce('{"items":[]}');

    await expect(
      getCAYWJSON({ database: 'Zotero', port: 23119 } as any)
    ).resolves.toBeNull();
    expect(ZQueue.stat()).toMatchObject({ running: 0, waiting: 0 });

    await expect(
      getCAYWJSON({ database: 'Zotero', port: 23119 } as any)
    ).resolves.toBeNull();
    expect(ZQueue.stat()).toMatchObject({ running: 0, waiting: 0 });

    await expect(
      getCAYWJSON({ database: 'Zotero', port: 23119 } as any)
    ).resolves.toEqual([]);
    expect(ZQueue.stat()).toMatchObject({ running: 0, waiting: 0 });
    expect(mockRequest).toHaveBeenCalledTimes(4);
    expect(mockNotices).toHaveLength(2);
  });
});
