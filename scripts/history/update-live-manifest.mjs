/**
 * Incremental updater for the v1 manifest history data set.
 *
 * Runs in the "Update manifest history" GitHub Actions workflow and has zero
 * npm dependencies. It reaches R2 through the authenticated store route of the
 * Worker (worker/historyStore.ts), proving its identity with GitHub's
 * short-lived OIDC token, so no Cloudflare credential is stored anywhere.
 *
 * Bucket layout. `v1/` is shared with worker/index.ts, build-history.mjs, and
 * src/manifest/history.ts; `updater/` is private to this script:
 *
 *   v1/versions.json                              HistoryManifestIndex
 *   v1/releases/{versionIndex}.json.gz            ManifestReleaseSummary
 *   v1/buckets/{table}/{bucketHex}.json.gz        { [hash]: ItemRevision[] }
 *   v1/entry-dates.bin.gz                         Per-entry date index
 *   v1/latest-snapshot/{table}.json.gz            Definitions at the last full build
 *   updater/snapshots/{versionIndex}/{table}.json.gz  Definitions as of that version
 *   updater/entry-dates/{versionIndex}.bin.gz     Entry dates as of that version
 *   updater/pending.json                          Buckets the running update writes
 *   updater/last-check.json                       Written by every successful run
 *   updater/trigger.json                          Written by worker/updateTrigger.ts
 *
 * Writing v1/versions.json is the single commit point. Its `snapshots` map
 * says which snapshot is current for each table (null: the one from the last
 * full build), so an update that dies at any earlier moment leaves the inputs
 * of the next attempt untouched, and the next run does the version again.
 *
 * Usage:
 *   node scripts/history/update-live-manifest.mjs [--dry-run] [--store-dir <dir>]
 *
 * When the live Bungie version is already the newest entry, the run writes
 * only updater/last-check.json. That write is deliberate: it proves on every
 * run that the update path still works, instead of on the next patch day.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzip } from 'node:zlib';
import { decodeEntryDates, encodeEntryDates } from './entry-dates-codec.mjs';
import {
  createDirectoryStore,
  createGitHubTokenSource,
  createWorkerStore,
  requestWithRetry,
} from './history-store.mjs';

const MANIFEST_INDEX_URL = 'https://www.bungie.net/Platform/Destiny2/Manifest/';
const BUNGIE_ORIGIN = 'https://www.bungie.net';
const USER_AGENT = 'ManifestExplorerHistory/1.0 (+https://manifest.d2clarity.com)';

const VERSIONS_KEY = 'v1/versions.json';
const ENTRY_DATES_KEY = 'v1/entry-dates.bin.gz';
const PENDING_KEY = 'updater/pending.json';
const LAST_CHECK_KEY = 'updater/last-check.json';
const TRIGGER_KEY = 'updater/trigger.json';
const TRIGGER_SILENT_AFTER_MS = 6 * 60 * 60 * 1000;

const bucketKey = (table, bucketHex) => `v1/buckets/${table}/${bucketHex}.json.gz`;
const releaseKey = (versionIndex) => `v1/releases/${versionIndex}.json.gz`;
const entryDatesBackupKey = (versionIndex) => `updater/entry-dates/${versionIndex}.bin.gz`;
const baseSnapshotKey = (table) => `v1/latest-snapshot/${table}.json.gz`;
const snapshotKey = (table, versionIndex) =>
  `updater/snapshots/${versionIndex}/${table}.json.gz`;

const STORE_CONCURRENCY = 8;
const RELEASE_KINDS = ['a', 'm', 'r', 'u', 'c'];

const LITE_ITEM_TABLE = 'DestinyInventoryItemLiteDefinition';
const FULL_ITEM_TABLE = 'DestinyInventoryItemDefinition';

const TABLE_RE = /^[A-Za-z0-9_]{1,96}$/;
const MANIFEST_UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const gzipAsync = promisify(gzip);

function log(message) {
  console.log(`[update-live-manifest] ${message}`);
}

function parseArgs(argv) {
  const options = { dryRun: false, help: false, storeDir: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--store-dir' && argv[index + 1]) options.storeDir = argv[(index += 1)];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown or incomplete argument: ${arg}`);
  }
  return options;
}

function help() {
  console.log(`Update the live manifest history in R2.

Usage:
  node scripts/history/update-live-manifest.mjs [--dry-run] [--store-dir <dir>]

Options:
  --dry-run          Download and diff everything, but skip all writes.
  --store-dir <dir>  Use a local copy of the bucket instead of production.
  --help             Show this message.

Without --store-dir this only works inside the "Update manifest history"
GitHub Actions workflow, whose OIDC token the Worker accepts.
`);
}

// ---------------------------------------------------------------------------
// Stored objects
// ---------------------------------------------------------------------------

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function gunzipIfNeeded(bytes) {
  return bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
}

function parseStoredJson(bytes, key) {
  try {
    return JSON.parse(gunzipIfNeeded(bytes).toString('utf8'));
  } catch (error) {
    throw new Error(`Failed to decode ${key}: ${errorMessage(error)}`);
  }
}

async function readJson(store, key) {
  const object = await store.get(key);
  return object ? parseStoredJson(object.bytes, key) : null;
}

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value, null, 2));
}

/** Run `task` for every item, at most STORE_CONCURRENCY at a time. */
async function forEachConcurrently(items, task) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: STORE_CONCURRENCY }, async () => {
      while (queue.length > 0) await task(queue.shift());
    }),
  );
}

