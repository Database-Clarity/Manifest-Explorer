/**
 * Authenticated read/write access to the manifest-history bucket for the
 * GitHub Actions updater, at `/api/history/store/{key}`.
 *
 * There is no stored secret. GitHub signs a short-lived OIDC token for every
 * workflow run; this route accepts it only when it was issued to this exact
 * repository, workflow file, and branch. The Worker then performs the R2 call
 * through its own binding.
 *
 * What an accepted caller may do is deliberately narrow: read and write the
 * known history keys, never delete, never change a committed version, and
 * only ever append one version at a time to `v1/versions.json`.
 */

// ---------------------------------------------------------------------------
// Minimal R2 types
// ---------------------------------------------------------------------------

interface StoreObject {
  readonly etag: string;
  readonly body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}

export interface StoreBucket {
  get(key: string): Promise<StoreObject | null>;
  put(
    key: string,
    value: ReadableStream<Uint8Array> | string,
    options: {
      httpMetadata: Record<string, string>;
      sha256: string;
      onlyIf?: { etagMatches: string };
    },
  ): Promise<{ readonly etag: string } | null>;
}

// ---------------------------------------------------------------------------
// Trust policy
// ---------------------------------------------------------------------------

const ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const AUDIENCE = 'https://manifest.d2clarity.com/api/history/store';

/**
 * The numeric IDs survive renames and cannot be claimed by someone who later
 * registers an abandoned name. `workflow_ref` pins both file and branch.
 */
const REQUIRED_CLAIMS: Record<string, string> = {
  iss: ISSUER,
  aud: AUDIENCE,
  repository_id: '1466546118',
  repository_owner_id: '117947315',
  ref: 'refs/heads/main',
  workflow_ref:
    'Database-Clarity/Manifest-Explorer/.github/workflows/update-manifest-history.yml@refs/heads/main',
};
const ALLOWED_EVENTS = new Set(['schedule', 'workflow_dispatch']);
const CLOCK_SKEW_SECONDS = 30;

const STORE_PREFIX = '/api/history/store/';
const VERSIONS_KEY = 'v1/versions.json';

/** Keys the updater may touch. Group 1 is a version index where one applies. */
const TABLE = '[A-Za-z0-9_]{1,96}';
const PLAIN_KEYS = [
  /^v1\/versions\.json$/,
  /^v1\/entry-dates\.bin\.gz$/,
  new RegExp(`^v1/buckets/${TABLE}/[0-9a-f]{2,3}\\.json\\.gz$`),
  /^updater\/entry-dates\/\d{1,6}\.bin\.gz$/,
  /^updater\/(?:pending|last-check)\.json$/,
];
const READ_ONLY_KEYS = [
  new RegExp(`^v1/latest-snapshot/${TABLE}\\.json\\.gz$`),
  /^updater\/trigger\.json$/,
];
const VERSIONED_KEYS = [
  /^v1\/releases\/(\d{1,6})\.json\.gz$/,
  new RegExp(`^updater/snapshots/(\\d{1,6})/${TABLE}\\.json\\.gz$`),
];

const SHA256_RE = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

export function isStorePath(pathname: string): boolean {
  return pathname.startsWith(STORE_PREFIX);
}

