import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHIVE_MANIFEST_CACHE_LIMIT,
  ARCHIVE_STORAGE_ORIGIN,
  archiveMetaKey,
  archiveVersionSignature,
  clearArchiveManifestCache,
  fetchArchiveManifest,
  parseArchiveManifest,
  resolveArchiveComponentPath,
} from '../archive';

const archiveManifestUrl = (versionId: string): string =>
  `${ARCHIVE_STORAGE_ORIGIN}/manifest-archive/versions/${encodeURIComponent(versionId)}/enhanced-manifest.json`;

function manifestBody(
  versionId: string,
  paths: Record<string, unknown> = { DestinySandboxPerkDefinition: '/tables/perks.json' },
): unknown {
  return {
    version: `version-${versionId}`,
    jsonWorldComponentContentPaths: { en: paths },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubFetch(
  handler: (url: string) => Response | Promise<Response>,
): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (input: RequestInfo | URL) => handler(String(input)));
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeEach(() => {
  clearArchiveManifestCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearArchiveManifestCache();
});

describe('archive helpers', () => {
  it('exposes the storage origin and stable signature/meta keys', () => {
    expect(ARCHIVE_STORAGE_ORIGIN).toBe('https://storage.manifest.report');
    expect(archiveVersionSignature('12345')).toBe('hist:12345');
    expect(archiveMetaKey('en', '12345')).toBe('manifest:en:hist:12345');
  });

  it('resolves relative paths onto the archive origin and preserves absolute URLs', () => {
    expect(resolveArchiveComponentPath('/manifest-archive/a.json')).toBe(
      `${ARCHIVE_STORAGE_ORIGIN}/manifest-archive/a.json`,
    );
    expect(resolveArchiveComponentPath('manifest-archive/a.json')).toBe(
      `${ARCHIVE_STORAGE_ORIGIN}/manifest-archive/a.json`,
    );
    expect(resolveArchiveComponentPath('//manifest-archive/a.json')).toBe(
      `${ARCHIVE_STORAGE_ORIGIN}/manifest-archive/a.json`,
    );
    expect(resolveArchiveComponentPath('https://cdn.example/a.json')).toBe(
      'https://cdn.example/a.json',
    );
    expect(resolveArchiveComponentPath('http://cdn.example/a.json')).toBe(
      'http://cdn.example/a.json',
    );
    expect(resolveArchiveComponentPath('HTTPS://CDN.EXAMPLE/a.json')).toBe(
      'HTTPS://CDN.EXAMPLE/a.json',
    );
  });
});

describe('parseArchiveManifest', () => {
  it('falls back to the version id and resolves table paths', () => {
    const descriptor = parseArchiveManifest('fallback-id', {
      jsonWorldComponentContentPaths: {
        en: {
          DestinySandboxPerkDefinition: '/perks.json',
          DestinyStatDefinition: 'https://cdn.example/stats.json',
        },
      },
    });
    expect(descriptor.version).toBe('fallback-id');
    expect(descriptor.componentPaths).toEqual({
      DestinySandboxPerkDefinition: `${ARCHIVE_STORAGE_ORIGIN}/perks.json`,
      DestinyStatDefinition: 'https://cdn.example/stats.json',
    });
  });

  it('rejects malformed descriptors', () => {
    expect(() => parseArchiveManifest('bad', null)).toThrow(/invalid format/i);
    expect(() => parseArchiveManifest('bad', [])).toThrow(/invalid format/i);
    expect(() => parseArchiveManifest('bad', {})).toThrow(/missing English component paths/i);
    expect(() =>
      parseArchiveManifest('bad', { jsonWorldComponentContentPaths: [] }),
    ).toThrow(/missing English component paths/i);
    expect(() =>
      parseArchiveManifest('bad', { jsonWorldComponentContentPaths: { fr: { Table: '/x.json' } } }),
    ).toThrow(/missing English component paths/i);
    expect(() =>
      parseArchiveManifest('bad', { jsonWorldComponentContentPaths: { en: {} } }),
    ).toThrow(/missing English component paths/i);
    expect(() =>
      parseArchiveManifest('bad', {
        jsonWorldComponentContentPaths: { en: { Table: 1 } },
      }),
    ).toThrow(/invalid format/i);
    expect(() =>
      parseArchiveManifest('bad', {
        jsonWorldComponentContentPaths: { en: { Table: '' } },
      }),
    ).toThrow(/invalid format/i);
  });
});

describe('fetchArchiveManifest', () => {
  it('requests the encoded archive descriptor and resolves component paths', async () => {
    const versionId = '2024/01 02';
    const mock = stubFetch((url) => {
      expect(url).toBe(archiveManifestUrl(versionId));
      return jsonResponse(
        manifestBody(versionId, {
          DestinySandboxPerkDefinition: '/manifest-archive/perks.json',
          DestinyStatDefinition: 'https://cdn.example/stats.json',
        }),
      );
    });

    const descriptor = await fetchArchiveManifest(versionId);
    expect(mock).toHaveBeenCalledOnce();
    expect(descriptor).toEqual({
      versionId,
      version: `version-${versionId}`,
      componentPaths: {
        DestinySandboxPerkDefinition: `${ARCHIVE_STORAGE_ORIGIN}/manifest-archive/perks.json`,
        DestinyStatDefinition: 'https://cdn.example/stats.json',
      },
    });
  });

  it('uses an injected fetch implementation and falls back to the version id', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ jsonWorldComponentContentPaths: { en: { Table: 'table.json' } } }),
    );
    const descriptor = await fetchArchiveManifest('injected', {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(fetchImpl).toHaveBeenCalledWith(archiveManifestUrl('injected'));
    expect(descriptor.version).toBe('injected');
    expect(descriptor.componentPaths.Table).toBe(`${ARCHIVE_STORAGE_ORIGIN}/table.json`);
  });

  it('rethrows HTTP and JSON failures', async () => {
    stubFetch(() => new Response('unavailable', { status: 503 }));
    await expect(fetchArchiveManifest('down')).rejects.toThrow(
      'Archive manifest down returned HTTP 503',
    );

    stubFetch(() => new Response('not-json', { status: 200 }));
    await expect(fetchArchiveManifest('broken')).rejects.toThrow(
      'Archive manifest broken is not valid JSON',
    );
  });

  it('rejects invalid payload shapes', async () => {
    stubFetch(() => jsonResponse({ version: '1.0.0', jsonWorldComponentContentPaths: {} }));
    await expect(fetchArchiveManifest('no-en')).rejects.toThrow(
      /missing English component paths/i,
    );

    stubFetch(() =>
      jsonResponse({ version: '1.0.0', jsonWorldComponentContentPaths: { en: [] } }),
    );
    await expect(fetchArchiveManifest('bad-en')).rejects.toThrow(/invalid format/i);
  });

  it('caches successful descriptors and reloads on forceRefresh', async () => {
    const mock = stubFetch(() => jsonResponse(manifestBody('cached')));
    const first = await fetchArchiveManifest('cached');
    const second = await fetchArchiveManifest('cached');
    expect(second).toBe(first);
    expect(mock).toHaveBeenCalledOnce();

    const refreshed = await fetchArchiveManifest('cached', { forceRefresh: true });
    expect(refreshed).not.toBe(first);
    expect(mock).toHaveBeenCalledTimes(2);

    await fetchArchiveManifest('cached');
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('never caches failed fetches, so callers can retry', async () => {
    let attempts = 0;
    const mock = stubFetch(() => {
      attempts += 1;
      return attempts === 1
        ? new Response('unavailable', { status: 503 })
        : jsonResponse(manifestBody('retry'));
    });

    await expect(fetchArchiveManifest('retry')).rejects.toThrow(/HTTP 503/);
    const descriptor = await fetchArchiveManifest('retry');
    expect(descriptor.version).toBe('version-retry');
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('evicts the least recently used descriptor beyond the cache limit', async () => {
    const mock = stubFetch((url) =>
      jsonResponse(manifestBody(new URL(url).pathname.split('/')[3]!)),
    );
    const ids = Array.from(
      { length: ARCHIVE_MANIFEST_CACHE_LIMIT + 1 },
      (_, index) => `version-${index}`,
    );
    for (const id of ids) await fetchArchiveManifest(id);
    expect(mock).toHaveBeenCalledTimes(ids.length);

    // The oldest entry was evicted, the newest is still cached.
    await fetchArchiveManifest(ids[0]!);
    expect(mock).toHaveBeenCalledTimes(ids.length + 1);
    await fetchArchiveManifest(ids.at(-1)!);
    expect(mock).toHaveBeenCalledTimes(ids.length + 1);
  });
});