/** Holds finished objects on disk until the whole version has been computed. */
function createStaging(directory) {
  const files = new Map();
  return {
    keys: () => [...files.keys()],
    has: (key) => files.has(key),
    async addJson(key, value) {
      const file = path.join(directory, sha256(key));
      writeFileSync(file, await gzipAsync(JSON.stringify(value), { level: 9 }));
      files.set(key, file);
    },
    read: (key) => readFileSync(files.get(key)),
  };
}

// ---------------------------------------------------------------------------
// Manifest / index parsing
// ---------------------------------------------------------------------------

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

async function fetchJson(url) {
  const { bytes } = await requestWithRetry(() =>
    fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(300_000),
    }),
  );
  return JSON.parse(bytes.toString('utf8'));
}

/** Parse Bungie's manifest index into the version and English table paths. */
function parseManifest(payload) {
  if (!isRecord(payload) || !isRecord(payload.Response)) {
    throw new Error('Bungie manifest response has an invalid format');
  }
  const response = payload.Response;
  const version = typeof response.version === 'string' ? response.version.trim() : '';
  if (!version) {
    throw new Error('Bungie manifest response does not include a version');
  }

  const englishPaths = response.jsonWorldComponentContentPaths?.en;
  if (!isRecord(englishPaths)) {
    throw new Error('Bungie manifest response has no English component paths');
  }

  const tables = [];
  for (const [table, manifestPath] of Object.entries(englishPaths)) {
    if (table === LITE_ITEM_TABLE) {
      continue;
    }
    if (typeof manifestPath !== 'string' || manifestPath.length === 0) {
      continue;
    }
    // Table names become R2 keys; reject unexpected names instead of writing
    // objects that the API's route validation would never serve.
    if (!TABLE_RE.test(table)) {
      throw new Error(
        `Bungie manifest contains an unsupported table name: ${JSON.stringify(table)}`,
      );
    }
    tables.push([table, manifestPath]);
  }

  if (tables.length === 0) {
    throw new Error('Bungie manifest response has no English tables to archive');
  }

  return {
    version,
    tables,
    uuid: extractManifestUuid(tables),
  };
}

function extractManifestUuid(tables) {
  for (const [, manifestPath] of tables) {
    const match = MANIFEST_UUID_RE.exec(manifestPath);
    if (match) {
      return match[0];
    }
  }
  return null;
}

function toBungieUrl(manifestPath) {
  if (/^https?:\/\//i.test(manifestPath)) {
    return manifestPath;
  }
  return `${BUNGIE_ORIGIN}${manifestPath.startsWith('/') ? '' : '/'}${manifestPath}`;
}

