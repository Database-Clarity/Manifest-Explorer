import { Fragment, useState, type CSSProperties, type ReactNode } from 'react';
import { bungieAssetUrl } from '../../../manifest/hash';
import type { OverviewFact, OverviewMedia, OverviewText } from '../../../manifest/overviewModel';
import type { ResolvedHashSummary } from '../../../types/manifest';
import { ChevronRightIcon } from '../../../ui/Icons';
import { FieldButton } from './FieldCard';
import { LinkChip, LinkChips, RefLink, useOverviewActions } from './links';
import styles from './Overview.module.scss';

const TRAIL_LIMIT = 2;

/** Where the definition sits in Collections, Triumphs, and similar trees. */
export function Trails({ trails }: { trails: ResolvedHashSummary[][] }): ReactNode {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? trails : trails.slice(0, TRAIL_LIMIT);
  const rest = trails.length - shown.length;
  return (
    <div className={styles.trails}>
      {shown.map((trail) => (
        <nav key={trail.map(({ hash }) => hash).join('>')} className={styles.trail} aria-label="Found in">
          {trail.map((node, index) => (
            <Fragment key={node.hash}>
              {index > 0 ? <ChevronRightIcon size={11} /> : null}
              <RefLink
                target={{
                  table: node.table,
                  hash: node.hash,
                  ...(node.name ? { label: node.name } : {}),
                  ...(node.icon ? { icon: node.icon } : {}),
                }}
                className={styles.inlineLink}
              >
                {node.name || `Node ${node.hash}`}
              </RefLink>
            </Fragment>
          ))}
        </nav>
      ))}
      {rest > 0 ? (
        <button type="button" className={styles.inlineLink} onClick={() => setShowAll(true)}>
          {rest} more {rest === 1 ? 'place' : 'places'}
        </button>
      ) : null}
    </div>
  );
}

const TEXT_CLASS: Record<OverviewText['tone'], string | undefined> = {
  body: styles.prose,
  flavor: styles.flavor,
  source: styles.metaLine,
  note: styles.metaLine,
};

export function Texts({ texts }: { texts: OverviewText[] }): ReactNode {
  return texts.map((text) => {
    // Most of these texts bring their own label, such as "Source:" or "Quelle:".
    const hasLabel = /^[^:：.]{1,40}[:：]/.test(text.text);
    const label = text.tone === 'source' && !hasLabel ? 'Source' : text.label;
    return (
      <p key={text.path} className={TEXT_CLASS[text.tone]}>
        {label ? <span className={styles.metaLabel}>{label}: </span> : null}
        {text.text}
      </p>
    );
  });
}

function FactValue({ fact }: { fact: OverviewFact }): ReactNode {
  const label = fact.label.toLowerCase();
  return (
    <>
      {fact.color ? (
        <span className={styles.swatch} style={{ backgroundColor: fact.color }} aria-hidden="true" />
      ) : null}
      {fact.flags ? (
        <span className={styles.chips}>
          {fact.flags.map((flag) => (
            <FieldButton key={flag.path} path={flag.path} className={styles.flag}>
              {flag.label}
            </FieldButton>
          ))}
        </span>
      ) : null}
      {fact.links ? (
        <LinkChips
          links={fact.links}
          isLabelled={fact.links.every((link) => link.label.toLowerCase().startsWith(label))}
        />
      ) : null}
      {fact.text}
    </>
  );
}

