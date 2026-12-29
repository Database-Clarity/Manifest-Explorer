import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const DEFAULT_SOURCE = 'https://raw.githubusercontent.com/Bungie-net/api/master/openapi.json';
const FALLBACK_LICENSE = `BSD 3-Clause License

Copyright (c) 2025, Bungie, Inc.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const outputPath = path.resolve(scriptDir, '../src/data/manifestDocs.json');
const input = process.argv[2];

if (!input) {
  console.error('Usage: node scripts/build-manifest-docs.mjs <openapi.json path or URL>');
  process.exit(1);
}

const isUrl = /^https?:\/\//i.test(input);

async function readText(target) {
  if (/^https?:\/\//i.test(target)) {
    const response = await fetch(target, {
      headers: { 'User-Agent': 'manifest-explorer-docs-build' },
    });
    if (!response.ok) throw new Error(`Failed to fetch ${target}: HTTP ${response.status}`);
    return response.text();
  }
  return fs.promises.readFile(target, 'utf8');
}

async function readLicense() {
  try {
    const licenseTarget = isUrl ? new URL('LICENSE', input).href : path.join(path.dirname(input), 'LICENSE');
    const text = await readText(licenseTarget);
    if (text.trim()) return text.replace(/\r\n?/g, '\n').trim();
  } catch {
    // Fall through to the bundled copy of the same BSD-3-Clause notice.
  }
  return FALLBACK_LICENSE;
}

function tidy(text) {
  if (typeof text !== 'string') return undefined;
  const cleaned = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .trim();
  return cleaned || undefined;
}

const shortName = (name) => name.slice(name.lastIndexOf('.') + 1);
const refName = (ref) => {
  if (typeof ref !== 'string') return undefined;
  const prefix = '#/components/schemas/';
  return ref.startsWith(prefix) ? shortName(ref.slice(prefix.length)) : undefined;
};

const spec = JSON.parse(await readText(input));
const schemas = spec.components?.schemas;
if (!schemas || typeof schemas !== 'object') throw new Error('OpenAPI spec has no components.schemas');

const names = Object.keys(schemas);
const byShort = new Map();
for (const name of names) {
  const short = shortName(name);
  if (byShort.has(short)) throw new Error(`Duplicate schema short name: ${short}`);
  byShort.set(short, name);
}

// All manifest table roots, plus nested object schemas reachable from them.
const roots = names.filter((name) => {
  const short = shortName(name);
  return 'x-mobile-manifest-name' in schemas[name] || /^Destiny.*Definition$/.test(short);
});
const included = new Set(roots);
const queue = [...roots];
while (queue.length > 0) {
  const name = queue.pop();
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }
    const ref = refName(node.$ref);
    if (ref) {
      const target = byShort.get(ref);
      if (!target) throw new Error(`Missing schema $ref: ${ref}`);
      if (!included.has(target)) {
        included.add(target);
        queue.push(target);
      }
    }
    if (node.properties) for (const value of Object.values(node.properties)) collect(value);
    if (node.items) collect(node.items);
    if (node.additionalProperties && typeof node.additionalProperties === 'object') {
      collect(node.additionalProperties);
    }
    if (node.allOf) collect(node.allOf);
  };
  collect(schemas[name]);
}

function scalarType(node) {
  if (!node || typeof node !== 'object') return undefined;
  return node.format || node.type;
}

function enumInfo(...nodes) {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const enumRef = refName(node['x-enum-reference']?.$ref);
    if (!enumRef) continue;
    const info = { e: enumRef };
    if (node['x-enum-is-bitmask'] === true) info.b = 1;
    return info;
  }
  return {};
}

function mappedInfo(...nodes) {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const mappedRef = refName(node['x-mapped-definition']?.$ref);
    if (mappedRef) return { r: mappedRef };
  }
  return {};
}

function extractProp(prop) {
  const out = {};
  const description = tidy(prop.description);
  if (description) out.d = description;

  const refs = [prop.$ref, ...(Array.isArray(prop.allOf) ? prop.allOf.map((part) => part.$ref) : [])];
  const directRef = refs.map(refName).find(Boolean);
  const mapped = mappedInfo(
    prop,
    prop.items,
    prop.additionalProperties,
    prop['x-dictionary-key'],
  );
  const enumRefs = enumInfo(prop, prop.items, prop.additionalProperties, prop['x-dictionary-key']);

  if (prop.type === 'array' || prop.items) {
    out.a = 1;
    const items = prop.items ?? {};
    const itemRef = refName(items.$ref) ?? refName(items.allOf?.[0]?.$ref);
    if (itemRef) out.s = itemRef;
    else {
      const itemType = scalarType(items);
      if (itemType) out.t = itemType;
    }
  } else if (prop.type === 'object' && prop.additionalProperties && typeof prop.additionalProperties === 'object') {
    out.m = 1;
    const value = prop.additionalProperties;
    const valueRef = refName(value.$ref) ?? refName(value.allOf?.[0]?.$ref);
    if (valueRef) {
      out.s = valueRef;
    } else if (value.type === 'array' || value.items) {
      out.a = 1;
      const itemRef = refName(value.items?.$ref) ?? refName(value.items?.allOf?.[0]?.$ref);
      if (itemRef) out.s = itemRef;
      else {
        const itemType = scalarType(value.items);
        if (itemType) out.t = itemType;
      }
    } else if (value.type === 'object' && value.additionalProperties && typeof value.additionalProperties === 'object') {
      out.t = 'object';
    } else {
      const valueType = scalarType(value);
      if (valueType) out.t = valueType;
    }
  } else if (directRef) {
    out.s = directRef;
  } else {
    const type = scalarType(prop);
    if (type) out.t = type;
  }

  if (mapped.r) out.r = mapped.r;
  if (enumRefs.e) {
    out.e = enumRefs.e;
    if (enumRefs.b) out.b = 1;
  }
  return out;
}

function sortKeys(object) {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const resultSchemas = {};
const sortedShortNames = [...included].map((name) => shortName(name)).sort();
for (const short of sortedShortNames) {
  const schema = schemas[byShort.get(short)];
  const stored = { q: byShort.get(short) };
  const description = tidy(schema.description);
  if (description) stored.d = description;
  const props = {};
  for (const key of Object.keys(schema.properties ?? {}).sort()) {
    const prop = schema.properties[key];
    if (!prop || typeof prop !== 'object') continue;
    props[key] = extractProp(prop);
  }
  if (Object.keys(props).length > 0) stored.p = props;
  resultSchemas[short] = stored;
}

const version = typeof spec.info?.version === 'string' ? spec.info.version : '';
const source = isUrl ? input : DEFAULT_SOURCE;
const license = await readLicense();

const lines = ['{'];
lines.push(`"version":${JSON.stringify(version)},`);
lines.push(`"source":${JSON.stringify(source)},`);
lines.push(`"license":${JSON.stringify(license)},`);
lines.push('"schemas":{');
sortedShortNames.forEach((short, index) => {
  const comma = index === sortedShortNames.length - 1 ? '' : ',';
  lines.push(`${JSON.stringify(short)}:${JSON.stringify(resultSchemas[short])}${comma}`);
});
lines.push('}');
lines.push('}');
const text = `${lines.join('\n')}\n`;

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, text, 'utf8');

const rawBytes = Buffer.byteLength(text, 'utf8');
const gzipBytes = zlib.gzipSync(Buffer.from(text), { level: 9 }).length;
const propertyCount = Object.values(resultSchemas).reduce(
  (total, schema) => total + Object.keys(schema.p ?? {}).length,
  0,
);
console.log(`Wrote ${outputPath}`);
console.log(`Version: ${version}`);
console.log(`Schemas: ${sortedShortNames.length}, properties: ${propertyCount}`);
console.log(`Raw: ${rawBytes} bytes (${(rawBytes / 1024).toFixed(1)} kB)`);
console.log(`Gzip: ${gzipBytes} bytes (${(gzipBytes / 1024).toFixed(1)} kB)`);
if (gzipBytes > 60 * 1024) {
  console.warn('Warning: gzip size is above 60 kB');
}
