import { TABLE_SUMMARIES } from './tableSummaries';

export interface FieldDoc {
  /** Dotted path with [] for array positions and {} for map keys. */
  path: string;
  /** e.g. "uint32", "string", "boolean", "SocketType hash", "PlugSource flags", "object list". */
  type: string;
  description?: string;
  /** Full table name the hash points at. */
  table?: string;
}

export interface TableDoc {
  /** Our one-liner. */
  summary?: string;
  /** Bungie's own text. */
  description?: string;
  /** Page in Bungie's API docs. */
  url?: string;
}

export interface ManifestDocs {
  table(table: string): TableDoc | undefined;
  field(table: string, path: string): FieldDoc | undefined;
}

interface StoredProp {
  d?: string;
  t?: string;
  a?: 1;
  m?: 1;
  s?: string;
  r?: string;
  e?: string;
  b?: 1;
}

interface StoredSchema {
  q: string;
  d?: string;
  p?: Record<string, StoredProp>;
}

interface StoredDocs {
  version: string;
  source: string;
  license: string;
  schemas: Record<string, StoredSchema>;
}

type PathToken =
  | { kind: 'name'; name: string }
  | { kind: 'bracket'; value: string | null }
  | { kind: 'map' };

type Cursor =
  | { kind: 'schema'; schema: string; path: string }
  | { kind: 'prop'; prop: StoredProp; path: string };

const DOCS_BASE = 'https://bungie-net.github.io/multi/schema_';

const COMMON_FIELDS: Readonly<Record<string, { type: string; description: string }>> = {
  hash: {
    type: 'uint32',
    description: 'Unique ID of this entry within its table; other entries point at it with this number.',
  },
  index: {
    type: 'int32',
    description: "Entry position in Bungie's source table.",
  },
  redacted: {
    type: 'boolean',
    description: 'True when Bungie has an entry for this hash but hides its data for now.',
  },
  blacklisted: {
    type: 'boolean',
    description: 'True when Bungie excludes this entry from normal game use.',
  },
};

