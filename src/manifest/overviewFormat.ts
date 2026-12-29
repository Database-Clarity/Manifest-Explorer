import { DestinyUnlockValueUIStyle } from './enums';

const HOUR = 60;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

function unit(value: number, name: string): string {
  return `${value.toLocaleString()} ${name}${value === 1 ? '' : 's'}`;
}

/** A value that only a signed-in character has. A shortened text can end inside one. */
const PLAYER_VALUE = /\{var:\d*(?:\}|…$)/g;
/** Pictures in the font of the game, which show up as empty boxes anywhere else. */
const GAME_GLYPHS = /[\uE000-\uF8FF]+ ?/g;

/** Game text without the parts that only the game can fill in. */
export function toPlainText(text: string): string {
  return text.replace(PLAYER_VALUE, '?').replace(GAME_GLYPHS, '');
}

export function hasPlayerValues(data: unknown): boolean {
  return JSON.stringify(data).search(PLAYER_VALUE) >= 0;
}

/** 10080 -> "1 week", 1860 -> "1 day 7 hours". */
export function formatMinutes(minutes: number): string {
  const total = Math.round(Math.abs(minutes));
  if (total > 0 && total % WEEK === 0) return unit(total / WEEK, 'week');
  const parts = [
    [Math.floor(total / DAY), 'day'],
    [Math.floor((total % DAY) / HOUR), 'hour'],
    [total % HOUR, 'minute'],
  ] as const;
  const text = parts
    .filter(([value]) => value > 0)
    .map(([value, name]) => unit(value, name))
    .join(' ');
  return text || '0 minutes';
}

/** Seconds as a short duration: 43200 -> "12 hours", 1.5 -> "1.5 seconds". */
export function formatSeconds(seconds: number): string {
  if (seconds < 60) return unit(Number(seconds.toFixed(2)), 'second');
  const rest = Math.round(seconds % 60);
  const minutes = formatMinutes(Math.floor(seconds / 60));
  return rest > 0 ? `${minutes} ${unit(rest, 'second')}` : minutes;
}

/** Milliseconds as a clock value, the way the game shows timed goals. */
function formatClock(milliseconds: number): string {
  const total = Math.floor(milliseconds / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

/**
 * Completion value of an objective in its in-game notation. Returns undefined
 * for plain "do it once" checkboxes, where a goal of 1 adds nothing.
 */
export function formatObjectiveGoal(goal: number, style?: number): string | undefined {
  if (goal <= 0) return undefined;
  switch (DestinyUnlockValueUIStyle[style ?? 0]) {
    case 'Checkbox':
    case 'Hidden':
      return goal === 1 ? undefined : goal.toLocaleString();
    case 'ExplicitPercentage':
      return `${goal.toLocaleString()}%`;
    case 'FractionFloat':
      return (goal / 100).toLocaleString();
    case 'TimeDuration':
      return formatClock(goal);
    case 'Automatic':
      return goal === 1 ? undefined : goal.toLocaleString();
    default:
      return goal.toLocaleString();
  }
}

export function formatOverviewDate(value: string | number): string | undefined {
  const date = new Date(typeof value === 'number' ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatOverviewNumber(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

/** Enum members and field names in words: "AutoRifle" -> "Auto Rifle". */
export function splitWords(text: string): string {
  return text
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\bPv ([EP])\b/g, 'Pv$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const ACRONYMS: Readonly<Record<string, string>> = {
  ui: 'UI',
  hud: 'HUD',
  pvp: 'PvP',
  pve: 'PvE',
  id: 'ID',
  pgcr: 'PGCR',
};

/** "option" -> "options", "related activity" -> "related activities". */
function plural(text: string): string {
  if (/[^aeiou]y$/.test(text)) return text.replace(/y$/, 'ies');
  if (/(?:ss|x|ch|sh)$/.test(text)) return `${text}es`;
  return text.endsWith('s') ? text : `${text}s`;
}

/** Readable label for a manifest field: "requiredTraitHash" -> "Required trait". */
export function humanizeField(field: string): string {
  const trimmed =
    field.replace(/(?:Hashes|Hash|HashList|List)$/, '').replace(/(.)PresentationNode$/, '$1') || field;
  const words = splitWords(trimmed).toLowerCase().split(' ');
  const joined = words.map((word) => ACRONYMS[word] ?? word).join(' ');
  const text = /Hash(?:es|List)$/.test(field) ? plural(joined) : joined;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
