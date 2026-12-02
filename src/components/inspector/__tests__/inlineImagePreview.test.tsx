/** @vitest-environment jsdom */

import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImageScalingMode } from '../../../types/manifest';
import { JsonTree } from '../JsonTree';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface MountedView {
  host: HTMLDivElement;
  root: Root;
}

const mounted: MountedView[] = [];

function mount(node: ReactNode): HTMLDivElement {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  act(() => root.render(node));
  return host;
}

function mountImage(path: string, imageScaling?: ImageScalingMode): HTMLDivElement {
  return mount(
    createElement(JsonTree, {
      data: { icon: path },
      resolvedRefs: {},
      onNavigateRef: vi.fn(),
      onCopy: vi.fn(),
      ...(imageScaling ? { imageScaling } : {}),
    }),
  );
}

function previewButton(host: HTMLElement): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('button[aria-label^="Open image"]');
  if (!button) throw new Error('Inline image preview button was not rendered');
  return button;
}

function loadImage(host: HTMLElement, width: number, height: number): HTMLImageElement {
  const img = previewButton(host).querySelector('img');
  if (!img) throw new Error('Inline image preview <img> was not rendered');
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height });
  act(() => {
    img.dispatchEvent(new Event('load'));
  });
  return img;
}

afterEach(() => {
  act(() => {
    for (const view of mounted.splice(0)) view.root.unmount();
  });
  document.body.replaceChildren();
});

describe('Inline image preview aspect ratios', () => {
  it('never forces a 525x150 secondary icon into a 525x525 square', () => {
    const host = mountImage(
      '/common/destiny2_content/icons/869352949f672ac993671a3ad97477ca.jpg',
    );
    expect(previewButton(host).dataset.previewSize).toBe('icon');

    const img = loadImage(host, 525, 150);

    expect(previewButton(host).dataset.previewSize).toBe('wide');
    expect(img.style.width).toBe('');
    expect(img.style.height).toBe('');
    expect(host.textContent).toContain('525 × 150');
  });

  it('uses natural aspect-ratio sizing for a 474x96 emblem banner', () => {
    const host = mountImage('/common/destiny2_content/icons/emblem-banner.jpg');
    const img = loadImage(host, 474, 96);

    expect(previewButton(host).dataset.previewSize).toBe('wide');
    expect(img.style.width).toBe('');
    expect(img.style.height).toBe('');
  });

  it('keeps integer scaling at exact natural pixels for small non-square icons', () => {
    const host = mountImage('/common/destiny2_content/icons/96x48.png', 'integer');
    const img = loadImage(host, 96, 48);

    expect(previewButton(host).dataset.previewSize).toBe('icon');
    expect(img.style.imageRendering).toBe('pixelated');
    expect(img.style.width).toBe('96px');
    expect(img.style.height).toBe('48px');
  });

  it('keeps square 96x96 icons at 96x96 in integer scaling', () => {
    const host = mountImage('/common/destiny2_content/icons/96x96.png', 'integer');
    const img = loadImage(host, 96, 96);

    expect(img.style.width).toBe('96px');
    expect(img.style.height).toBe('96px');
  });

  it('does not inline a fixed size for wide assets in integer scaling', () => {
    const host = mountImage(
      '/common/destiny2_content/screenshots/1920x1080.jpg',
      'integer',
    );
    const img = loadImage(host, 1920, 1080);

    expect(previewButton(host).dataset.previewSize).toBe('wide');
    expect(img.style.imageRendering).toBe('pixelated');
    expect(img.style.width).toBe('');
    expect(img.style.height).toBe('');
  });

  it('keeps a 525x150 secondary icon wide in integer scaling without a square height', () => {
    const host = mountImage(
      '/common/destiny2_content/icons/869352949f672ac993671a3ad97477ca.jpg',
      'integer',
    );
    const img = loadImage(host, 525, 150);

    expect(previewButton(host).dataset.previewSize).toBe('wide');
    expect(img.style.imageRendering).toBe('pixelated');
    expect(img.style.width).toBe('');
    expect(img.style.height).not.toBe('525px');
    expect(img.style.height).toBe('');
  });

  it('uses the compact icon frame for small non-square icons in smooth scaling', () => {
    const host = mountImage('/common/destiny2_content/icons/96x48.png', 'smooth');
    const img = loadImage(host, 96, 48);

    expect(previewButton(host).dataset.previewSize).toBe('icon');
    expect(img.style.width).toBe('');
    expect(img.style.height).toBe('');
  });

  it('loads /img/ paths like pgcrImage without crossOrigin so Bungie CORS restrictions do not hide them', () => {
    const host = mountImage('/img/destiny_content/pgcr/mission_aground.jpg');
    const img = previewButton(host).querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('crossorigin')).toBeNull();
    expect(previewButton(host).dataset.previewSize).toBe('wide');

    loadImage(host, 1920, 1080);
    expect(host.textContent).toContain('1920 × 1080');
  });

  it('retries without crossOrigin if a /common/ asset fails CORS before hiding the preview', () => {
    const host = mountImage('/common/destiny2_content/icons/cors-restricted.png');
    const img = previewButton(host).querySelector('img');
    expect(img?.getAttribute('crossorigin')).toBe('anonymous');

    act(() => {
      img?.dispatchEvent(new Event('error'));
    });

    const retriedImg = previewButton(host).querySelector('img');
    expect(retriedImg).not.toBeNull();
    expect(retriedImg?.getAttribute('crossorigin')).toBeNull();

    act(() => {
      retriedImg?.dispatchEvent(new Event('error'));
    });
    expect(host.querySelector('button[aria-label^="Open image"]')).toBeNull();
  });
});
