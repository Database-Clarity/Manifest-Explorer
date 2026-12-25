// @vitest-environment node
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeEntryDates, encodeEntryDates } from './entry-dates-codec.mjs';
import { createWorkerStore } from './history-store.mjs';
import { describeTriggerProblem, update } from './update-live-manifest.mjs';

const DATE = '2026-01-01T00:00:00.000Z';
const item = (name, extra) => ({ displayProperties: { name }, index: 1, ...extra });

let objects;
let writes;
let live;

/** In-memory store that can fail from the nth write on. */
function memoryStore({ failAfter = Infinity } = {}) {
  return {
    async get(key) {
      const bytes = objects.get(key);
      return bytes ? { bytes, etag: String(bytes.length) } : null;
    },
    async put(key, bytes) {
      if (writes.length >= failAfter) throw new Error('connection lost');
      writes.push(key);
      objects.set(key, Buffer.from(bytes));
    },
  };
}

function read(key) {
  const bytes = objects.get(key);
  return bytes && JSON.parse((key.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8'));
}

const seedJson = (key, value) =>
  objects.set(key, key.endsWith('.gz') ? gzipSync(JSON.stringify(value)) : Buffer.from(JSON.stringify(value)));

/** Published state without the timestamps of the run. */
function publishedState() {
  const state = {};
  for (const key of [...objects.keys()].filter((name) => name.endsWith('.json.gz')).sort()) {
    state[key] = { ...read(key), date: undefined };
  }
  const index = read('v1/versions.json');
  state.versions = index.versions.map((version) => ({ ...version, date: undefined }));
  state.snapshots = index.snapshots;
  state.dates = decodeEntryDates(gunzipSync(objects.get('v1/entry-dates.bin.gz'))).tables;
  return state;
}

beforeEach(() => {
  writes = [];
  const added = (name) => [{ v: 0, k: 'a', d: [[1, '/displayProperties', { name }]] }];
  const dated = { firstVersionIndex: 0, lastVersionIndex: 0, firstInferred: false };
  objects = new Map();
  seedJson('v1/versions.json', {
    schema: 1,
    generatedAt: DATE,
    buckets: { Items: 1, Old: 1 },
    versions: [{ i: 0, id: 'seed', version: 'v0', date: DATE, source: 'sqlite' }],
  });
  seedJson('v1/latest-snapshot/Items.json.gz', { 1: item('One'), 2: item('Two'), 3: item('Three') });
  seedJson('v1/latest-snapshot/Old.json.gz', { 9: item('Nine') });
  seedJson('v1/buckets/Items/00.json.gz', { 1: added('One'), 2: added('Two'), 3: added('Three') });
  seedJson('v1/buckets/Old/00.json.gz', { 9: added('Nine') });
  objects.set(
    'v1/entry-dates.bin.gz',
    gzipSync(
      encodeEntryDates({
        versionDates: [Date.parse(DATE)],
        tables: new Map([
          ['Items', new Map([1, 2, 3].map((hash) => [hash, dated]))],
          ['Old', new Map([[9, dated]])],
        ]),
      }),
    ),
  );

  live = {
    version: 'v1',
    tables: { Items: { 1: item('One'), 2: item('Second'), 4: item('Four') }, Old: { 9: item('Nine') } },
  };
  vi.stubGlobal('fetch', async (url) => {
    if (String(url).endsWith('/Manifest/')) {
      const en = Object.fromEntries(Object.keys(live.tables).map((table) => [table, `/t/${table}`]));
      return Response.json({
        Response: { version: live.version, jsonWorldComponentContentPaths: { en } },
      });
    }
    return Response.json(live.tables[String(url).split('/').at(-1)]);
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('update', () => {
  it('records added, modified, and removed definitions and commits last', async () => {
    expect(await update({ store: memoryStore() })).toMatch(/^Recorded v1 \(index 1\).*\+1 ~1 -1/);

    const bucket = read('v1/buckets/Items/00.json.gz');
    expect(bucket[1]).toHaveLength(1);
    expect(bucket[2][1]).toEqual({ v: 1, k: 'm', d: [[0, '/displayProperties/name', 'Two', 'Second']] });
    expect(bucket[3][1]).toMatchObject({ v: 1, k: 'r' });
    expect(bucket[4][0]).toMatchObject({ v: 1, k: 'a' });
    expect(read('v1/releases/1.json.gz').totals).toEqual({ a: 1, m: 1, r: 1, u: 0, c: 0 });
    expect(read('v1/versions.json').snapshots).toEqual({ Items: 1, Old: null });
    expect(writes.slice(-2)).toEqual(['v1/versions.json', 'updater/last-check.json']);
  });

  it('uses the stored snapshot for the version after that', async () => {
    await update({ store: memoryStore() });
    live = { ...live, version: 'v2', tables: { ...live.tables, Items: { 1: item('One'), 2: item('Second') } } };
    expect(await update({ store: memoryStore() })).toMatch(/\+0 ~0 -1/);
  });

  it('proves it can write even when nothing changed', async () => {
    live.version = 'v0';
    expect(await update({ store: memoryStore() })).toBe('Already up to date (v0); stored 0 missing baselines');
    writes = [];
    expect(await update({ store: memoryStore() })).toBe('Already up to date (v0)');
    expect(writes).toEqual(['updater/last-check.json']);
    await expect(update({ store: memoryStore({ failAfter: 0 }) })).rejects.toThrow('connection lost');
  });

  it('writes nothing in a dry run', async () => {
    expect(await update({ store: memoryStore(), dryRun: true })).toMatch(/^Dry run/);
    expect(writes).toEqual([]);
  });

  it('recovers from an interruption at any write', async () => {
    const seed = new Map(objects);
    await update({ store: memoryStore() });
    const expected = publishedState();
    const total = writes.length;

    for (let failAfter = 0; failAfter < total; failAfter += 1) {
      objects = new Map(seed);
      writes = [];
      await expect(update({ store: memoryStore({ failAfter }) })).rejects.toThrow('connection lost');
      await update({ store: memoryStore() });
      expect(publishedState(), `interrupted after ${failAfter} writes`).toEqual(expected);
    }
  });

  it('leaves no trace of an interrupted version that Bungie replaced', async () => {
    const seed = new Map(objects);
    const second = { version: 'v2', tables: { ...live.tables, Items: { 1: item('Uno'), 2: item('Two'), 3: item('Three') } } };
    const first = { ...live, tables: { ...live.tables, Old: { 9: item('Changed') } } };

    live = second;
    await update({ store: memoryStore() });
    const expected = publishedState();

    objects = new Map(seed);
    writes = [];
    live = first;
    await expect(update({ store: memoryStore({ failAfter: 6 }) })).rejects.toThrow();
    live = second;
    await update({ store: memoryStore() });
    const state = publishedState();
    // The abandoned snapshot stays behind, but nothing refers to it.
    delete state['updater/snapshots/1/Old.json.gz'];
    expect(state).toEqual(expected);
  });

  it('records the entries of a table that Bungie dropped as removed', async () => {
    delete live.tables.Old;
    expect(await update({ store: memoryStore() })).toMatch(/\+1 ~1 -2/);
  });

  it('stores missing baselines while the recorded version is still live', async () => {
    objects.delete('v1/latest-snapshot/Old.json.gz');
    live.version = 'v0';
    expect(await update({ store: memoryStore() })).toContain('stored 1 missing baselines');
    live = { version: 'v1', tables: { ...live.tables, Old: { 9: item('Changed') } } };
    await update({ store: memoryStore() });
    expect(read('v1/releases/1.json.gz').tables.Old).toEqual({ m: [[9, 'Changed', '', '', 0, 1]] });
  });

  it('does not report a table without a baseline as entirely new', async () => {
    objects.delete('v1/latest-snapshot/Old.json.gz');
    expect(await update({ store: memoryStore() })).toMatch(/\+1 ~1 -1.*not compared, no baseline: Old/);
    expect(read('v1/versions.json').snapshots.Old).toBe(1);
  });
});

describe('describeTriggerProblem', () => {
  const now = Date.parse('2027-01-01T12:00:00Z');
  it.each([
    ['is fine before the trigger is switched on', null, ''],
    ['is fine after a recent check', { checkedAt: '2027-01-01T11:50:00Z', error: null }, ''],
    ['reports a failing check', { checkedAt: '2027-01-01T11:50:00Z', error: 'HTTP 401' }, 'HTTP 401'],
    ['reports a silent trigger', { checkedAt: '2027-01-01T05:00:00Z', error: null }, 'last ran at'],
    ['reports an unreadable time', { error: null }, 'last ran at'],
  ])('%s', async (_name, state, expected) => {
    if (state) seedJson('updater/trigger.json', state);
    const problem = await describeTriggerProblem(memoryStore(), now);
    if (expected) expect(problem).toContain(expected);
    else expect(problem).toBe('');
  });
});

describe('createWorkerStore', () => {
  const store = createWorkerStore({ url: 'https://x.test', getToken: async () => 't', retryDelayMs: 0 });
  const respondWith = (...responses) => {
    const mock = vi.fn(async () => responses.shift());
    vi.stubGlobal('fetch', mock);
    return mock;
  };
  const stored = (text) => new Response(text, { headers: { 'X-Object-ETag': 'e' } });

  it('retries server errors but not rejections', async () => {
    respondWith(new Response('', { status: 503 }), stored('hi'));
    expect((await store.get('k')).bytes.toString()).toBe('hi');
    const denied = respondWith(new Response('no', { status: 401 }));
    await expect(store.get('k')).rejects.toThrow('HTTP 401');
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it('does not mistake another page for a stored or missing object', async () => {
    respondWith(new Response('<html>'));
    await expect(store.get('k')).rejects.toThrow('did not come from the history store');
    respondWith(new Response('<html>', { status: 404 }));
    await expect(store.get('k')).rejects.toThrow('is the store route deployed?');
    respondWith(Response.json({ error: 'Not found' }, { status: 404 }));
    expect(await store.get('k')).toBeNull();
  });

  it('accepts a conflict caused by its own earlier attempt', async () => {
    respondWith(new Response('', { status: 503 }), new Response('', { status: 412 }), stored('new'));
    await store.put('k', Buffer.from('new'), { expectedEtag: 'e' });
    respondWith(new Response('', { status: 412 }), stored('other'));
    await expect(store.put('k', Buffer.from('new'), { expectedEtag: 'e' })).rejects.toThrow('changed by someone else');
  });
});
