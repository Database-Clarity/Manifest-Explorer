/** @vitest-environment jsdom */

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { ClarityDescriptionEntry, ClarityLine } from '../../../../types/manifest';
import { ClarityNotes } from '../ClarityNotes';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mounted: { host: HTMLDivElement; root: Root }[] = [];

function mount(node: ReactNode): { host: HTMLDivElement; root: Root } {
  const host = document.createElement('div');
  document.body.append(host);
  const view = { host, root: createRoot(host) };
  mounted.push(view);
  act(() => view.root.render(node));
  return view;
}

function entryOf(content: ClarityLine[], extra: Partial<ClarityDescriptionEntry> = {}): ClarityDescriptionEntry {
  return { hash: 1, lines: [], content, ...extra };
}

function mountLine(...segments: ClarityLine['segments']): HTMLDivElement {
  return mount(<ClarityNotes entry={entryOf([{ segments }])} isCompact />).host;
}

afterEach(() => {
  act(() => {
    for (const view of mounted.splice(0)) view.root.unmount();
  });
  document.body.replaceChildren();
});

describe('ClarityNotes', () => {
  it('renders paragraphs and real lists in reading order', () => {
    const { host } = mount(
      <ClarityNotes
        entry={entryOf([
          { segments: [{ text: 'Grants the following:' }] },
          { isBullet: true, segments: [{ text: 'First' }] },
          { isBullet: true, segments: [{ text: 'Second' }] },
          { segments: [] },
          { segments: [{ text: 'Removed on stow.' }] },
        ])}
        isCompact
      />,
    );
    expect([...host.querySelectorAll('p, ul')].map((element) => element.tagName)).toEqual(['P', 'UL', 'P']);
    expect([...host.querySelectorAll('ul > li')].map((item) => item.textContent)).toEqual(['First', 'Second']);
  });

  it('tells PvE and PvP values apart without colour', () => {
    const host = mountLine(
      { text: '20%', tones: ['pve'] },
      { text: ' ' },
      { text: '[15%]', tones: ['pvp'] },
      { text: ' damage' },
    );
    expect(host.querySelector('[title="PvE value"]')?.textContent).toBe('20% in PvE');
    expect(host.querySelector('[title="PvP value"]')?.textContent).toBe('[15%] in PvP');
    expect(host.querySelector('small')).toBeNull();
  });

  it('labels a value that has no bracketed counterpart', () => {
    const host = mountLine({ text: 'An additional ' }, { text: '10%', tones: ['pve'] }, { text: ' resistance' });
    expect(host.querySelector('small')?.textContent?.trim()).toBe('PvE');
    // Text that already names its mode needs no label.
    expect(mountLine({ text: 'PVP: 3%|4.5%', tones: ['pvp'] }).textContent).toBe(
      'Clarity notes: PVP: 3%|4.5%',
    );
  });

  it('keeps symbols together with their word and bracket', () => {
    const host = mountLine(
      { text: 'Grants a buff (' },
      { text: 'Void Overshield) and ', icon: 'void' },
      { text: 'Sever for ', icon: 'strand' },
      { text: '🡅', tones: ['enhanced'] },
      { text: '15 seconds' },
    );
    const groups = [...host.querySelectorAll('[class*="together"]')].map((group) => group.textContent);
    // An icon that its word does not name is read aloud.
    expect(groups).toEqual(['(Void', 'Strand Sever', 'enhanced 15']);
    expect(host.querySelectorAll('[class*="icon"][aria-hidden="true"]')).toHaveLength(2);
    expect(host.textContent).toBe(
      'Clarity notes: Grants a buff (Void Overshield) and Strand Sever for enhanced 15 seconds',
    );
  });

  it('reads the marker as a label at the start of a line and as part of the value it introduces', () => {
    expect(mountLine({ text: '🡅', tones: ['enhanced'] }, { text: ' Lasts longer.' }).textContent).toBe(
      'Clarity notes: Enhanced: Lasts longer.',
    );
    const host = mountLine({ text: 'Deals ' }, { text: '🡅', tones: ['enhanced'] }, { text: '[12.1]', tones: ['pvp'] });
    expect(host.querySelector('[title="PvP value"]')?.textContent).toBe('enhanced [12.1] in PvP');
  });

  it('opens links in a new tab without passing on the opener', () => {
    const link = mountLine({ text: 'Empowering Buff', link: 'https://url.d2clarity.com/DamageBuffs' }).querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://url.d2clarity.com/DamageBuffs');
    expect(link?.target).toBe('_blank');
    expect(link?.rel).toBe('noopener noreferrer');
  });

  it('shows an explanation on hover, click and keyboard', () => {
    const { host, root } = mount(
      <ClarityNotes entry={entryOf([{ segments: [{ text: 'refill', hint: 'No reload needed.' }] }])} isCompact />,
    );
    const term = host.querySelector<HTMLElement>('[role="button"]');
    if (!term) throw new Error('The term was not rendered');
    expect(term.title).toBe('No reload needed.');
    expect(term.tabIndex).toBe(0);
    expect(term.getAttribute('aria-expanded')).toBe('false');

    act(() => term.click());
    const note = host.querySelector('[role="note"]');
    expect(note?.textContent).toBe('No reload needed.');
    expect(term.getAttribute('aria-controls')).toBe(note?.id);

    const press = (key: string) =>
      act(() => {
        term.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
    press('Enter');
    expect(host.querySelector('[role="note"]')).toBeNull();
    press(' ');
    expect(host.querySelector('[role="note"]')).not.toBeNull();

    // An open explanation does not carry over to the next perk.
    act(() => root.render(<ClarityNotes entry={entryOf([{ segments: [{ text: 'Other perk' }] }])} isCompact />));
    expect(host.textContent).toBe('Clarity notes: Other perk');
  });

  it('marks compact notes as clarity notes for screen readers', () => {
    const entry = entryOf([{ segments: [{ text: 'Body' }] }]);
    const compact = mount(<ClarityNotes entry={entry} isCompact />).host;
    const mark = compact.querySelector('[title="Clarity notes, not part of the manifest"]');
    expect(mark?.textContent).toBe('Clarity notes: ');
    expect(compact.textContent).toBe('Clarity notes: Body');
    const full = mount(<ClarityNotes entry={entry} />).host;
    expect(full.querySelector('[title="Clarity notes, not part of the manifest"]')).toBeNull();
  });

  it('credits the author outside compact mode only', () => {
    const entry = entryOf([{ segments: [{ text: '[5%]', tones: ['pvp'] }] }], {
      uploadedBy: 'Hawkmoona',
      lastUpload: Date.UTC(2026, 0, 6, 12),
    });
    const footer = mount(<ClarityNotes entry={entry} />).host.querySelector('footer');
    expect(footer?.textContent).toContain('Updated by Hawkmoona, ');
    expect(footer?.textContent).toContain('2026');
    expect(footer?.textContent).toContain('PvE [PvP]');
    expect(footer?.querySelector('a')?.textContent).toContain('Clarity database');
    expect(mount(<ClarityNotes entry={entry} isCompact />).host.querySelector('footer')).toBeNull();
  });
});
