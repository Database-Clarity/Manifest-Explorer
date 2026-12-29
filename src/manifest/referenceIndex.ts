/**
 * Posting lists of the numbers a table mentions, so "what uses this hash?" is a
 * lookup instead of a scan. Each list also knows its field: small hashes such
 * as plug set 669 are only told apart from counts and positions by their name.
 */
import { toUnsignedHash } from './hash';

/** A definition field without positions, such as `rewards[].itemHash` or `stats.stats{}.statHash`. */
export type FieldPath = string;

export interface ReferenceIndex {
  /** Sorted. A hash repeats once per field that holds it. */
  hashes: Uint32Array;
  /** Position in `paths` of the field, parallel to `hashes`. */
  fields: Uint16Array;
  /** Start of each list in `sources`, plus the end of the last one. */
  offsets: Uint32Array;
  sources: Uint32Array;
  /** The first path is empty and stands for every plain number. */
  paths: FieldPath[];
}

export interface FieldReferences {
  field: FieldPath;
  sources: Uint32Array;
}

export interface ReferencePostings {
  add: (source: number, definition: unknown) => void;
  addField: (source: number, field: FieldPath, value: number) => void;
  pack: () => ReferenceIndex;
}

/** Enum values, counts and positions stay below this; almost every hash is above. */
const MIN_PLAIN_HASH = 65_536;
const HASH_FIELD = /hash(?:es|list)?$/i;
const POSITION = /^\d+$/;

type Postings = Map<number, number | number[]>;

interface FieldNode {
  path: FieldPath;
  isHash: boolean;
  children: Map<string, FieldNode>;
  postings: Postings;
}

function createNode(path: FieldPath, isHash: boolean): FieldNode {
  return { path, isHash, children: new Map(), postings: new Map() };
}

function childOf(node: FieldNode, key: string): FieldNode {
  const existing = node.children.get(key);
  if (existing) return existing;
  const isPosition = key === '[]' || key === '{}';
  const path = isPosition ? `${node.path}${key}` : node.path ? `${node.path}.${key}` : key;
  const child = createNode(path, key === '[]' ? node.isHash : HASH_FIELD.test(key));
  node.children.set(key, child);
  return child;
}

function post(postings: Postings, hash: number, source: number): void {
  const sources = postings.get(hash);
  if (sources === undefined) postings.set(hash, source);
  else if (typeof sources === 'number') {
    if (sources !== source) postings.set(hash, [sources, source]);
  } else if (sources[sources.length - 1] !== source) {
    sources.push(source);
  }
}

