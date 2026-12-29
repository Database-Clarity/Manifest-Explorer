/** Parser for the Clarity community database (perk notes with inline markup). */

import type {
  ClarityDescriptionEntry,
  ClarityIcon,
  ClarityLine,
  ClaritySegment,
  ClarityTone,
} from '../types/manifest';
import { isValidHashNumber, toUnsignedHash } from './hash';

/** How the database marks values that only apply to the enhanced version of a perk. */
export const ENHANCED_GLYPH = '🡅';

export const CLARITY_ICON_LABELS: Readonly<Record<ClarityIcon, string>> = {
  arc: 'Arc',
  solar: 'Solar',
  void: 'Void',
  stasis: 'Stasis',
  strand: 'Strand',
  kinetic: 'Kinetic',
  primary: 'Primary ammo',
  special: 'Special ammo',
  heavy: 'Heavy ammo',
  barrier: 'Barrier',
  overload: 'Overload',
  unstoppable: 'Unstoppable',
  hunter: 'Hunter',
  titan: 'Titan',
  warlock: 'Warlock',
};

const TONE_BY_CLASS = new Map<string, ClarityTone>([
  ['pve', 'pve'],
  ['pvp', 'pvp'],
  ['enhancedArrow', 'enhanced'],
  ['bold', 'bold'],
  ['yellow', 'yellow'],
  ['blue', 'blue'],
  ['green', 'green'],
  ['purple', 'purple'],
]);

/**
 * Few fonts carry the long arrow, and word joiners would end up in copied text
 * and hide values from search.
 */
function normalizeText(text: string): string {
  return text.replace(/🠚/gu, '→').replace(/\u2060/g, '').replace(/\s+/g, ' ');
}

/** Explanations are one level deep today; the limit only guards against bad data. */
const MAX_HINT_DEPTH = 4;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function toHash(value: unknown): number | undefined {
  const hash =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  // Some tools export hashes as signed integers.
  if (!Number.isInteger(hash) || hash < -0x80000000) return undefined;
  return hash < 0 ? toUnsignedHash(hash) : isValidHashNumber(hash) ? hash : undefined;
}

function classesOf(record: Record<string, unknown>): string[] {
  return Array.isArray(record.classNames)
    ? record.classNames.filter((name): name is string => typeof name === 'string')
    : [];
}

function tonesOf(classes: readonly string[]): ClarityTone[] {
  return classes.flatMap((name) => TONE_BY_CLASS.get(name) ?? []);
}

function isIcon(name: string): name is ClarityIcon {
  return Object.hasOwn(CLARITY_ICON_LABELS, name);
}

function safeLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function hintText(value: unknown, depth = 0): string {
  if (depth > MAX_HINT_DEPTH) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((line) => hintText(line, depth + 1).trim())
      .filter(Boolean)
      .join('\n');
  }
  const record = asRecord(value);
  if (!record) return '';
  if (typeof record.text === 'string') return record.text;
  return Array.isArray(record.linesContent)
    ? normalizeText(record.linesContent.map((segment) => hintText(segment, depth + 1)).join(''))
    : '';
}

function isPlain(segment: ClaritySegment): boolean {
  return !segment.icon && !segment.link && !segment.hint;
}

function hasSameTones(a: ClaritySegment, b: ClaritySegment): boolean {
  return (a.tones ?? []).join() === (b.tones ?? []).join();
}