const hasOwn = (object: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(object, key);

let docsPromise: Promise<ManifestDocs> | undefined;

function shortTableName(table: string): string {
  let short = table;
  if (short.startsWith('Destiny')) short = short.slice('Destiny'.length);
  if (short.endsWith('Definition')) short = short.slice(0, -'Definition'.length);
  if (short.endsWith('Lite')) short = short.slice(0, -'Lite'.length);
  return short || table;
}

function enumTypeName(name: string): string {
  const short = name.slice(name.lastIndexOf('.') + 1);
  if (
    short.startsWith('Destiny') &&
    short.length > 'Destiny'.length &&
    short['Destiny'.length] === short['Destiny'.length]!.toUpperCase()
  ) {
    return short.slice('Destiny'.length);
  }
  return short;
}

function baseType(prop: StoredProp): string {
  if (prop.r) return `${shortTableName(prop.r)} hash`;
  if (prop.e) return `${enumTypeName(prop.e)}${prop.b ? ' flags' : ''}`;
  if (prop.t) return prop.t;
  if (prop.s) return 'object';
  return 'object';
}

function propType(prop: StoredProp): string {
  if (prop.m) {
    if (prop.a) {
      const element: StoredProp = { ...prop, m: undefined, a: undefined, r: undefined, e: undefined, b: undefined };
      return `${baseType(element)} list map`;
    }
    const value: StoredProp = { ...prop, m: undefined, r: undefined, e: undefined, b: undefined };
    return `${baseType(value)} map`;
  }
  if (prop.a) {
    const element: StoredProp = { ...prop, a: undefined };
    return `${baseType(element)} list`;
  }
  return baseType(prop);
}

function propDescription(prop: StoredProp, schemas: Record<string, StoredSchema>): string | undefined {
  if (prop.d) return prop.d;
  if (prop.s) return schemas[prop.s]?.d;
  return undefined;
}

function parsePath(input: string): PathToken[] | null {
  const text = input.trim();
  if (!text) return null;
  const tokens: PathToken[] = [];
  let index = 0;
  let expectName = true;
  while (index < text.length) {
    const char = text[index]!;
    if (char === '.') {
      if (expectName) return null;
      index += 1;
      expectName = true;
      continue;
    }
    if (expectName) {
      if (char === '[' || char === '{') return null;
      const start = index;
      while (index < text.length && text[index] !== '.' && text[index] !== '[' && text[index] !== '{') {
        index += 1;
      }
      const name = text.slice(start, index);
      if (!name) return null;
      tokens.push({ kind: 'name', name });
      expectName = false;
      continue;
    }
    if (char === '[') {
      const end = text.indexOf(']', index + 1);
      if (end < 0) return null;
      const inner = text.slice(index + 1, end).trim();
      tokens.push({ kind: 'bracket', value: inner === '' ? null : inner });
      index = end + 1;
      continue;
    }
    if (char === '{') {
      if (text[index + 1] !== '}') return null;
      tokens.push({ kind: 'map' });
      index += 2;
      continue;
    }
    return null;
  }
  if (expectName) return null;
  return tokens;
}

function lookupField(
  schemas: Record<string, StoredSchema>,
  table: string,
  rawPath: string,
): FieldDoc | undefined {
  if (typeof rawPath !== 'string') return undefined;
  const schema = hasOwn(schemas, table) ? schemas[table] : undefined;
  const knownTable = schema !== undefined || hasOwn(TABLE_SUMMARIES, table);
  if (!knownTable) return undefined;

  const path = rawPath.trim();
  if (!path) return undefined;

  if (hasOwn(COMMON_FIELDS, path)) {
    const common = COMMON_FIELDS[path]!;
    return { path, type: common.type, description: common.description };
  }
  if (!schema) return undefined;

  const tokens = parsePath(path);
  if (!tokens) return undefined;

  let cursor: Cursor = { kind: 'schema', schema: table, path: '' };
  for (const token of tokens) {
    if (cursor.kind === 'schema') {
      if (token.kind !== 'name') return undefined;
      const props: Record<string, StoredProp> | undefined = schemas[cursor.schema]?.p;
      if (!props || !hasOwn(props, token.name)) return undefined;
      cursor = {
        kind: 'prop',
        prop: props[token.name]!,
        path: cursor.path ? `${cursor.path}.${token.name}` : token.name,
      };
      continue;
    }

    const { prop }: { prop: StoredProp } = cursor;
    if (prop.m) {
      if (token.kind === 'bracket' && token.value !== null && !/^\d+$/.test(token.value)) return undefined;
      const value: StoredProp = {};
      if (prop.s !== undefined) value.s = prop.s;
      if (prop.t !== undefined) value.t = prop.t;
      if (prop.a) value.a = 1;
      cursor = { kind: 'prop', prop: value, path: `${cursor.path}{}` };
      continue;
    }
    if (prop.a) {
      if (token.kind !== 'bracket') return undefined;
      if (token.value !== null && !/^\d+$/.test(token.value)) return undefined;
      const item: StoredProp = {};
      if (prop.d !== undefined) item.d = prop.d;
      if (prop.t !== undefined) item.t = prop.t;
      if (prop.s !== undefined) item.s = prop.s;
      if (prop.r !== undefined) item.r = prop.r;
      if (prop.e !== undefined) item.e = prop.e;
      if (prop.b) item.b = 1;
      cursor = { kind: 'prop', prop: item, path: `${cursor.path}[]` };
      continue;
    }
    if (prop.s) {
      if (token.kind !== 'name') return undefined;
      const props: Record<string, StoredProp> | undefined = schemas[prop.s]?.p;
      if (!props || !hasOwn(props, token.name)) return undefined;
      cursor = { kind: 'prop', prop: props[token.name]!, path: `${cursor.path}.${token.name}` };
      continue;
    }
    return undefined;
  }

  if (cursor.kind === 'schema') {
    const doc: FieldDoc = { path: cursor.path, type: 'object' };
    const description = schemas[cursor.schema]?.d;
    if (description) doc.description = description;
    return doc;
  }

  const description = propDescription(cursor.prop, schemas);
  const doc: FieldDoc = { path: cursor.path, type: propType(cursor.prop) };
  if (description) doc.description = description;
  if (cursor.prop.r) doc.table = cursor.prop.r;
  return doc;
}

function createManifestDocs(data: StoredDocs): ManifestDocs {
  const schemas = data.schemas;
  return {
    table(table: string): TableDoc | undefined {
      const schema = hasOwn(schemas, table) ? schemas[table] : undefined;
      const summary = hasOwn(TABLE_SUMMARIES, table) ? TABLE_SUMMARIES[table] : undefined;
      if (!schema && summary === undefined) return undefined;
      const doc: TableDoc = {};
      if (summary !== undefined) doc.summary = summary;
      if (schema) {
        if (schema.d) doc.description = schema.d;
        if (schema.q) doc.url = `${DOCS_BASE}${schema.q.replace(/\./g, '-')}.html`;
      }
      return doc;
    },
    field(table: string, path: string): FieldDoc | undefined {
      return lookupField(schemas, table, path);
    },
  };
}

export function loadManifestDocs(): Promise<ManifestDocs> {
  if (!docsPromise) {
    docsPromise = import('../data/manifestDocs.json').then((module) => {
      const data = (module as unknown as { default: StoredDocs }).default;
      return createManifestDocs(data);
    });
    docsPromise.catch(() => {
      docsPromise = undefined;
    });
  }
  return docsPromise;
}

export function describeTable(table: string): string | undefined {
  return hasOwn(TABLE_SUMMARIES, table) ? TABLE_SUMMARIES[table] : undefined;
}
