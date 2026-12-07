/**
 * Historical ("archive") manifest descriptors.
 *
 * The manifest archive stores one immutable snapshot per Destiny 2 version,
 * each with an `enhanced-manifest.json` descriptor that mirrors Bungie's
 * `jsonWorldComponentContentPaths` layout. This module fetches and validates
 * those descriptors and caches them in memory; decoded table data still flows
 * through the normal IndexedDB cache in the worker.
 */

export const ARCHIVE_STORAGE_ORIGIN = 'https://storage.manifest.report';

/** Number of descriptors kept in the in-memory LRU cache. */
export const ARCHIVE_MANIFEST_CACHE_LIMIT = 12;

/** Cache key / history signature for an archived manifest version. */
export function archiveVersionSignature(versionId: string): string {
  return `hist:${versionId}`;
}

/** IndexedDB meta-store key for an archived manifest version. */
export function archiveMetaKey(locale: string, versionId: string): string {
  return `manifest:${locale}:hist:${versionId}`;
}

export interface ArchiveManifestDescriptor {
  versionId: string;
  version: string;
  componentPaths: Record<string, string>;
}

export interface FetchArchiveManifestOptions {
  /** Ignore the in-memory descriptor and refetch from storage. */
  forceRefresh?: boolean;
  /** Injectable fetch implementation for tests. */
  fetchImpl?: typeof fetch;
}

/** Keep relative archive paths on the archive origin; keep absolute URLs as-is. */
export function resolveArchiveComponentPath(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${ARCHIVE_STORAGE_ORIGIN}/${path.replace(/^\/+/, '')}`;
}

const descriptorCache = new Map<string, ArchiveManifestDescriptor>();

/** Clear the in-memory descriptor cache (mainly for tests). */
export function clearArchiveManifestCache(): void {
  descriptorCache.clear();
}

function readCachedDescriptor(versionId: string): ArchiveManifestDescriptor | undefined {
  const cached = descriptorCache.get(versionId);
  if (!cached) return undefined;
  // Refresh LRU recency on hit.
  descriptorCache.delete(versionId);
  descriptorCache.set(versionId, cached);
  return cached;
}

function writeCachedDescriptor(versionId: string, descriptor: ArchiveManifestDescriptor): void {
  descriptorCache.delete(versionId);
  descriptorCache.set(versionId, descriptor);
  while (descriptorCache.size > ARCHIVE_MANIFEST_CACHE_LIMIT) {
    const oldest = descriptorCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    descriptorCache.delete(oldest);
  }
}

function parseComponentPaths(versionId: string, value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Archive manifest ${versionId} has an invalid format`);
  }
  const componentPaths: Record<string, string> = {};
  for (const [table, path] of Object.entries(value as Record<string, unknown>)) {
    if (typeof path !== 'string' || path.length === 0) {
      throw new Error(`Archive manifest ${versionId} has an invalid format`);
    }
    componentPaths[table] = resolveArchiveComponentPath(path);
  }
  if (Object.keys(componentPaths).length === 0) {
    throw new Error(`Archive manifest ${versionId} is missing English component paths`);
  }
  return componentPaths;
}

export function parseArchiveManifest(
  versionId: string,
  value: unknown,
): ArchiveManifestDescriptor {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Archive manifest ${versionId} has an invalid format`);
  }
  const record = value as Record<string, unknown>;
  const rawPaths = record.jsonWorldComponentContentPaths;
  if (typeof rawPaths !== 'object' || rawPaths === null || Array.isArray(rawPaths)) {
    throw new Error(`Archive manifest ${versionId} is missing English component paths`);
  }
  const englishPaths = (rawPaths as Record<string, unknown>).en;
  if (englishPaths === undefined || englishPaths === null) {
    throw new Error(`Archive manifest ${versionId} is missing English component paths`);
  }
  const componentPaths = parseComponentPaths(versionId, englishPaths);
  const rawVersion = record.version;
  const version =
    typeof rawVersion === 'string' && rawVersion.trim().length > 0 ? rawVersion : versionId;
  return { versionId, version, componentPaths };
}

async function loadArchiveManifest(
  versionId: string,
  fetchImpl: typeof fetch,
): Promise<ArchiveManifestDescriptor> {
  const url = `${ARCHIVE_STORAGE_ORIGIN}/manifest-archive/versions/${encodeURIComponent(versionId)}/enhanced-manifest.json`;
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`Archive manifest ${versionId} returned HTTP ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`Archive manifest ${versionId} is not valid JSON`);
  }
  return parseArchiveManifest(versionId, body);
}

/**
 * Fetch an archive manifest descriptor. Successful descriptors are kept in a
 * small LRU cache; failed fetches are never cached, so callers can retry.
 */
export async function fetchArchiveManifest(
  versionId: string,
  options: FetchArchiveManifestOptions = {},
): Promise<ArchiveManifestDescriptor> {
  if (!options.forceRefresh) {
    const cached = readCachedDescriptor(versionId);
    if (cached) return cached;
  }
  const descriptor = await loadArchiveManifest(
    versionId,
    options.fetchImpl ?? fetch,
  );
  writeCachedDescriptor(versionId, descriptor);
  return descriptor;
}
