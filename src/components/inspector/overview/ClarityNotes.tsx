import {
  useId,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { CLARITY_ICON_LABELS, ENHANCED_GLYPH } from '../../../manifest/clarity';
import { bungieAssetUrl } from '../../../manifest/hash';
import { formatOverviewDate } from '../../../manifest/overviewFormat';
import type {
  ClarityDescriptionEntry,
  ClarityIcon,
  ClarityLine,
  ClaritySegment,
  ClarityTone,
} from '../../../types/manifest';
import { ClarityLogoMark } from '../../../ui/Icons';
import styles from './ClarityNotes.module.scss';

const CLARITY_URL = 'https://d2clarity.com';

const ICON_DIR = '/common/destiny2_content/icons';
/**
 * The game's own symbols, drawn as masks so they take a theme-aware colour.
 * Bungie serves this folder with open CORS headers, which masks need.
 */
const ICON_PATHS: Readonly<Record<ClarityIcon, string>> = {
  arc: `${ICON_DIR}/DestinyDamageTypeDefinition_092d066688b879c807c3b460afdd61e6.png`,
  solar: `${ICON_DIR}/DestinyDamageTypeDefinition_2a1773e10968f2d088b97c22b22bba9e.png`,
  void: `${ICON_DIR}/DestinyDamageTypeDefinition_ceb2f6197dccf3958bb31cc783eb97a0.png`,
  stasis: `${ICON_DIR}/DestinyDamageTypeDefinition_530c4c3e7981dc2aefd24fd3293482bf.png`,
  strand: `${ICON_DIR}/DestinyDamageTypeDefinition_b2fe51a94f3533f97079dfa0d27a4096.png`,
  kinetic: `${ICON_DIR}/DestinyDamageTypeDefinition_3385a924fd3ccb92c343ade19f19a370.png`,
  primary: `${ICON_DIR}/99f3733354862047493d8550e46a45ec.png`,
  special: `${ICON_DIR}/d920203c4fd4571ae7f39eb5249eaecb.png`,
  heavy: `${ICON_DIR}/78ef0e2b281de7b60c48920223e0f9b1.png`,
  barrier: `${ICON_DIR}/DestinyBreakerTypeDefinition_07b9ba0194e85e46b258b04783e93d5d.png`,
  overload: `${ICON_DIR}/DestinyBreakerTypeDefinition_da558352b624d799cf50de14d7cb9565.png`,
  unstoppable: `${ICON_DIR}/DestinyBreakerTypeDefinition_825a438c85404efd6472ff9e97fc7251.png`,
  hunter: `${ICON_DIR}/05e32a388d9a65a0ef59b2193eee2db4.png`,
  titan: `${ICON_DIR}/46a19ddd00d0f6ca822230943103b54a.png`,
  warlock: `${ICON_DIR}/e4006d9a8fe167bd7e83193d7601c89a.png`,
};

type Audience = 'pve' | 'pvp';
const AUDIENCE_LABELS: Readonly<Record<Audience, string>> = { pve: 'PvE', pvp: 'PvP' };

function cx(...names: (string | false | undefined)[]): string | undefined {
  return names.filter(Boolean).join(' ') || undefined;
}

/** Read aloud but not drawn. Copied along with the text only when it adds meaning. */
function Spoken({ children, isCopied }: { children: ReactNode; isCopied?: boolean }): ReactNode {
  return <span className={cx(styles.spoken, !isCopied && styles.uncopied)}>{children}</span>;
}

function NoteIcon({ icon, text }: { icon: ClarityIcon; text: string }): ReactNode {
  const label = CLARITY_ICON_LABELS[icon];
  const [keyword = label] = label.split(' ');
  const isNamed = text.toLowerCase().startsWith(keyword.toLowerCase());
  return (
    <>
      <span
        className={cx(styles.icon, styles[icon], !text && styles.trailing)}
        style={{ '--symbol': `url("${bungieAssetUrl(ICON_PATHS[icon])}")` } as CSSProperties}
        title={label}
        aria-hidden="true"
      />
      {isNamed ? null : <Spoken isCopied={!text}>{text ? `${label} ` : ` ${label}`}</Spoken>}
    </>
  );
}

function EnhancedMark({ isLineStart }: { isLineStart: boolean }): ReactNode {
  return (
    <>
      <span title="Enhanced version">
        <svg
          className={styles.enhanced}
          viewBox="0 0 10 14"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M5 0.5 9.5 6.5H6.75V13.5H3.25V6.5H0.5Z" />
        </svg>
      </span>
      <Spoken isCopied>{isLineStart ? 'Enhanced: ' : 'enhanced '}</Spoken>
    </>
  );
}

function isEnhancedMark(segment: ClaritySegment | undefined): boolean {
  return segment?.text === ENHANCED_GLYPH;
}

function audienceOf(segments: readonly ClaritySegment[], index: number): Audience | undefined {
  const segment = segments[index];
  const own = segment?.tones?.find((tone): tone is Audience => tone === 'pve' || tone === 'pvp');
  // The marker belongs to the value it introduces.
  return own ?? (isEnhancedMark(segment) ? audienceOf(segments, index + 1) : undefined);
}

interface HintControl {
  id: string;
  isOpen: boolean;
  toggle: () => void;
}

function SegmentText({
  segment,
  text,
  hint,
}: {
  segment: ClaritySegment;
  text: string;
  hint?: HintControl;
}): ReactNode {
  const className = cx(
    ...(segment.tones ?? [])
      .filter((tone: ClarityTone) => tone !== 'pve' && tone !== 'pvp' && tone !== 'enhanced')
      .map((tone) => styles[tone]),
  );
  if (segment.link) {
    return (
      <a
        className={cx(styles.link, className)}
        href={segment.link}
        target="_blank"
        rel="noopener noreferrer"
        title={`Opens ${new URL(segment.link).hostname}`}
      >
        {text}
        <Spoken> (opens in new tab)</Spoken>
      </a>
    );
  }
  if (segment.hint && hint) {
    return (
      // A span instead of a button keeps the term selectable and lets it wrap.
      <span
        className={cx(styles.term, className)}
        role="button"
        tabIndex={0}
        aria-expanded={hint.isOpen}
        aria-controls={hint.isOpen ? hint.id : undefined}
        title={hint.isOpen ? undefined : segment.hint}
        onClick={hint.toggle}
        onKeyDown={(event: KeyboardEvent<HTMLSpanElement>) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          hint.toggle();
        }}
      >
        {text}
      </span>
    );
  }
  return className ? <span className={className}>{text}</span> : text;
}