export async function handleStoreRequest(
  request: Request,
  pathname: string,
  bucket: StoreBucket,
): Promise<Response> {
  const rejection = await verifyGitHubToken(request.headers.get('Authorization'));
  if (rejection) {
    console.warn(JSON.stringify({ event: 'history-store-denied', reason: rejection }));
    return reply(401, { error: 'Unauthorized', reason: rejection });
  }

  const key = pathname.slice(STORE_PREFIX.length);
  const versioned = VERSIONED_KEYS.map((pattern) => pattern.exec(key)).find(Boolean);
  const writable = Boolean(versioned) || PLAIN_KEYS.some((pattern) => pattern.test(key));
  if (!writable && !READ_ONLY_KEYS.some((pattern) => pattern.test(key))) {
    return reply(400, { error: 'Key is not part of the history layout' });
  }

  try {
    if (request.method === 'GET') return await readObject(key, bucket);
    if (request.method !== 'PUT') return reply(405, { error: 'Method not allowed' });
    if (!writable) return reply(403, { error: 'Key is read-only' });

    const sha256 = request.headers.get('X-Content-SHA256') ?? '';
    if (!SHA256_RE.test(sha256)) return reply(400, { error: 'X-Content-SHA256 is required' });
    if (key === VERSIONS_KEY) return await commitVersions(request, sha256, bucket);

    if (versioned) {
      const next = await nextVersionIndex(bucket);
      const index = Number(versioned[1]);
      // A snapshot missing from the newest version may still be filled in.
      const fillsGap =
        index === next - 1 && key.startsWith('updater/') && !(await bucket.get(key));
      if (index !== next && !fillsGap) {
        return reply(409, { error: `Only version ${next} may be written` });
      }
    }
    if (!request.body || !request.headers.get('Content-Length')) {
      return reply(411, { error: 'A body with Content-Length is required' });
    }
    // The body streams straight into R2, which checks it against the SHA-256.
    const stored = await bucket.put(key, request.body as ReadableStream<Uint8Array>, {
      httpMetadata: metadataFor(key),
      sha256,
    });
    return reply(200, { etag: stored?.etag });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: 'history-store-error', key, error: message }));
    return reply(503, { error: 'History storage unavailable', reason: message });
  }
}

async function readObject(key: string, bucket: StoreBucket): Promise<Response> {
  const object = await bucket.get(key);
  if (!object) return reply(404, { error: 'Not found' });
  // Stored bytes are returned untouched, without Content-Encoding, so neither
  // the edge nor the client decompresses them. The validator travels in its own
  // header because the edge may weaken or drop ETag.
  return new Response(object.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Object-ETag': object.etag,
    },
  });
}

/** `v1/versions.json` is the commit point: append-only, compare-and-swap. */
async function commitVersions(
  request: Request,
  sha256: string,
  bucket: StoreBucket,
): Promise<Response> {
  const current = await bucket.get(VERSIONS_KEY);
  if (!current) return reply(409, { error: 'History has not been bootstrapped' });
  if (request.headers.get('X-Expected-ETag') !== current.etag) {
    return reply(412, { error: 'versions.json changed since it was read' });
  }
  const body = await request.text();
  const problem = describeInvalidAppend(await current.text(), body);
  if (problem) return reply(422, { error: problem });

  const stored = await bucket.put(VERSIONS_KEY, body, {
    httpMetadata: metadataFor(VERSIONS_KEY),
    sha256,
    onlyIf: { etagMatches: current.etag },
  });
  return stored
    ? reply(200, { etag: stored.etag })
    : reply(412, { error: 'versions.json changed since it was read' });
}

interface VersionIndex {
  schema: number;
  buckets: Record<string, number>;
  versions: { i: number; version?: string }[];
}

function describeInvalidAppend(currentText: string, nextText: string): string | null {
  const current = JSON.parse(currentText) as VersionIndex;
  let next: VersionIndex;
  try {
    next = JSON.parse(nextText) as VersionIndex;
  } catch {
    return 'versions.json is not valid JSON';
  }
  if (next?.schema !== 1 || !Array.isArray(next.versions) || !next.buckets) {
    return 'versions.json has an invalid shape';
  }
  const count = current.versions.length;
  const added = next.versions[count];
  // Appending nothing is allowed: it updates the `snapshots` map alone.
  if (next.versions.length > count + 1) return 'Only one version may be appended';
  if (added && (!added.version || added.i !== (current.versions[count - 1]?.i ?? -1) + 1)) {
    return 'The appended version is invalid';
  }
  if (JSON.stringify(next.versions.slice(0, count)) !== JSON.stringify(current.versions)) {
    return 'Existing versions must not change';
  }
  for (const [table, size] of Object.entries(current.buckets)) {
    if (next.buckets[table] !== size) return `Bucket count of ${table} must not change`;
  }
  return null;
}

