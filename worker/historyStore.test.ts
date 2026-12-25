// @vitest-environment node
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from './index';

const BASE = 'https://manifest.d2clarity.com/api/history/store';
const WORKFLOW = '.github/workflows/update-manifest-history.yml';
const CLAIMS = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: BASE,
  repository_id: '1466546118',
  repository_owner_id: '117947315',
  ref: 'refs/heads/main',
  workflow_ref: `Database-Clarity/Manifest-Explorer/${WORKFLOW}@refs/heads/main`,
  event_name: 'schedule',
};

const github = generateKeyPairSync('rsa', { modulusLength: 2048 });
const attacker = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function token(
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
  key: KeyObject = github.privateKey,
) {
  const exp = Math.floor(Date.now() / 1000) + 300;
  const signed = `${encode({ alg: 'RS256', kid: 'k1', ...header })}.${encode({ ...CLAIMS, exp, ...claims })}`;
  return `${signed}.${sign('sha256', Buffer.from(signed), key).toString('base64url')}`;
}

const VERSIONS = {
  schema: 1,
  buckets: { TestTable: 1 },
  versions: [
    { i: 0, version: 'a' },
    { i: 1, version: 'b' },
  ],
};

let objects: Map<string, string>;

function createBucket() {
  const etagOf = (text: string) => createHash('md5').update(text).digest('hex');
  return {
    get: async (key: string) => {
      const text = objects.get(key);
      if (text === undefined) return null;
      return { etag: etagOf(text), body: new Response(text).body, text: async () => text };
    },
    put: async (
      key: string,
      value: ReadableStream | string,
      options: { onlyIf?: { etagMatches: string } },
    ) => {
      const current = objects.get(key);
      if (options.onlyIf && etagOf(current ?? '') !== options.onlyIf.etagMatches) return null;
      const text = await new Response(value).text();
      objects.set(key, text);
      return { etag: etagOf(text) };
    },
  };
}

function send(key: string, init: RequestInit & { token?: string | null } = {}) {
  const headers = new Headers(init.headers);
  if (init.token !== null) headers.set('Authorization', `Bearer ${init.token ?? token()}`);
  if (typeof init.body === 'string') {
    headers.set('Content-Length', String(Buffer.byteLength(init.body)));
    headers.set('X-Content-SHA256', createHash('sha256').update(init.body).digest('hex'));
  }
  const env = { MANIFEST_HISTORY: createBucket(), ASSETS: { fetch: vi.fn() } } as unknown as Env;
  return worker.fetch(new Request(`${BASE}/${key}`, { ...init, headers }), env, {
    waitUntil: () => undefined,
  });
}

beforeAll(() => {
  const jwk = { ...github.publicKey.export({ format: 'jwk' }), kid: 'k1' };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ keys: [jwk] })));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
beforeEach(() => {
  objects = new Map([['v1/versions.json', JSON.stringify(VERSIONS)]]);
});

describe('history store authentication', () => {
  it('accepts the updater workflow on main', async () => {
    const response = await send('v1/versions.json');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(VERSIONS);
    expect(response.headers.get('X-Object-ETag')).toBeTruthy();
  });

  it('trusts a workflow file that exists', () => {
    expect(readFileSync(WORKFLOW, 'utf8')).toContain('id-token: write');
  });

  it.each<[string, string | null]>([
    ['no token', null],
    ['a forged signature', token({}, {}, attacker.privateKey)],
    ['an unsigned token', token({}, { alg: 'none' })],
    ['an unknown key', token({}, { kid: 'k2' })],
    ['an expired token', token({ exp: 1 })],
    ['a token for another audience', token({ aud: 'https://github.com/Database-Clarity' })],
    ['another repository', token({ repository_id: '1' })],
    ['another branch', token({ ref: 'refs/heads/feature' })],
    ['another workflow', token({ workflow_ref: CLAIMS.workflow_ref.replace('update-manifest-history', 'pages') })],
    ['a pull request', token({ event_name: 'pull_request' })],
  ])('rejects %s', async (_name, value) => {
    const response = await send('v1/versions.json', { token: value });
    expect(response.status).toBe(401);
  });

  it('downloads the signing keys once, even when unknown keys are presented', () => {
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('history store writes', () => {
  const put = (key: string, body: string, headers?: HeadersInit) =>
    send(key, { method: 'PUT', body, headers });

  it.each([
    ['v1/buckets/TestTable/00.json.gz', 200],
    ['v1/releases/2.json.gz', 200],
    ['v1/releases/1.json.gz', 409],
    ['updater/snapshots/2/TestTable.json.gz', 200],
    ['updater/snapshots/1/TestTable.json.gz', 200],
    ['v1/latest-snapshot/TestTable.json.gz', 403],
    ['v1/anything-else.json', 400],
  ])('PUT %s -> %i', async (key, status) => {
    expect((await put(key, 'data')).status).toBe(status);
    expect(objects.has(key)).toBe(status === 200);
  });

  it('never overwrites a snapshot of a committed version', async () => {
    objects.set('updater/snapshots/1/TestTable.json.gz', 'original');
    expect((await put('updater/snapshots/1/TestTable.json.gz', 'changed')).status).toBe(409);
  });

  it('does not support deletion', async () => {
    expect((await send('v1/versions.json', { method: 'DELETE' })).status).toBe(405);
  });

  const next = { i: 2, version: 'c' };
  it.each<[string, object, number]>([
    ['one appended version', { versions: [...VERSIONS.versions, next] }, 200],
    ['a new snapshots map', { snapshots: { TestTable: 1 } }, 200],
    ['a removed version', { versions: VERSIONS.versions.slice(0, 1) }, 422],
    ['a changed version', { versions: [{ i: 0, version: 'x' }, VERSIONS.versions[1], next] }, 422],
    ['two appended versions', { versions: [...VERSIONS.versions, next, { i: 3, version: 'd' }] }, 422],
    ['a skipped index', { versions: [...VERSIONS.versions, { i: 3, version: 'c' }] }, 422],
    ['a changed bucket count', { buckets: { TestTable: 64 } }, 422],
  ])('commit with %s', async (_name, change, status) => {
    const etag = (await send('v1/versions.json')).headers.get('X-Object-ETag') ?? '';
    const body = JSON.stringify({ ...VERSIONS, ...change });
    const response = await put('v1/versions.json', body, { 'X-Expected-ETag': etag });
    expect(response.status).toBe(status);
    expect(objects.get('v1/versions.json') === body).toBe(status === 200);
  });

  it('refuses a commit based on an outdated read', async () => {
    const body = JSON.stringify({ ...VERSIONS, versions: [...VERSIONS.versions, next] });
    expect((await put('v1/versions.json', body, { 'X-Expected-ETag': 'old' })).status).toBe(412);
  });
});
