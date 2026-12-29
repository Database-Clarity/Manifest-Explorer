/** @vitest-environment jsdom */

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OverviewActionsProvider } from '../links';
import { StepTrack } from '../StepTrack';

function goalsOf(...goals: string[]): string[] {
  const steps = goals.map((goal, index) => ({
    path: `intervalInfo.intervalObjectives[${index}]`,
    goal,
    link: { table: 'DestinyObjectiveDefinition', hash: index + 1, label: 'Objective' },
    rewards: [],
  }));
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(
    <OverviewActionsProvider value={{ navigate: vi.fn(), copy: vi.fn(), hrefOf: ({ table, hash }) => `#/i/${table}:${hash}` }}>
      <StepTrack steps={steps} />
    </OverviewActionsProvider>,
  );
  return [...host.querySelectorAll('li')].map((step) => step.textContent ?? '');
}

describe('StepTrack', () => {
  it('shows only the goals while they differ', () => {
    expect(goalsOf('25', '50', '100')).toEqual(['25', '50', '100']);
  });

  it('numbers steps that share a goal', () => {
    expect(goalsOf('2', '2')).toEqual(['Step 1: 2', 'Step 2: 2']);
  });
});