/**
 * Browsers may break a line on either side of a symbol. Each one is therefore
 * kept with the word it introduces and with an opening bracket or quote.
 */
function SegmentRun({
  segments,
  isLineStart,
  hintFor,
}: {
  segments: readonly ClaritySegment[];
  isLineStart: boolean;
  hintFor: (segment: ClaritySegment) => HintControl | undefined;
}): ReactNode {
  const nodes: ReactNode[] = [];
  let together: ReactNode[] = [];
  const flush = (): void => {
    if (together.length === 0) return;
    nodes.push(<span key={`together-${nodes.length}`} className={styles.together}>{together}</span>);
    together = [];
  };

  segments.forEach((segment, index) => {
    if (segment.icon) {
      together.push(<NoteIcon key={`icon-${index}`} icon={segment.icon} text={segment.text} />);
    }
    if (isEnhancedMark(segment)) {
      together.push(<EnhancedMark key={`mark-${index}`} isLineStart={isLineStart && index === 0} />);
      return;
    }

    const next = segments[index + 1];
    const isBeforeSymbol = next?.icon !== undefined || isEnhancedMark(next);
    const isInteractive = Boolean(segment.link ?? segment.hint);
    let head = '';
    let body = segment.text;
    let tail = '';
    if (together.length > 0) {
      head = isInteractive ? body : (/^\s*\S*/.exec(body)?.[0] ?? '');
      body = body.slice(head.length);
    }
    if (!isInteractive && isBeforeSymbol) {
      tail = /\S+$/.exec(body)?.[0] ?? '';
      body = body.slice(0, body.length - tail.length);
    }
    const part = (text: string, key: string): ReactNode => (
      <SegmentText key={`${key}-${index}`} segment={segment} text={text} hint={hintFor(segment)} />
    );
    if (head) together.push(part(head.trimStart(), 'head'));
    if (body) {
      flush();
      nodes.push(part(body, 'body'));
    }
    if (tail) together.push(part(tail, 'tail'));
    else if (body || !isBeforeSymbol) flush();
  });
  flush();
  return nodes;
}

/**
 * Colour is never the only signal: the database writes PvP values in brackets
 * next to their PvE counterpart, and any value without such a pair is labelled.
 */
function AudienceValue({
  audience,
  text,
  isPaired,
  children,
}: {
  audience: Audience;
  text: string;
  isPaired: boolean;
  children: ReactNode;
}): ReactNode {
  const label = AUDIENCE_LABELS[audience];
  if (text.toLowerCase().includes(audience)) {
    return <span className={styles[audience]}>{children}</span>;
  }
  return (
    <span className={styles[audience]} title={`${label} value`}>
      {children}
      {isPaired ? <Spoken> in {label}</Spoken> : <small className={styles.tag}>{`\u00a0${label}`}</small>}
    </span>
  );
}

