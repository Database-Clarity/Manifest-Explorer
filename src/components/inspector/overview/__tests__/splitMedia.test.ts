import { describe, expect, it } from 'vitest';
import type { OverviewMedia } from '../../../../manifest/overviewModel';
import { splitMedia } from '../Summary';

const picture = (path: string, isWide = false): OverviewMedia => ({
  path,
  label: path,
  image: `/img/${path}.png`,
  isWide,
});

describe('splitMedia', () => {
  const wide = picture('screenshot', true);
  const icons = ['a', 'b', 'c', 'd'].map((path) => picture(path));

  it('keeps a few pictures beside the text', () => {
    const media = [wide, ...icons.slice(0, 3)];
    expect(splitMedia(media, true)).toEqual({ side: media, gallery: [] });
  });

  it('leaves only the wide picture beside the text when there are many', () => {
    expect(splitMedia([wide, ...icons], true)).toEqual({ side: [wide], gallery: icons });
    expect(splitMedia(icons, true)).toEqual({ side: [], gallery: icons });
  });

  it('moves every picture to the gallery without any text', () => {
    expect(splitMedia([wide], false)).toEqual({ side: [], gallery: [wide] });
  });
});