function parseLine(value: unknown): ClarityLine {
  const line = asRecord(value);
  const segments: ClaritySegment[] = [];
  if (!line || !Array.isArray(line.linesContent)) return { segments };

  const lineTones = tonesOf(classesOf(line));
  let pendingIcon: ClarityIcon | undefined;
  let isBullet = false;

  const flushIcon = (): void => {
    if (pendingIcon) segments.push({ text: '', icon: pendingIcon });
    pendingIcon = undefined;
  };

  const push = (rawText: string, extra: Omit<ClaritySegment, 'text' | 'icon'>): void => {
    let text = normalizeText(rawText);
    const previous = segments.at(-1);
    if (!previous && !pendingIcon) {
      text = text.trimStart();
      if (!isBullet && text.startsWith('•')) {
        isBullet = true;
        text = text.slice(1).trimStart();
      }
    } else if (text.startsWith(' ') && (pendingIcon || previous?.text.endsWith(' '))) {
      // The icon sits directly before its word, so the space moves in front of it.
      text = text.slice(1);
      if (previous?.text && !/[\s([]$/.test(previous.text)) segments.push({ text: ' ' });
    }
    if (!text) return;
    const segment: ClaritySegment = {
      text,
      ...(pendingIcon ? { icon: pendingIcon } : {}),
      ...extra,
    };
    pendingIcon = undefined;
    if (previous && isPlain(previous) && isPlain(segment) && hasSameTones(previous, segment)) {
      previous.text += segment.text;
    } else {
      segments.push(segment);
    }
  };

  for (const item of line.linesContent) {
    const source = asRecord(item);
    if (!source) continue;
    const classes = classesOf(source);
    const icon = classes.find(isIcon);
    if (icon) {
      flushIcon();
      pendingIcon = icon;
    }
    if (typeof source.text !== 'string' || !source.text) continue;

    const tones = [...new Set([...lineTones, ...tonesOf(classes)])];
    const link = safeLink(source.link);
    const hint = hintText(source.title).trim();
    // The marker also occurs inside a value, as in "[🡅11%]".
    for (const part of source.text.split(/(🡅)/u)) {
      if (!part) continue;
      const partTones =
        part === ENHANCED_GLYPH ? [...new Set<ClarityTone>([...tones, 'enhanced'])] : tones;
      push(part, {
        ...(partTones.length > 0 ? { tones: partTones } : {}),
        ...(link ? { link } : {}),
        ...(hint ? { hint } : {}),
      });
    }
  }
  flushIcon();

  const last = segments.at(-1);
  if (last) {
    last.text = last.text.trimEnd();
    if (!last.text && !last.icon) segments.pop();
  }
  return { segments, ...(isBullet && segments.length > 0 ? { isBullet } : {}) };
}

/** Repeated blank lines collapse to one; leading and trailing ones are dropped. */
function parseContent(lines: readonly unknown[]): ClarityLine[] {
  const content: ClarityLine[] = [];
  for (const line of lines.map(parseLine)) {
    const isBlank = line.segments.length === 0;
    if (isBlank && (content.at(-1)?.segments.length ?? 0) === 0) continue;
    content.push(line);
  }
  if (content.at(-1)?.segments.length === 0) content.pop();
  return content;
}

function toPlainText(line: ClarityLine): string {
  return line.segments
    .map(({ text, icon, tones }, index) => {
      if (!text && icon) return ` ${CLARITY_ICON_LABELS[icon]} `;
      if (tones?.includes('enhanced') && text === ENHANCED_GLYPH) {
        return index === 0 ? 'Enhanced: ' : 'enhanced ';
      }
      return text;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Turn the published JSON into notes keyed by unsigned hash. Anything that does
 * not match the expected shape is skipped, so a bad upload never breaks the app.
 */
export function parseClarityDatabase(json: unknown): Map<number, ClarityDescriptionEntry> {
  const entries = new Map<number, ClarityDescriptionEntry>();
  for (const [key, value] of Object.entries(asRecord(json) ?? {})) {
    const record = asRecord(value);
    const lines = asRecord(record?.descriptions)?.en;
    const hash = toHash(key) ?? toHash(record?.hash);
    if (!record || hash === undefined || !Array.isArray(lines)) continue;
    const content = parseContent(lines);
    if (content.length === 0) continue;

    const name = asText(record.name);
    const type = asText(record.type);
    const uploadedBy = asText(record.uploadedBy);
    const itemHash = toHash(record.itemHash);
    entries.set(hash, {
      hash,
      ...(name ? { name } : {}),
      ...(type ? { type } : {}),
      ...(typeof record.lastUpload === 'number' && Number.isFinite(record.lastUpload)
        ? { lastUpload: record.lastUpload }
        : {}),
      ...(uploadedBy ? { uploadedBy } : {}),
      ...(itemHash !== undefined ? { itemHash } : {}),
      lines: content.map(toPlainText).filter(Boolean),
      content,
    });
  }
  return entries;
}