async function nextVersionIndex(bucket: StoreBucket): Promise<number> {
  const object = await bucket.get(VERSIONS_KEY);
  if (!object) throw new Error('History has not been bootstrapped');
  const { versions } = JSON.parse(await object.text()) as VersionIndex;
  return (versions[versions.length - 1]?.i ?? -1) + 1;
}

function metadataFor(key: string): Record<string, string> {
  return {
    contentType: key.endsWith('.bin.gz')
      ? 'application/octet-stream'
      : 'application/json; charset=utf-8',
    cacheControl: 'public, max-age=300',
    ...(key.endsWith('.gz') ? { contentEncoding: 'gzip' } : {}),
  };
}

function reply(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

// ---------------------------------------------------------------------------
// GitHub OIDC verification
// ---------------------------------------------------------------------------

type SigningKey = JsonWebKey & { kid?: string };

const JWKS_REFRESH_INTERVAL_MS = 60_000;
let signingKeys = new Map<string, CryptoKey>();
let signingKeysFetchedAt = Number.NEGATIVE_INFINITY;

/** Returns null when the token is acceptable, otherwise why it is not. */
async function verifyGitHubToken(authorization: string | null): Promise<string | null> {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization ?? '')?.[1];
  if (!token) return 'missing bearer token';
  const [rawHeader = '', rawPayload = '', rawSignature = ''] = token.split('.');

  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    header = JSON.parse(decodeText(rawHeader));
    claims = JSON.parse(decodeText(rawPayload));
    signature = decodeBase64Url(rawSignature);
  } catch {
    return 'malformed token';
  }
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') {
    return 'unsupported token';
  }

  // Cheap claim checks first, so junk never causes a key download.
  for (const [name, expected] of Object.entries(REQUIRED_CLAIMS)) {
    if (claims[name] !== expected) return `claim ${name} does not match`;
  }
  if (!ALLOWED_EVENTS.has(String(claims.event_name))) return 'claim event_name does not match';
  const now = Date.now() / 1000;
  if (typeof claims.exp !== 'number' || claims.exp < now - CLOCK_SKEW_SECONDS) {
    return 'token expired';
  }
  if (typeof claims.nbf === 'number' && claims.nbf > now + CLOCK_SKEW_SECONDS) {
    return 'token not valid yet';
  }

  let key: CryptoKey | undefined;
  try {
    key = await findSigningKey(header.kid);
  } catch (error) {
    return `signing keys unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!key) return 'unknown signing key';
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    signature,
    new TextEncoder().encode(`${rawHeader}.${rawPayload}`),
  );
  return valid ? null : 'invalid signature';
}

async function findSigningKey(kid: string): Promise<CryptoKey | undefined> {
  const known = signingKeys.get(kid);
  // GitHub rotates keys, so an unknown ID triggers a refresh, but at most once
  // a minute: forged tokens must not turn into a stream of outgoing requests.
  if (known || Date.now() - signingKeysFetchedAt < JWKS_REFRESH_INTERVAL_MS) return known;

  const response = await fetch(JWKS_URL);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { keys } = (await response.json()) as { keys: SigningKey[] };
  const imported = new Map<string, CryptoKey>();
  for (const jwk of keys) {
    if (jwk.kty !== 'RSA' || !jwk.kid) continue;
    imported.set(
      jwk.kid,
      await crypto.subtle.importKey(
        'jwk',
        { kty: jwk.kty, n: jwk.n, e: jwk.e },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      ),
    );
  }
  signingKeys = imported;
  signingKeysFetchedAt = Date.now();
  return signingKeys.get(kid);
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeText(value: string): string {
  return new TextDecoder().decode(decodeBase64Url(value));
}
