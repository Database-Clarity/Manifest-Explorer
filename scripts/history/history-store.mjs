/**
 * Where update-live-manifest.mjs reads and writes history objects.
 *
 * A store has two methods:
 *   get(key)                        -> { bytes, etag } | null when missing
 *   put(key, bytes, { expectedEtag }) -> void; expectedEtag makes it conditional
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Also the OIDC audience; must match AUDIENCE in worker/historyStore.ts. */
export const STORE_URL = 'https://manifest.d2clarity.com/api/history/store';

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 120_000;
const TOKEN_REFRESH_MARGIN_MS = 60_000;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run a request until it succeeds, retrying network errors, 429, and 5xx with
 * backoff. `send` returns a Response; its body is read here so that a
 * connection dropped halfway through a download is retried too.
 */
export async function requestWithRetry(send, { accept = [], retryDelayMs = 1000 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let failure;
    try {
      const response = await send(attempt);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (response.ok || accept.includes(response.status)) {
        return { status: response.status, headers: response.headers, bytes };
      }
      failure = new Error(
        `HTTP ${response.status} from ${response.url || 'server'}: ` +
          bytes.toString('utf8').replace(/\s+/g, ' ').slice(0, 300),
      );
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable) throw Object.assign(failure, { final: true });
    } catch (error) {
      if (error.final) throw error;
      failure = error;
    }
    if (attempt >= MAX_ATTEMPTS) throw failure;
    await sleep(retryDelayMs * 2 ** (attempt - 1));
  }
}

/** Fetches this workflow run's OIDC token, renewing it before it expires. */
export function createGitHubTokenSource(env = process.env) {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !requestToken) {
    throw new Error(
      'No GitHub OIDC token is available. Run this in the "Update manifest history" ' +
        'workflow (it needs `id-token: write`), or pass --store-dir for a local copy.',
    );
  }
  let current = null;
  const refresh = async () => {
    const { bytes } = await requestWithRetry(() =>
      fetch(`${url}&audience=${encodeURIComponent(STORE_URL)}`, {
        headers: { Authorization: `Bearer ${requestToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
    const token = JSON.parse(bytes.toString('utf8')).value;
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return { token, renewAt: exp * 1000 - TOKEN_REFRESH_MARGIN_MS };
  };
  return async () => {
    if (!current || Date.now() >= (await current).renewAt) current = refresh();
    try {
      return (await current).token;
    } catch (error) {
      current = null;
      throw error;
    }
  };
}

/** The production store: the authenticated route on the Manifest Explorer Worker. */
export function createWorkerStore({ url = STORE_URL, getToken, retryDelayMs }) {
  const request = (key, init, accept) =>
    requestWithRetry(
      async () =>
        fetch(`${url}/${key}`, {
          ...init,
          headers: { ...init.headers, Authorization: `Bearer ${await getToken()}` },
          redirect: 'error',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      { accept, retryDelayMs },
    );

  const get = async (key) => {
    const { status, headers, bytes } = await request(key, {}, [404]);
    if (status !== 404) {
      const etag = headers.get('X-Object-ETag');
      // Guards against an SPA page or proxy answering 200 in the Worker's place.
      if (!etag) throw new Error(`Response for ${key} did not come from the history store`);
      return { bytes, etag };
    }
    if (!bytes.toString('utf8').includes('"Not found"')) {
      throw new Error(`Unexpected 404 for ${key}; is the store route deployed?`);
    }
    return null;
  };

  return {
    get,
    async put(key, bytes, { expectedEtag } = {}) {
      const { status } = await request(
        key,
        {
          method: 'PUT',
          body: bytes,
          headers: {
            'X-Content-SHA256': sha256(bytes),
            ...(expectedEtag ? { 'X-Expected-ETag': expectedEtag } : {}),
          },
        },
        [412],
      );
      // A retry after a lost response sees its own earlier write as a conflict.
      if (status === 412 && !(await get(key))?.bytes.equals(bytes)) {
        throw new Error(`${key} was changed by someone else during this run`);
      }
    },
  };
}

/** A directory with the same layout as the bucket, for tests and rehearsals. */
export function createDirectoryStore(directory) {
  const fileFor = (key) => path.join(directory, ...key.split('/'));
  const get = async (key) => {
    const file = fileFor(key);
    if (!existsSync(file)) return null;
    const bytes = readFileSync(file);
    return { bytes, etag: sha256(bytes) };
  };
  return {
    get,
    async put(key, bytes, { expectedEtag } = {}) {
      if (expectedEtag && (await get(key))?.etag !== expectedEtag) {
        throw new Error(`${key} was changed by someone else during this run`);
      }
      mkdirSync(path.dirname(fileFor(key)), { recursive: true });
      writeFileSync(fileFor(key), bytes);
    },
  };
}