/** `linksOnly` leaves out plain numbers, which only an exact search needs. */
export function createReferencePostings({ linksOnly = false } = {}): ReferencePostings {
  const root = createNode('', false);

  const visit = (value: unknown, node: FieldNode, source: number): void => {
    if (typeof value === 'number') {
      if (!Number.isInteger(value)) return;
      const isPlain = value === 0 || (!node.isHash && Math.abs(value) < MIN_PLAIN_HASH);
      if (!isPlain) post(node.postings, toUnsignedHash(value), source);
      else if (!linksOnly) post(root.postings, toUnsignedHash(value), source);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    if (Array.isArray(value)) {
      const items = childOf(node, '[]');
      for (const item of value) visit(item, items, source);
      return;
    }
    const record = value as Record<string, unknown>;
    for (const key in record) {
      // Display-only parts hold no references, and `hash` is the entry itself.
      if (key === 'displayProperties' || key === 'flavorText') continue;
      const child = record[key];
      if (typeof child !== 'number' && (typeof child !== 'object' || child === null)) continue;
      if (node === root && key === 'hash' && toUnsignedHash(Number(child)) === source) continue;
      visit(child, childOf(node, POSITION.test(key) ? '{}' : key), source);
    }
  };

  return {
    add: (source, definition) => visit(definition, root, source),
    addField: (source, field, value) => {
      let node = root;
      for (const key of field.split('.')) node = childOf(node, key);
      post(node.postings, toUnsignedHash(value), source);
    },
    pack: () => packPostings(root),
  };
}

function packPostings(root: FieldNode): ReferenceIndex {
  const nodes: FieldNode[] = [];
  let size = 0;
  let length = 0;
  const collect = (node: FieldNode): void => {
    if (node.postings.size > 0 || node === root) {
      nodes.push(node);
      size += node.postings.size;
      for (const sources of node.postings.values()) length += typeof sources === 'number' ? 1 : sources.length;
    }
    for (const child of node.children.values()) collect(child);
  };
  collect(root);

  // One sortable number per list: the hash first, then its field.
  const keys = new Float64Array(size);
  let next = 0;
  nodes.forEach(({ postings }, field) => {
    for (const hash of postings.keys()) keys[next++] = hash * nodes.length + field;
  });
  keys.sort();

  const index: ReferenceIndex = {
    hashes: new Uint32Array(size),
    fields: new Uint16Array(size),
    offsets: new Uint32Array(size + 1),
    sources: new Uint32Array(length),
    paths: nodes.map(({ path }) => path),
  };
  let offset = 0;
  keys.forEach((key, position) => {
    const field = key % nodes.length;
    const hash = (key - field) / nodes.length;
    const sources = nodes[field]!.postings.get(hash)!;
    index.hashes[position] = hash;
    index.fields[position] = field;
    if (typeof sources === 'number') index.sources[offset] = sources;
    else index.sources.set(sources, offset);
    offset += typeof sources === 'number' ? 1 : sources.length;
    index.offsets[position + 1] = offset;
  });
  return index;
}

/** Rejects data from an older version of the app. */
export function isReferenceIndex(value: unknown): value is ReferenceIndex {
  if (typeof value !== 'object' || value === null) return false;
  const { hashes, fields, offsets, sources, paths } = value as Partial<ReferenceIndex>;
  return (
    hashes instanceof Uint32Array &&
    fields instanceof Uint16Array &&
    offsets instanceof Uint32Array &&
    sources instanceof Uint32Array &&
    Array.isArray(paths) &&
    fields.length === hashes.length &&
    offsets.length === hashes.length + 1 &&
    offsets[hashes.length] === sources.length
  );
}

/** Who mentions `target`, one list per field in the order fields appear in the data. */
export function findReferences(index: ReferenceIndex | undefined, target: number): FieldReferences[] {
  if (!index) return [];
  const { hashes, fields, offsets, sources, paths } = index;
  let start = 0;
  let end = hashes.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (hashes[middle]! < target) start = middle + 1;
    else end = middle;
  }
  const found: FieldReferences[] = [];
  for (let i = start; hashes[i] === target; i += 1) {
    found.push({
      field: paths[fields[i]!] ?? '',
      sources: sources.subarray(offsets[i]!, offsets[i + 1]!),
    });
  }
  return found;
}

/** The first place where `field` of a definition holds `target`, such as `rewards[3].itemHash`. */
export function locateField(definition: unknown, field: FieldPath, target: number): string | undefined {
  const parts = field.match(/\[\]|\{\}|[^.[\]{}]+/g) ?? [];
  const find = (value: unknown, depth: number, path: string): string | undefined => {
    const part = parts[depth];
    if (part === undefined) {
      return typeof value === 'number' && toUnsignedHash(value) === target ? path : undefined;
    }
    if (typeof value !== 'object' || value === null) return undefined;
    if (part !== '[]' && part !== '{}') {
      return find((value as Record<string, unknown>)[part], depth + 1, path ? `${path}.${part}` : part);
    }
    for (const [key, child] of Object.entries(value)) {
      if (part === '{}' && !POSITION.test(key)) continue;
      const found = find(child, depth + 1, part === '[]' ? `${path}[${key}]` : `${path}.${key}`);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return find(definition, 0, '');
}
