import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeEntryDates as decodeReference } from '../../scripts/history/entry-dates-codec.mjs';
import { decodeEntryDates, encodeEntryDates } from './entryDates';
import { fetchEntryDatePayload } from './worker';

const bytes = encodeEntryDates({
  versionDates: [0, 1_700_000_000_000],
  tables: new Map([
    ['First', new Map(Array.from({ length: 17 }, (_, i) => [i * 239_000_000, {
      firstVersionIndex: i % 3 ? 4094 - i : -1,
      lastVersionIndex: i % 5 ? i : -1,
      firstInferred: i % 2 === 0,
    }]))],
    ['Last', new Map([[0xffff_ffff, {
      firstVersionIndex: -1, lastVersionIndex: 4094, firstInferred: true,
    }]])],
  ]),
});

afterEach(() => vi.unstubAllGlobals());

describe('EDAT packed records', () => {
  it('matches the reference codec at every bit offset and on a sliced input buffer', () => {
    const padded = new Uint8Array(bytes.length + 7);
    padded.set(bytes, 3);
    expect(decodeEntryDates(padded.subarray(3, 3 + bytes.length))).toEqual(decodeReference(bytes));
  });

  it('rejects truncated records even if more bytes exist outside the input view', () => {
    expect(() => decodeEntryDates(bytes.subarray(0, -1))).toThrow('Truncated EDAT date records');
    expect(() => decodeEntryDates(bytes.subarray(0, -4))).toThrow(/Truncated EDAT/);
  });
});

describe('EDAT transfer', () => {
  it('requests gzip and decompresses it inside the browser worker', async () => {
    const raw = new Response(Uint8Array.from(bytes)).body!;
    const gzip = await new Response(raw.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    const fetch = vi.fn(async () => new Response(gzip));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchEntryDatePayload('/api/history/entry-dates?v=7')).toEqual(decodeReference(bytes));
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/history/entry-dates?v=7&fmt=gz');
  });

  it('retries the raw representation after a successful response with non-gzip bytes', async () => {
    const fetch = vi.fn(async () => new Response(Uint8Array.from(bytes)));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchEntryDatePayload('/api/history/entry-dates')).toEqual(decodeReference(bytes));
    expect(fetch.mock.calls).toEqual([
      ['/api/history/entry-dates?fmt=gz'],
      ['/api/history/entry-dates'],
    ]);
  });

  it('uses the raw representation when browser decompression is unavailable', async () => {
    const fetch = vi.fn(async () => new Response(Uint8Array.from(bytes)));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('DecompressionStream', undefined);
    expect(await fetchEntryDatePayload('/api/history/entry-dates')).toEqual(decodeReference(bytes));
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/history/entry-dates');
  });
});
