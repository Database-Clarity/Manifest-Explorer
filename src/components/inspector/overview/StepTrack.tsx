import type { ReactNode } from 'react';
import type { OverviewTrackStep } from '../../../manifest/overviewModel';
import { LinkChips, RefLink, toRef } from './links';
import styles from './Overview.module.scss';

/** The most steps whose rewards still fit next to each other in a wide pane. */
const MAX_COLUMNS = 5;

/** One goal with several milestones, such as a triumph that counts to 25, 50, and 100. */
export function StepTrack({ steps }: { steps: OverviewTrackStep[] }): ReactNode {
  // Steps with the same goal need their number to tell them apart.
  const isNumbered = new Set(steps.map(({ goal }) => goal)).size < steps.length;
  const hasRewards = steps.some(({ rewards }) => rewards.length > 0);
  const layout = steps.length > MAX_COLUMNS ? styles.trackRewardsLong : styles.trackRewards;
  return (
    <ol className={hasRewards ? `${styles.track} ${layout}` : styles.track}>
      {steps.map((step, index) => (
        <li key={step.path} className={styles.trackStep}>
          <RefLink
            target={toRef(step.link)}
            className={styles.trackGoal}
            title={`Open the objective of step ${index + 1}`}
          >
            {isNumbered ? `Step ${index + 1}: ${step.goal}` : step.goal}
          </RefLink>
          {step.gain ? <span className={styles.trackGain}>{step.gain}</span> : null}
          {step.rewards.length > 0 ? <LinkChips links={step.rewards} limit={3} /> : null}
        </li>
      ))}
    </ol>
  );
}
