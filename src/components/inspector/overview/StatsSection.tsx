import type { ReactNode } from 'react';
import type { OverviewStat } from '../../../types/manifest';
import { FieldButton } from './FieldCard';
import { RefLink } from './links';
import styles from './Overview.module.scss';

const RECOIL_DIRECTION = 2_715_839_340;
/** Half the angle of the thinnest arc that is still easy to see. */
const MIN_SPREAD = 0.06;

/**
 * Where recoil pushes the sight. The nearer the stat is to 100, the more
 * vertical and narrow the kick; the side it leans to flips every ten points.
 */
function RecoilArc({ value }: { value: number }): ReactNode {
  const lean = Math.sin((value + 5) * (Math.PI / 10)) * (100 - value) * 0.8 * (Math.PI / 180);
  const spread = Math.max(MIN_SPREAD, (100 - value) * 0.5 * (Math.PI / 180));
  const point = (angle: number): string =>
    `${(1 + Math.sin(angle)).toFixed(3)} ${(1 - Math.cos(angle)).toFixed(3)}`;
  return (
    <svg className={styles.recoil} viewBox="0 0 2 1" aria-hidden="true">
      <path d="M0 1a1 1 0 0 1 2 0z" />
      <path d={`M1 1L${point(lean - spread)}A1 1 0 0 1 ${point(lean + spread)}z`} />
    </svg>
  );
}

function StatRow({ stat }: { stat: OverviewStat }): ReactNode {
  const { statHash, name, description, value, maximumValue, investment } = stat;
  const share = Math.max(0, Math.min(100, (value / maximumValue) * 100));
  return (
    <div className={styles.stat}>
      <RefLink
        target={{ table: 'DestinyStatDefinition', hash: statHash, label: name }}
        className={styles.statName}
        title={description || `Open ${name}`}
      >
        {name}
      </RefLink>
      <span className={styles.statValue}>{value.toLocaleString()}</span>
      <span className={styles.statRaw} title={investment === undefined ? undefined : `investmentStats: ${investment}`}>
        {investment === undefined || investment === value ? null : investment.toLocaleString()}
      </span>
      {stat.isBar ? (
        <span className={styles.statTrack} aria-hidden="true">
          <span style={{ width: `${share}%` }} />
        </span>
      ) : (
        <span>{statHash === RECOIL_DIRECTION ? <RecoilArc value={value} /> : null}</span>
      )}
    </div>
  );
}

/** Bars first, then the stats that the game writes as plain numbers. */
export function StatsSection({
  stats,
  statGroupHash,
}: {
  stats: readonly OverviewStat[];
  statGroupHash?: number | undefined;
}): ReactNode {
  const ordered = [...stats.filter(({ isBar }) => isBar), ...stats.filter(({ isBar }) => !isBar)];
  const isScaled = stats.some(({ value, investment }) => investment !== undefined && investment !== value);
  return (
    <>
      <div className={styles.stats}>
        {ordered.map((stat) => (
          <StatRow key={stat.statHash} stat={stat} />
        ))}
      </div>
      {isScaled ? (
        <p className={styles.quietNote}>
          Small numbers are the raw values in <FieldButton path="investmentStats" />.
          {statGroupHash ? (
            <>
              {' '}
              The{' '}
              <RefLink
                target={{ table: 'DestinyStatGroupDefinition', hash: statGroupHash }}
                className={styles.inlineLink}
              >
                stat group
              </RefLink>{' '}
              turns them into the ones that the game shows.
            </>
          ) : null}
        </p>
      ) : null}
    </>
  );
}
