import { describe, expect, it } from 'vitest';
import type { ClarityDescriptionEntry } from '../../types/manifest';
import { parseClarityDatabase } from '../clarity';

function parseLines(en: unknown, extra: Record<string, unknown> = {}): ClarityDescriptionEntry | undefined {
  return parseClarityDatabase({ 42: { hash: 42, ...extra, descriptions: { en } } }).get(42);
}

const text = (value: string, ...classNames: string[]) => ({
  text: value,
  ...(classNames.length > 0 ? { classNames } : {}),
});
const icon = (name: string) => ({ classNames: [name] });
const line = (...linesContent: unknown[]) => ({ linesContent });
const spacer = { classNames: ['spacer'] };

describe('parseClarityDatabase', () => {
  it('keeps the entry details and reads bullets, tones and links', () => {
    const entry = parseLines(
      [
        line(text('Grants the following benefits:')),
        line(
          text('• '),
          text('20%', 'pve'),
          text(' '),
          text('[15%]', 'pvp'),
          text(' Increased Damage ('),
          { ...text('Empowering Buff', 'link'), link: 'https://url.d2clarity.com/DamageBuffs' },
          text(')'),
        ),
      ],
      {
        name: 'Empowering Rift',
        type: 'Subclass Class',
        lastUpload: 1767737163134,
        uploadedBy: 'Hawkmoona',
        itemHash: 7,
      },
    );
    expect(entry).toEqual({
      hash: 42,
      name: 'Empowering Rift',
      type: 'Subclass Class',
      lastUpload: 1767737163134,
      uploadedBy: 'Hawkmoona',
      itemHash: 7,
      lines: ['Grants the following benefits:', '20% [15%] Increased Damage (Empowering Buff)'],
      content: [
        { segments: [{ text: 'Grants the following benefits:' }] },
        {
          isBullet: true,
          segments: [
            { text: '20%', tones: ['pve'] },
            { text: ' ' },
            { text: '[15%]', tones: ['pvp'] },
            { text: ' Increased Damage (' },
            { text: 'Empowering Buff', link: 'https://url.d2clarity.com/DamageBuffs' },
            { text: ')' },
          ],
        },
      ],
    });
  });

  it('puts icons on the text that follows them', () => {
    const entry = parseLines([
      line(text('While '), icon('void'), text('Void Overshield or '), icon('arc'), text('40', 'pve'), text(' Jolt')),
      line(text('•'), icon('arc'), text(' Grants x1 Bolt Charge')),
      line(text('Applies'), icon('strand'), text(' Sever')),
      line(text('• Shotguns: 3|1'), icon('arc')),
    ]);
    expect(entry?.content).toEqual([
      {
        segments: [
          { text: 'While ' },
          { text: 'Void Overshield or ', icon: 'void' },
          { text: '40', icon: 'arc', tones: ['pve'] },
          { text: ' Jolt' },
        ],
      },
      { isBullet: true, segments: [{ text: 'Grants x1 Bolt Charge', icon: 'arc' }] },
      { segments: [{ text: 'Applies' }, { text: ' ' }, { text: 'Sever', icon: 'strand' }] },
      { isBullet: true, segments: [{ text: 'Shotguns: 3|1' }, { text: '', icon: 'arc' }] },
    ]);
    expect(entry?.lines).toEqual([
      'While Void Overshield or 40 Jolt',
      'Grants x1 Bolt Charge',
      'Applies Sever',
      'Shotguns: 3|1 Arc',
    ]);
  });

  it('spells out the enhanced marker in plain text', () => {
    const entry = parseLines([
      line(text('Lasts for '), text('🡅', 'enhancedArrow'), text('1.4 seconds')),
      line(text('🡅', 'enhancedArrow'), text(' Lasts longer. (8\u2060🠚\u20609%)')),
      line(text('Grants '), text('[🡅11%]', 'pvp')),
    ]);
    expect(entry?.lines).toEqual([
      'Lasts for enhanced 1.4 seconds',
      'Enhanced: Lasts longer. (8→9%)',
      'Grants [enhanced 11%]',
    ]);
    expect(entry?.content[2]?.segments).toEqual([
      { text: 'Grants ' },
      { text: '[', tones: ['pvp'] },
      { text: '🡅', tones: ['pvp', 'enhanced'] },
      { text: '11%]', tones: ['pvp'] },
    ]);
  });

  it('applies line colours to every segment without repeating them', () => {
    const entry = parseLines([
      { classNames: ['yellow', 'bold', 'bold'], ...line(text('A quote')) },
      { classNames: ['pvp'], ...line(text('PVP: '), text('all of it', 'bold', 'pvp')) },
    ]);
    expect(entry?.content.map(({ segments }) => segments)).toEqual([
      [{ text: 'A quote', tones: ['yellow', 'bold'] }],
      [
        { text: 'PVP: ', tones: ['pvp'] },
        { text: 'all of it', tones: ['pvp', 'bold'] },
      ],
    ]);
  });

  it('collapses blank lines and drops them at either end', () => {
    const entry = parseLines([spacer, line(text('A')), spacer, line(text(' ')), spacer, line(text('B')), spacer]);
    expect(entry?.content).toEqual([
      { segments: [{ text: 'A' }] },
      { segments: [] },
      { segments: [{ text: 'B' }] },
    ]);
    expect(entry?.lines).toEqual(['A', 'B']);
  });

  it('turns nested explanations into a plain-text hint', () => {
    const entry = parseLines([
      line(text('Consumes a stack to '), {
        ...text('refill', 'title'),
        title: [line(text('Loads bullets '), text('directly.', 'bold')), line(text('No reload needed.'))],
      }),
    ]);
    expect(entry?.content[0]?.segments[1]).toEqual({
      text: 'refill',
      hint: 'Loads bullets directly.\nNo reload needed.',
    });
  });

  it('only accepts web links and ignores classes it does not know', () => {
    const entry = parseLines([
      line(
        { ...text('script', 'link'), link: 'javascript:alert(1)' },
        { ...text(' broken', 'link'), link: 'not a url' },
        text(' plain', 'sparkly', 'toString'),
      ),
    ]);
    expect(entry?.content).toEqual([{ segments: [{ text: 'script broken plain' }] }]);
  });

  it('stores signed hashes as unsigned and falls back to the entry hash', () => {
    const descriptions = { en: [line(text('A'))] };
    const map = parseClarityDatabase({
      '-1': { itemHash: -2, descriptions },
      'not a hash': { hash: 9, descriptions },
      neither: { descriptions },
    });
    expect([...map.keys()]).toEqual([4294967295, 9]);
    expect(map.get(4294967295)?.itemHash).toBe(4294967294);
  });

  it('leaves out entries without usable content', () => {
    const map = parseClarityDatabase({
      1: { name: 'No descriptions' },
      2: { descriptions: { en: [] } },
      3: { descriptions: { en: [spacer, line(), line(text('  '))] } },
      4: { descriptions: { de: [line(text('Nur Deutsch'))] } },
    });
    expect(map.size).toBe(0);
  });

  it.each([
    undefined,
    null,
    'text',
    7,
    [],
    { 1: null },
    { 1: [] },
    { 1: { descriptions: null } },
    { 1: { descriptions: { en: 'text' } } },
    { 1: { descriptions: { en: [null, 3, 'text', [], { linesContent: 'x' }, { linesContent: [null, 1, {}] }] } } },
    { 1: { descriptions: { en: [{ classNames: 'bold', linesContent: [{ text: 5, classNames: [null], title: 3 }] }] } } },
  ])('returns an empty map for malformed input %#', (input) => {
    expect(parseClarityDatabase(input).size).toBe(0);
  });
});