export function FactGrid({ facts }: { facts: OverviewFact[] }): ReactNode {
  return (
    <dl className={styles.facts}>
      {facts.map((fact, index) => (
        <div key={`${fact.path}:${fact.label}:${index}`} className={styles.fact}>
          <dt>
            {fact.flags ? (
              fact.label
            ) : (
              <FieldButton path={fact.path} className={styles.factLabel}>
                {fact.label}
              </FieldButton>
            )}
          </dt>
          <dd>
            <FactValue fact={fact} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The value in the JSON, with what it means behind it. */
function RawValue({ fact }: { fact: OverviewFact }): ReactNode {
  const { copy } = useOverviewActions();
  const { links } = fact;
  // One link with a name reads like an enum: the number first, then the meaning.
  const link = links?.length === 1 && !links[0]!.isUnnamed ? links[0] : undefined;
  if ((links && !link) || fact.flags || fact.color) return <FactValue fact={fact} />;
  const value = link ? String(link.hash) : (fact.raw ?? fact.text ?? '');
  const isPlain = fact.text === value || fact.text?.replace(/\D/g, '') === value;
  const meaning = link ? <LinkChip link={link} /> : isPlain ? undefined : fact.text;
  return (
    <>
      <button
        type="button"
        className={styles.copyValue}
        title={`Copy ${value}`}
        onClick={() => copy(value, `Copied ${value}`)}
      >
        {value}
      </button>
      {meaning ? <span className={styles.meaning}>{meaning}</span> : null}
    </>
  );
}

/** Fields under their own names, for readers who came for the data. */
export function RawFields({ facts, unlisted }: { facts: OverviewFact[]; unlisted: string[] }): ReactNode {
  return (
    <>
      <dl className={styles.rawFields}>
        {facts.map((fact, index) => (
          <div key={`${fact.path}:${index}`} className={styles.fact}>
            <dt>
              {fact.note ? (
                <FieldButton path={fact.path} note={{ title: fact.label, text: fact.note }}>
                  {fact.label}
                </FieldButton>
              ) : (
                <FieldButton path={fact.path} />
              )}
            </dt>
            <dd>
              <RawValue fact={fact} />
            </dd>
          </div>
        ))}
      </dl>
      {unlisted.length > 0 ? (
        <p className={styles.unlisted}>
          <span>Only in the JSON:</span>
          {unlisted.map((path) => (
            <FieldButton key={path} path={path} />
          ))}
        </p>
      ) : null}
      <p className={styles.quietNote}>Fields left out here are unset (empty, 0, -1, or false) or repeat another one.</p>
    </>
  );
}

/** Small pictures that fit next to the text without outgrowing it. */
const SIDE_THUMBS = 3;

/** Pictures that go beside the text, and those that need room of their own. */
export function splitMedia(
  media: OverviewMedia[],
  hasText: boolean,
): { side: OverviewMedia[]; gallery: OverviewMedia[] } {
  if (!hasText) return { side: [], gallery: media };
  const lead = media.find(({ isWide }) => isWide);
  const rest = media.filter((entry) => entry !== lead);
  if (rest.length <= SIDE_THUMBS) return { side: media, gallery: [] };
  return { side: lead ? [lead] : [], gallery: rest };
}

/** Artwork: one wide picture leads, everything else is a labelled thumbnail. */
export function MediaStrip({
  media,
  onOpen,
  isGallery,
}: {
  media: OverviewMedia[];
  onOpen: (image: string) => void;
  /** The strip has the whole width to itself, so every picture is a tile. */
  isGallery?: boolean;
}): ReactNode {
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const working = media.filter(({ image }) => !broken.has(image));
  const lead = isGallery ? undefined : working.find(({ isWide }) => isWide);
  const thumbs = working.filter((entry) => entry !== lead);
  const onError = (image: string) => (): void => setBroken((known) => new Set(known).add(image));
  if (working.length === 0) return null;
  return (
    <div className={isGallery ? styles.gallery : styles.media}>
      {lead ? (
        <button
          type="button"
          className={styles.leadImage}
          title={`Open ${lead.label.toLowerCase()} full size`}
          aria-label={`Open ${lead.label.toLowerCase()} full size`}
          onClick={() => onOpen(lead.image)}
        >
          <img
            src={bungieAssetUrl(lead.image)}
            alt=""
            loading="lazy"
            decoding="async"
            onError={onError(lead.image)}
          />
        </button>
      ) : null}
      {thumbs.length > 0 ? (
        <div className={styles.thumbs} style={{ '--thumbs': thumbs.length } as CSSProperties}>
          {thumbs.map((entry) => (
            <button
              key={entry.image}
              type="button"
              className={styles.thumb}
              title={`Open ${entry.label.toLowerCase()} full size`}
              aria-label={`Open ${entry.label.toLowerCase()} full size`}
              onClick={() => onOpen(entry.image)}
            >
              <img
                src={bungieAssetUrl(entry.image)}
                alt=""
                loading="lazy"
                decoding="async"
                onError={onError(entry.image)}
              />
              <span>{entry.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
