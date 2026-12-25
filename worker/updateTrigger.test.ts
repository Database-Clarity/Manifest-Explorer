// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { triggerUpdateIfNeeded } from './updateTrigger';

let objects: Map<string, string>;
let live: string;
let githubStatus: number;
let dispatches: { url: string; init: RequestInit }[];

const env = (token: string | undefined = 'token') => ({
  GITHUB_DISPATCH_TOKEN: token,
  MANIFEST_HISTORY: {
    get: async (key: string) => {
      const text = objects.get(key);
      return text === undefined ? null : { text: async () => text };
    },
    put: async (key: string, value: string) => objects.set(key, value),
  },
});
const state = () => JSON.parse(objects.get('updater/trigger.json') ?? 'null');

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
  objects = new Map([['v1/versions.json', JSON.stringify({ versions: [{ version: 'v0' }, { version: 'v1' }] })]]);
  live = 'v1';
  githubStatus = 200;
  dispatches = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('bungie.net')) return Response.json({ Response: { version: live } });
    if (init.method === 'POST') dispatches.push({ url, init });
    return new Response(null, { status: githubStatus });
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('triggerUpdateIfNeeded', () => {
  it('stays off without a token', async () => {
    live = 'v2';
    await triggerUpdateIfNeeded({ ...env(), GITHUB_DISPATCH_TOKEN: undefined });
    expect(dispatches).toEqual([]);
    expect(state()).toBeNull();
  });

  it.each(['v1', 'v0'])('starts nothing when %s is already recorded', async (version) => {
    live = version;
    await triggerUpdateIfNeeded(env());
    expect(dispatches).toEqual([]);
    expect(state()).toEqual({ checkedAt: '2027-01-01T00:00:00.000Z', error: null });
  });

  it('starts a new version once, and again only after six hours', async () => {
    live = 'v2';
    await triggerUpdateIfNeeded(env());
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]?.url).toMatch(/update-manifest-history\.yml\/dispatches$/);
    expect(dispatches[0]?.init.body).toBe('{"ref":"main"}');

    vi.advanceTimersByTime(10 * 60_000);
    await triggerUpdateIfNeeded(env());
    expect(dispatches).toHaveLength(1);

    vi.advanceTimersByTime(6 * 3_600_000);
    await triggerUpdateIfNeeded(env());
    expect(dispatches).toHaveLength(2);
  });

  it('starts a newer version right away', async () => {
    live = 'v2';
    await triggerUpdateIfNeeded(env());
    live = 'v3';
    await triggerUpdateIfNeeded(env());
    expect(dispatches).toHaveLength(2);
  });

  it('records a rejected token even when there is nothing to start, then recovers', async () => {
    githubStatus = 401;
    await triggerUpdateIfNeeded(env());
    expect(state().error).toBe('GitHub answered HTTP 401');
    live = 'v2';
    await triggerUpdateIfNeeded(env());
    expect(state().startedVersion).toBeUndefined();
    githubStatus = 200;
    await triggerUpdateIfNeeded(env());
    expect(state()).toMatchObject({ error: null, startedVersion: 'v2' });
  });
});