function parseVersionIndex(value) {
  if (
    !isRecord(value) ||
    value.schema !== 1 ||
    !isRecord(value.buckets) ||
    !Array.isArray(value.versions)
  ) {
    throw new Error('v1/versions.json is not a valid HistoryManifestIndex');
  }
  for (const entry of value.versions) {
    if (!isRecord(entry) || !Number.isInteger(entry.i)) {
      throw new Error('v1/versions.json contains a version without an integer index');
    }
  }
  if (value.versions.length === 0) {
    throw new Error('v1/versions.json has no versions; bootstrap the history data set first');
  }
  return value;
}

// ---------------------------------------------------------------------------
// Definition maps and diffs
// ---------------------------------------------------------------------------

function normalizeHashKey(rawHash) {
  if (!/^-?\d+$/.test(rawHash)) {
    return null;
  }
  const parsed = Number(rawHash);
  if (!Number.isSafeInteger(parsed)) {
    return null;
  }
  return String(parsed >>> 0);
}

/**
 * Convert Bungie's raw definition keys (which may be signed) into the unsigned
 * hash keys used by the history layout, in place, and return the lookup map.
 */
function normalizeDefinitionObject(value, source) {
  if (!isRecord(value)) {
    throw new Error(`${source} did not return a JSON object`);
  }
  const definitions = new Map();
  for (const rawHash of Object.keys(value)) {
    const hash = normalizeHashKey(rawHash);
    if (hash === null) {
      delete value[rawHash];
      continue;
    }
    const definition = value[rawHash];
    if (rawHash !== hash) {
      delete value[rawHash];
      value[hash] = definition;
    }
    definitions.set(hash, definition);
  }
  return definitions;
}

function parseDefinitionMap(value, source) {
  if (!isRecord(value)) {
    throw new Error(`${source} is not a JSON object`);
  }
  const definitions = new Map();
  for (const [rawHash, definition] of Object.entries(value)) {
    const hash = normalizeHashKey(rawHash);
    if (hash !== null) {
      definitions.set(hash, definition);
    }
  }
  return definitions;
}

/**
 * Read a table's definitions as of the newest committed version, or null when
 * none were ever stored. `snapshots[table]` is filled in for full-build tables.
 */
async function readSnapshot(store, index, table) {
  const versionIndex = index.snapshots[table] ?? null;
  const key =
    versionIndex === null ? baseSnapshotKey(table) : snapshotKey(table, versionIndex);
  const snapshot = await readJson(store, key);
  if (!snapshot) {
    if (table in index.snapshots) {
      throw new Error(`${key} is missing although ${VERSIONS_KEY} refers to it`);
    }
    return null;
  }
  index.snapshots[table] = versionIndex;
  return parseDefinitionMap(snapshot, key);
}

/**
 * Read a bucket as of the newest committed version. An update that failed
 * before its commit may have left revisions for `versionIndex` behind; the
 * version may have changed since, so they are dropped rather than trusted.
 */
async function readBucket(store, key, versionIndex) {
  const bucket = (await readJson(store, key)) ?? {};
  if (!isRecord(bucket)) {
    throw new Error(`Failed to read ${key}: not a JSON object`);
  }
  for (const [hash, history] of Object.entries(bucket)) {
    const committed = history.filter((revision) => revision.v < versionIndex);
    if (committed.length === 0) delete bucket[hash];
    else bucket[hash] = committed;
  }
  return bucket;
}