function NoteLine({ line }: { line: ClarityLine }): ReactNode {
  const id = useId();
  const [selected, setSelected] = useState<ClaritySegment | null>(null);
  const { segments } = line;
  // The same row can receive another perk's line.
  const openHint = selected && segments.includes(selected) ? selected : null;

  const runs: { audience?: Audience; segments: ClaritySegment[] }[] = [];
  segments.forEach((segment, index) => {
    const audience = audienceOf(segments, index);
    const current = runs.at(-1);
    if (current && current.audience === audience) current.segments.push(segment);
    else runs.push({ audience, segments: [segment] });
  });
  const textOf = (run: (typeof runs)[number]): string => run.segments.map(({ text }) => text).join('');
  const isBracketed = (run: (typeof runs)[number]): boolean =>
    run.audience === 'pvp' && textOf(run).replace(ENHANCED_GLYPH, '').startsWith('[');

  const hintFor = (segment: ClaritySegment): HintControl | undefined =>
    segment.hint
      ? {
          id,
          isOpen: openHint === segment,
          toggle: () => setSelected(openHint === segment ? null : segment),
        }
      : undefined;

  return (
    <>
      {runs.map((run, index) => {
        const content = (
          <SegmentRun key={index} segments={run.segments} isLineStart={index === 0} hintFor={hintFor} />
        );
        if (!run.audience) return content;
        return (
          <AudienceValue
            key={index}
            audience={run.audience}
            text={textOf(run)}
            isPaired={isBracketed(run) || (run.audience === 'pve' && runs.slice(index + 1).some(isBracketed))}
          >
            {content}
          </AudienceValue>
        );
      })}
      {openHint?.hint ? (
        <span id={id} role="note" className={styles.hint}>
          {openHint.hint}
        </span>
      ) : null}
    </>
  );
}

type Block = { kind: 'text' | 'list'; lines: ClarityLine[] };

/** Paragraph groups split at blank lines, each a run of text lines and lists. */
function toGroups(content: readonly ClarityLine[]): Block[][] {
  const groups: Block[][] = [];
  let group: Block[] | undefined;
  for (const line of content) {
    if (line.segments.length === 0) {
      group = undefined;
      continue;
    }
    if (!group) groups.push((group = []));
    const kind = line.isBullet ? 'list' : 'text';
    const block = group.at(-1);
    if (block?.kind === kind) block.lines.push(line);
    else group.push({ kind, lines: [line] });
  }
  return groups;
}

export function ClarityNotes({
  entry,
  isCompact = false,
}: {
  entry: ClarityDescriptionEntry;
  /** Smaller type and no footer, for use inside a hover card. */
  isCompact?: boolean;
}): ReactNode {
  const updated = entry.lastUpload ? formatOverviewDate(entry.lastUpload / 1000) : undefined;
  const byline = [entry.uploadedBy ? `by ${entry.uploadedBy}` : '', updated ?? '']
    .filter(Boolean)
    .join(', ');
  const hasPvp = entry.content.some(({ segments }) =>
    segments.some(({ tones, text }) => tones?.includes('pvp') && text.startsWith('[')),
  );

  return (
    <div className={cx(styles.notes, isCompact && styles.compact)}>
      {isCompact ? (
        // Tells these notes apart from the text of the manifest around them.
        <span className={styles.mark} title="Clarity notes, not part of the manifest">
          <ClarityLogoMark size={12} />
          <Spoken>Clarity notes: </Spoken>
        </span>
      ) : null}
      {toGroups(entry.content).map((group, groupIndex) => (
        <div key={groupIndex} className={styles.group}>
          {group.map((block, blockIndex) =>
            block.kind === 'list' ? (
              <ul key={blockIndex}>
                {block.lines.map((line, index) => (
                  <li key={index}>
                    <NoteLine line={line} />
                  </li>
                ))}
              </ul>
            ) : (
              block.lines.map((line, index) => (
                <p key={`${blockIndex}-${index}`}>
                  <NoteLine line={line} />
                </p>
              ))
            ),
          )}
        </div>
      ))}
      {isCompact ? null : (
        <footer className={styles.footer}>
          {byline ? <span>Updated {byline}</span> : null}
          {hasPvp ? (
            <span title="Values in brackets apply in PvP">
              <span className={styles.pve}>PvE</span> <span className={styles.pvp}>[PvP]</span>
            </span>
          ) : null}
          <a className={styles.link} href={CLARITY_URL} target="_blank" rel="noopener noreferrer">
            Clarity database
            <Spoken> (opens in new tab)</Spoken>
          </a>
        </footer>
      )}
    </div>
  );
}