function escapePointerSegment(segment) {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function emitDiffOp(state, op) {
  // Diffs are 100% lossless: every field change is stored so any past revision
  // can be reconstructed by reverse-patching.
  state.ops.push(op);
  state.total += 1;
}

/**
 * Produce compact JSON-pointer diff ops relative to the definition root.
 *
 * Same rules as build-history.mjs: arrays that change length are replaced
 * atomically, so reverse patching stays exact, and arrays of equal length are
 * diffed element by element. The top-level `index` field is ignored because Bungie
 * renumbers it whenever a definition is inserted, which would otherwise mark
 * almost the entire manifest as changed on every release.
 */
function diffValues(state, oldValue, newValue, pathPrefix, depth) {
  if (isRecord(oldValue) && isRecord(newValue)) {
    const keys = new Set([...Object.keys(oldValue), ...Object.keys(newValue)]);
    for (const key of keys) {
      if (depth === 0 && key === 'index') {
        continue;
      }
      const childPath = `${pathPrefix}/${escapePointerSegment(key)}`;
      const hasOld = hasOwn(oldValue, key);
      const hasNew = hasOwn(newValue, key);
      if (hasOld && hasNew) {
        diffValues(state, oldValue[key], newValue[key], childPath, depth + 1);
      } else if (hasNew) {
        emitDiffOp(state, [1, childPath, newValue[key]]);
      } else {
        emitDiffOp(state, [2, childPath, oldValue[key]]);
      }
    }
    return;
  }

  if (Array.isArray(oldValue) && Array.isArray(newValue)) {
    if (oldValue.length !== newValue.length) {
      emitDiffOp(state, [0, pathPrefix, oldValue, newValue]);
      return;
    }
    for (let index = 0; index < oldValue.length; index += 1) {
      diffValues(state, oldValue[index], newValue[index], `${pathPrefix}/${index}`, depth + 1);
    }
    return;
  }

  if (!Object.is(oldValue, newValue)) {
    emitDiffOp(state, [0, pathPrefix, oldValue, newValue]);
  }
}

function diffDefinitions(oldValue, newValue) {
  const state = { ops: [], total: 0 };
  diffValues(state, oldValue, newValue, '', 0);
  return state;
}

function buildRevision(versionIndex, kind, diff) {
  const revision = { v: versionIndex, k: kind };
  if (diff.ops.length > 0) {
    revision.d = diff.ops;
  }
  return revision;
}

// ---------------------------------------------------------------------------
// Release summary metadata
// ---------------------------------------------------------------------------

function releaseText(value) {
  return typeof value === 'string' ? value : '';
}

function releaseTierType(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Extract the fields shown by v1/releases (same shape as build-releases.mjs). */
function releaseMetadata(definition) {
  const source = isRecord(definition) ? definition : {};
  const display = isRecord(source.displayProperties) ? source.displayProperties : {};
  const inventory = isRecord(source.inventory) ? source.inventory : {};
  return {
    name: releaseText(display.name),
    icon: releaseText(display.icon),
    displaySubtitle: releaseText(display.subtitle),
    typeAndTier: releaseText(source.itemTypeAndTierDisplayName),
    typeName: releaseText(source.itemTypeDisplayName),
    tierType: releaseTierType(inventory.tierType),
  };
}

function releaseSubtitle(metadata) {
  return metadata.typeAndTier || metadata.typeName || metadata.displaySubtitle || '';
}

function releaseTuple(hash, definition, changedFields) {
  const metadata = releaseMetadata(definition);
  const tuple = [
    Number(hash) >>> 0,
    metadata.name,
    releaseSubtitle(metadata),
    metadata.icon,
    metadata.tierType,
  ];
  if (changedFields !== undefined) tuple.push(changedFields);
  return tuple;
}

/** Deterministic ordering shared with build-releases.mjs. */
function compareReleaseEntries(left, right) {
  const leftNamed = left[1].length > 0;
  const rightNamed = right[1].length > 0;
  if (leftNamed !== rightNamed) return leftNamed ? -1 : 1;
  if (leftNamed) {
    const leftKey = left[1].toLowerCase();
    const rightKey = right[1].toLowerCase();
    if (leftKey < rightKey) return -1;
    if (leftKey > rightKey) return 1;
    if (left[1] < right[1]) return -1;
    if (left[1] > right[1]) return 1;
  }
  return left[0] - right[0];
}

function emptyReleaseTables() {
  return { a: [], m: [], r: [], u: [], c: [] };
}

// ---------------------------------------------------------------------------
// Bucketing
// ---------------------------------------------------------------------------

function resolveBucketCount(configured, table, hashCount) {
  if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
    return Math.floor(configured);
  }
  if (table === FULL_ITEM_TABLE) {
    return 512;
  }
  return hashCount >= 1000 ? 64 : 1;
}

function bucketHexForHash(hash, bucketCount) {
  const bucket = (Number(hash) >>> 0) % bucketCount;
  return bucket.toString(16).padStart(bucketCount > 256 ? 3 : 2, '0');
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

async function updateTable({
  store,
  staging,
  table,
  manifestPath,
  versionIndex,
  index,
  entryDateTables,
}) {
  // A table that Bungie dropped has no path; all of its entries were removed.
  let newData = {};
  if (manifestPath !== null) {
    log(`Downloading ${table}...`);
    newData = await fetchJson(toBungieUrl(manifestPath));
  }
  const newDefinitions = normalizeDefinitionObject(newData, table);
  const previousBucketCount = index.buckets[table];
  const storedDefinitions = await readSnapshot(store, index, table);
  // A table with history but no stored definitions cannot be compared. Taking
  // it as it is now loses this version's changes to it; the alternative would
  // be to report every one of its entries as added.
  const missingBaseline = storedDefinitions === null && previousBucketCount !== undefined;
  const oldDefinitions = missingBaseline
    ? new Map(newDefinitions)
    : (storedDefinitions ?? new Map());

  const bucketCount = resolveBucketCount(previousBucketCount, table, newDefinitions.size);
  if (!(typeof previousBucketCount === 'number' && previousBucketCount > 0)) {
    index.buckets[table] = bucketCount;
  }

  const revisions = new Map();
  const releaseEntries = emptyReleaseTables();
  let added = 0;
  let modified = 0;
  let removed = 0;

  for (const [hash, newDefinition] of newDefinitions) {
    if (oldDefinitions.has(hash)) {
      const diff = diffDefinitions(oldDefinitions.get(hash), newDefinition);
      if (diff.total === 0) {
        continue;
      }
      modified += 1;
      revisions.set(hash, buildRevision(versionIndex, 'm', diff));
      releaseEntries.m.push(releaseTuple(hash, newDefinition, diff.total));
    } else {
      added += 1;
      revisions.set(hash, buildRevision(versionIndex, 'a', diffDefinitions({}, newDefinition)));
      releaseEntries.a.push(releaseTuple(hash, newDefinition));
    }
  }

  for (const [hash, oldDefinition] of oldDefinitions) {
    if (newDefinitions.has(hash)) {
      continue;
    }
    removed += 1;
    revisions.set(hash, buildRevision(versionIndex, 'r', diffDefinitions(oldDefinition, {})));
    // Removed items are absent from the new manifest, so their release tuple
    // uses the last-known definition that still carried display metadata.
    releaseEntries.r.push(releaseTuple(hash, oldDefinition));
  }

  // Stage the snapshot before touching buckets so the full table can be
  // released from memory. Revisions keep references to the values they need.
  if (revisions.size > 0 || (storedDefinitions === null && manifestPath !== null)) {
    await staging.addJson(snapshotKey(table, versionIndex), newData);
    index.snapshots[table] = versionIndex;
  }

  const definitionCount = newDefinitions.size;
  newDefinitions.clear();
  oldDefinitions.clear();
  newData = null;

  // Group changed hashes by bucket so only affected bucket objects are read
  // and written.
  const bucketsToWrite = new Map();
  for (const [hash, revision] of revisions) {
    const bucketHex = bucketHexForHash(hash, bucketCount);
    let entries = bucketsToWrite.get(bucketHex);
    if (!entries) {
      entries = new Map();
      bucketsToWrite.set(bucketHex, entries);
    }
    entries.set(hash, revision);
  }

  await forEachConcurrently(bucketsToWrite, async ([bucketHex, entries]) => {
    const key = bucketKey(table, bucketHex);
    const bucket = await readBucket(store, key, versionIndex);
    for (const [hash, revision] of entries) {
      const history = [...(bucket[hash] ?? []), revision];
      bucket[hash] = history;
      let tableDates = entryDateTables.get(table);
      if (!tableDates) {
        tableDates = new Map();
        entryDateTables.set(table, tableDates);
      }
      if (revision.k === 'r') {
        tableDates.delete(Number(hash) >>> 0);
      } else {
        const existingDate = tableDates.get(Number(hash) >>> 0);
        const validHistory = history.filter(
          (entry) => isRecord(entry) && Number.isInteger(entry.v) && entry.v >= 0,
        );
        const firstAdded = validHistory
          .filter((entry) => entry.k === 'a')
          .reduce((first, entry) => Math.min(first, entry.v), Number.POSITIVE_INFINITY);
        const firstAny = validHistory.reduce(
          (first, entry) => Math.min(first, entry.v),
          Number.POSITIVE_INFINITY,
        );
        const lastAny = validHistory.reduce(
          (last, entry) => Math.max(last, entry.v),
          Number.NEGATIVE_INFINITY,
        );
        tableDates.set(Number(hash) >>> 0, {
          firstVersionIndex:
            revision.k === 'm' && existingDate
              ? existingDate.firstVersionIndex
              : Number.isFinite(firstAdded)
                ? firstAdded
                : Number.isFinite(firstAny)
                  ? firstAny
                  : -1,
          lastVersionIndex:
            revision.k === 'm' && existingDate
              ? versionIndex
              : Number.isFinite(lastAny)
                ? lastAny
                : -1,
          firstInferred:
            revision.k === 'm' && existingDate
              ? existingDate.firstInferred
              : !Number.isFinite(firstAdded) && Number.isFinite(firstAny),
        });
      }
    }
    await staging.addJson(key, bucket);
  });

  return {
    added,
    modified,
    removed,
    bucketCount,
    bucketWrites: bucketsToWrite.size,
    definitionCount,
    releaseEntries,
    missingBaseline: missingBaseline && manifestPath !== null,
  };
}

/**
 * Store the current definitions of live tables that have none yet, because a
 * later update could not be compared without them. The full build leaves such
 * tables out when Bungie's SQLite file does not contain them. Bungie deletes
 * old files, so this only works while the newest recorded version is live.
 */
async function storeMissingBaselines({ store, manifest, index, versionIndex }) {
  let stored = 0;
  for (const [table, manifestPath] of manifest.tables) {
    if (table in index.snapshots) continue;
    if (await store.get(baseSnapshotKey(table))) {
      index.snapshots[table] = null;
      continue;
    }
    const key = snapshotKey(table, versionIndex);
    if (!(await store.get(key))) {
      log(`Storing the missing baseline of ${table}...`);
      const definitions = await fetchJson(toBungieUrl(manifestPath));
      normalizeDefinitionObject(definitions, table);
      await store.put(key, await gzipAsync(JSON.stringify(definitions), { level: 9 }));
    }
    index.snapshots[table] = versionIndex;
    stored += 1;
  }
  return stored;
}

/**
 * Entry dates as of the newest committed version. The public object is
 * replaced shortly before the commit, so after a failed update it can be one
 * version ahead; the copy saved for the committed version is used then.
 */
async function readEntryDates(store, versions) {
  const committed = versions[versions.length - 1].i;
  for (const key of [ENTRY_DATES_KEY, entryDatesBackupKey(committed)]) {
    const object = await store.get(key);
    if (!object) throw new Error(`${key} is missing; rebuild and upload the history artifacts`);
    let entryDates;
    try {
      entryDates = decodeEntryDates(gunzipIfNeeded(object.bytes));
    } catch (error) {
      throw new Error(`Failed to decode ${key}: ${errorMessage(error)}`);
    }
    if (key === ENTRY_DATES_KEY && entryDates.versionDates.length === versions.length + 1) {
      log('A previous update did not finish; starting this version again.');
      continue;
    }
    if (entryDates.versionDates.length !== versions.length) {
      throw new Error(
        `${key} has ${entryDates.versionDates.length} versions, but ` +
          `${VERSIONS_KEY} has ${versions.length}`,
      );
    }
    versions.forEach((entry, position) => {
      const expectedSeconds = Math.floor(Date.parse(entry.date) / 1000);
      if (entryDates.versionDates[position] / 1000 !== expectedSeconds) {
        throw new Error(`${key} timestamp mismatch at version index ${position}`);
      }
    });
    return { entryDates, bytes: object.bytes };
  }
  throw new Error('No usable entry dates found');
}

/** Clean buckets that a failed attempt touched and this attempt does not. */
async function stageAbandonedBuckets(store, staging, versionIndex) {
  const pending = await readJson(store, PENDING_KEY);
  if (pending?.versionIndex !== versionIndex) return;
  const abandoned = pending.buckets.filter((key) => !staging.has(key));
  await forEachConcurrently(abandoned, async (key) => {
    await staging.addJson(key, await readBucket(store, key, versionIndex));
  });
  if (abandoned.length > 0) log(`Cleaning ${abandoned.length} buckets of an unfinished update.`);
}

/** Returns a one-line summary of what happened. */
export async function update({ store, dryRun = false }) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'manifest-history-update-'));
  try {
    return await updateFrom({ store, dryRun, staging: createStaging(directory) });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function updateFrom({ store, dryRun, staging }) {
  const startedAt = Date.now();

  log('Fetching the Bungie manifest index...');
  const manifest = parseManifest(await fetchJson(MANIFEST_INDEX_URL));
  log(
    `Live version ${manifest.version}; ${manifest.tables.length} English tables ` +
      `(${LITE_ITEM_TABLE} is skipped).`,
  );

  const versionsObject = await store.get(VERSIONS_KEY);
  if (!versionsObject) {
    throw new Error(
      `${VERSIONS_KEY} was not found. Bootstrap the data set with build-history.mjs ` +
        'and upload-history-r2.mjs first.',
    );
  }
  const index = parseVersionIndex(parseStoredJson(versionsObject.bytes, VERSIONS_KEY));
  const previous = index.versions[index.versions.length - 1];
  index.snapshots ??= {};
  const commitIndex = () =>
    store.put(VERSIONS_KEY, encodeJson(index), { expectedEtag: versionsObject.etag });

  const recordCheck = async (latestRecorded) => {
    if (dryRun) return;
    await store.put(
      LAST_CHECK_KEY,
      encodeJson({
        checkedAt: new Date().toISOString(),
        liveVersion: manifest.version,
        latestRecorded,
      }),
    );
  };

  if (previous.version === manifest.version) {
    let summary = `Already up to date (${manifest.version})`;
    if (!dryRun && manifest.tables.some(([table]) => !(table in index.snapshots))) {
      const stored = await storeMissingBaselines({
        store,
        manifest,
        index,
        versionIndex: previous.i,
      });
      await commitIndex();
      summary += `; stored ${stored} missing baselines`;
    }
    await recordCheck(previous.version);
    return summary;
  }
  if (index.versions.some((entry) => entry.version === manifest.version)) {
    // Bungie rolled back; appending the version again would duplicate history.
    await recordCheck(previous.version);
    return `Already recorded (${manifest.version}); the newest entry is ${previous.version}`;
  }

  const versionIndex = previous.i + 1;
  log(`Recording ${manifest.version} as history index ${versionIndex}.`);
  const { entryDates, bytes: previousEntryDates } = await readEntryDates(store, index.versions);

  const totals = { added: 0, modified: 0, removed: 0, bucketWrites: 0 };
  const releaseTables = {};
  const withoutBaseline = [];
  const tables = new Map(manifest.tables);
  for (const table of Object.keys(index.buckets)) {
    if (!tables.has(table)) tables.set(table, null);
  }

  for (const [table, manifestPath] of tables) {
    const tableStartedAt = Date.now();
    let result;
    try {
      result = await updateTable({
        store,
        staging,
        table,
        manifestPath,
        versionIndex,
        index,
        entryDateTables: entryDates.tables,
      });
    } catch (error) {
      throw new Error(`Updating ${table} failed: ${errorMessage(error)}`, {
        cause: error,
      });
    }

    const tableChanges = {};
    for (const kind of RELEASE_KINDS) {
      const entries = result.releaseEntries[kind];
      if (!entries || entries.length === 0) continue;
      entries.sort(compareReleaseEntries);
      tableChanges[kind] = entries;
    }
    if (Object.keys(tableChanges).length > 0) {
      releaseTables[table] = tableChanges;
    }

    if (result.missingBaseline) withoutBaseline.push(table);
    totals.added += result.added;
    totals.modified += result.modified;
    totals.removed += result.removed;
    totals.bucketWrites += result.bucketWrites;

    log(
      `${table}: +${result.added} ~${result.modified} -${result.removed} ` +
        `(${result.definitionCount} definitions, ${result.bucketCount} buckets, ` +
        `${result.bucketWrites} changed, ${Date.now() - tableStartedAt}ms)`,
    );
  }
  await stageAbandonedBuckets(store, staging, versionIndex);

  const date = new Date().toISOString();
  entryDates.versionDates.push(Date.parse(date));
  const counts = { a: totals.added, m: totals.modified, r: totals.removed, u: 0, c: 0 };
  await staging.addJson(releaseKey(versionIndex), {
    v: versionIndex,
    date,
    version: manifest.version,
    totals: counts,
    tables: releaseTables,
  });

  const summary =
    `${manifest.version} (index ${versionIndex}): ${manifest.tables.length} tables, ` +
    `+${totals.added} ~${totals.modified} -${totals.removed}, ` +
    `${totals.bucketWrites} buckets` +
    (withoutBaseline.length > 0
      ? `; not compared, no baseline: ${withoutBaseline.join(', ')}`
      : '');
  if (dryRun) {
    return `Dry run, nothing written. Would record ${summary}`;
  }

  const stagedKeys = staging.keys();
  log(`Uploading ${stagedKeys.length} objects...`);
  await store.put(
    PENDING_KEY,
    encodeJson({
      versionIndex,
      version: manifest.version,
      buckets: stagedKeys.filter((key) => key.startsWith('v1/buckets/')),
    }),
  );
  await forEachConcurrently(stagedKeys, (key) => store.put(key, staging.read(key)));
  await store.put(entryDatesBackupKey(previous.i), previousEntryDates);
  await store.put(ENTRY_DATES_KEY, await gzipAsync(encodeEntryDates(entryDates), { level: 9 }));

  // Commit last, and only if nobody else committed since this run started.
  index.generatedAt = date;
  index.versions.push({
    i: versionIndex,
    id: manifest.uuid ?? sha256(manifest.version).slice(0, 32),
    version: manifest.version,
    date,
    source: 'cron',
    added: totals.added,
    modified: totals.modified,
    removed: totals.removed,
    counts,
  });
  await commitIndex();
  await recordCheck(manifest.version);
  return `Recorded ${summary}, in ${Math.round((Date.now() - startedAt) / 1000)}s`;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What is wrong with the Worker's cron trigger, or an empty string. It has no
 * state before it is first switched on, which is not a problem.
 */
export async function describeTriggerProblem(store, now = Date.now()) {
  const state = await readJson(store, TRIGGER_KEY);
  if (!state) return '';
  if (!(now - Date.parse(state.checkedAt) < TRIGGER_SILENT_AFTER_MS)) {
    return `It last ran at ${state.checkedAt}.`;
  }
  return state.error ? `Its last check failed: ${state.error}.` : '';
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    help();
    return;
  }
  const store = options.storeDir
    ? createDirectoryStore(path.resolve(options.storeDir))
    : createWorkerStore({
        url: process.env.HISTORY_STORE_URL,
        getToken: createGitHubTokenSource(),
      });
  const summary = await update({ store, dryRun: options.dryRun });
  log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
  if (process.env.GITHUB_OUTPUT) {
    const problem = (await describeTriggerProblem(store)).replace(/\s+/g, ' ');
    appendFileSync(process.env.GITHUB_OUTPUT, `trigger_problem=${problem}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(`[update-live-manifest] ${error?.stack ?? errorMessage(error)}`);
    process.exitCode = 1;
  }
}
