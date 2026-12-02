/** @vitest-environment jsdom */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ImageLightbox,
  clampPanOffset,
  computeUpscaleTarget,
  isReadyResult,
  type ImageLightboxProps,
} from '../ImageLightbox';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const STAGE_PADDING = 32;

interface MountedView {
  host: HTMLDivElement;
  root: Root;
}

const mounted: MountedView[] = [];

let nextImageSize = { width: 96, height: 96 };

class MockImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  crossOrigin: string | null = null;
  decoding = 'async';
  naturalWidth = 0;
  naturalHeight = 0;
  #src = '';

  get src(): string {
    return this.#src;
  }

  set src(value: string) {
    this.#src = value;
    this.naturalWidth = nextImageSize.width;
    this.naturalHeight = nextImageSize.height;
    this.onload?.();
  }
}

const originalGetContext = HTMLCanvasElement.prototype.getContext;
const originalToBlob = HTMLCanvasElement.prototype.toBlob;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

let objectUrlCounter = 0;
const createObjectUrlMock = vi.fn(
  (_blob: Blob) => `blob:lightbox-${++objectUrlCounter}`,
);
const revokeObjectUrlMock = vi.fn();

beforeEach(() => {
  objectUrlCounter = 0;
  nextImageSize = { width: 96, height: 96 };
  createObjectUrlMock.mockClear();
  revokeObjectUrlMock.mockClear();

  vi.stubGlobal('Image', MockImage);

  Object.assign(URL, {
    createObjectURL: createObjectUrlMock,
    revokeObjectURL: revokeObjectUrlMock,
  });

  HTMLCanvasElement.prototype.getContext = vi.fn(function () {
    return {
      imageSmoothingEnabled: true,
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      putImageData: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(0) })),
    };
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.toBlob = vi.fn(function (
    callback: BlobCallback,
  ) {
    callback(new Blob(['png'], { type: 'image/png' }));
  }) as unknown as typeof HTMLCanvasElement.prototype.toBlob;
});

afterEach(() => {
  act(() => {
    for (const view of mounted.splice(0)) view.root.unmount();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  HTMLCanvasElement.prototype.getContext = originalGetContext;
  if (originalToBlob) HTMLCanvasElement.prototype.toBlob = originalToBlob;
  else Reflect.deleteProperty(HTMLCanvasElement.prototype, 'toBlob');
  if (originalCreateObjectURL) URL.createObjectURL = originalCreateObjectURL;
  else Reflect.deleteProperty(URL, 'createObjectURL');
  if (originalRevokeObjectURL) URL.revokeObjectURL = originalRevokeObjectURL;
  else Reflect.deleteProperty(URL, 'revokeObjectURL');
});

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function renderLightbox(
  overrides: Partial<ImageLightboxProps> = {},
): Promise<HTMLDivElement> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  act(() => {
    root.render(
      createElement(ImageLightbox, {
        url: '/common/destiny2_content/icons/test.png',
        path: '/common/destiny2_content/icons/test.png',
        defaultScaling: 'integer',
        onClose: vi.fn(),
        onCopy: vi.fn(),
        ...overrides,
      }),
    );
  });
  await flush();
  return host;
}

function displayedImage(): HTMLImageElement {
  const image = document.querySelector<HTMLImageElement>('img[data-upscale-result]');
  if (!image) throw new Error('Lightbox image was not rendered');
  return image;
}

function stageElement(): HTMLElement {
  const stage = displayedImage().parentElement;
  if (!stage) throw new Error('Lightbox stage was not rendered');
  return stage;
}

function setStageSize(width: number, height: number): void {
  const stage = stageElement();
  Object.defineProperty(stage, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(stage, 'clientHeight', { configurable: true, value: height });
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!button) throw new Error(`Could not find button ${text}`);
  return button;
}

function click(button: HTMLButtonElement): void {
  act(() => button.click());
}

interface PointerInit {
  clientX?: number;
  clientY?: number;
  button?: number;
  pointerId?: number;
  pointerType?: string;
  isPrimary?: boolean;
}

function dispatchPointer(
  target: Element,
  type: string,
  init: PointerInit = {},
): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  });
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId ?? 1 },
    pointerType: { value: init.pointerType ?? 'mouse' },
    isPrimary: { value: init.isPrimary ?? true },
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe('clampPanOffset', () => {
  // 525 × 150 at 6× — the exact oversized case from the bug report.
  const display = { width: 3150, height: 900 };
  const view = { width: 800, height: 600 };

  it('reaches all four edges with the 16px stage padding intact', () => {
    const maxX = (display.width - view.width) / 2;
    const maxY = (display.height - view.height) / 2;

    expect(clampPanOffset({ x: maxX, y: maxY }, display, view)).toEqual({
      x: maxX,
      y: maxY,
    });
    expect(clampPanOffset({ x: -maxX, y: -maxY }, display, view)).toEqual({
      x: -maxX,
      y: -maxY,
    });

    const stageWidth = view.width + STAGE_PADDING;
    const stageHeight = view.height + STAGE_PADDING;

    // +maxX shows the left edge; -maxX shows the right edge. Same vertically.
    const imageLeftAtRightPan = stageWidth / 2 + maxX - display.width / 2;
    const imageRightAtLeftPan = stageWidth / 2 - maxX + display.width / 2;
    const imageTopAtBottomPan = stageHeight / 2 + maxY - display.height / 2;
    const imageBottomAtTopPan = stageHeight / 2 - maxY + display.height / 2;

    expect(imageLeftAtRightPan).toBe(STAGE_PADDING / 2);
    expect(imageRightAtLeftPan).toBe(stageWidth - STAGE_PADDING / 2);
    expect(imageTopAtBottomPan).toBe(STAGE_PADDING / 2);
    expect(imageBottomAtTopPan).toBe(stageHeight - STAGE_PADDING / 2);
  });

  it('clamps overshoot and never returns negative zero', () => {
    const clamped = clampPanOffset({ x: 999_999, y: -999_999 }, display, view);

    expect(clamped).toEqual({ x: 1175, y: -150 });
    expect(Object.is(clamped.x, -0)).toBe(false);
    expect(Object.is(clamped.y, -0)).toBe(false);
  });

  it('locks pan to zero when the image fits inside the view', () => {
    const clamped = clampPanOffset(
      { x: 120, y: -90 },
      { width: 400, height: 300 },
      view,
    );

    expect(clamped).toEqual({ x: 0, y: 0 });
    expect(Object.is(clamped.x, -0)).toBe(false);
    expect(Object.is(clamped.y, -0)).toBe(false);
  });
});

describe('ImageLightbox output sizing', () => {
  it('resolves a small icon to mobile DPR 3 pixels without the old 4× clamp', () => {
    const target = computeUpscaleTarget(96, 96, 342, 342, 3, true);

    expect(target).toEqual({ width: 1026, height: 1026 });
    expect(target.width).toBeGreaterThan(96 * 4);
  });

  it('keeps mobile output inside its dimension and pixel budgets', () => {
    const target = computeUpscaleTarget(96, 64, 1400, 900, 3, true);

    expect(Math.max(target.width, target.height)).toBeLessThanOrEqual(2048);
    expect(target.width * target.height).toBeLessThanOrEqual(4_194_304);
    expect(target.width / 96).toBeLessThanOrEqual(12);
  });

  it('uses the larger desktop budget without exceeding its safe bounds', () => {
    const target = computeUpscaleTarget(128, 96, 2800, 1800, 2, false);

    expect(Math.max(target.width, target.height)).toBeLessThanOrEqual(3072);
    expect(target.width * target.height).toBeLessThanOrEqual(6_291_456);
    expect(target.width / 128).toBeLessThanOrEqual(12);
  });

  it('keeps CPU EASU and Smooth Perk Vector fallbacks ready for display and export', () => {
    expect(isReadyResult('ready-anime4k')).toBe(true);
    expect(isReadyResult('anime4k-cpu')).toBe(true);
    expect(isReadyResult('ready-perk-vector')).toBe(true);
    expect(isReadyResult('perk-fallback')).toBe(true);
    expect(isReadyResult('ready-smooth')).toBe(true);
    expect(isReadyResult('native')).toBe(false);
    expect(isReadyResult('cors')).toBe(false);
    expect(isReadyResult('engine-load')).toBe(false);
    expect(isReadyResult('loading')).toBe(false);
  });
});

describe('ImageLightbox upscaled image output', () => {
  it('disables PNG exports for non-CORS images while keeping the original and URL actions', async () => {
    const onCopy = vi.fn();
    await renderLightbox({ url: 'https://www.bungie.net/img/test.jpg', onCopy });
    expect(buttonByText('Copy image').disabled).toBe(true);
    expect(buttonByText('Download PNG').disabled).toBe(true);
    expect(buttonByText('Open upscaled').disabled).toBe(true);
    expect(buttonByText('Download PNG').title).toContain('CORS');
    expect(document.querySelector('a[href="https://www.bungie.net/img/test.jpg"]')).not.toBeNull();
    click(buttonByText('Copy URL'));
    expect(onCopy).toHaveBeenCalledWith('https://www.bungie.net/img/test.jpg', 'Copied image URL');
    expect(displayedImage().crossOrigin).toBeNull();
  });

  it('only enables PNG actions for the latest size when renders finish out of order', async () => {
    await renderLightbox();
    const callbacks: BlobCallback[] = [];
    HTMLCanvasElement.prototype.toBlob = (callback) => { callbacks.push(callback); };
    click(buttonByText('2×'));
    click(buttonByText('3×'));
    expect(buttonByText('Download PNG').disabled).toBe(true);
    expect(buttonByText('Open upscaled').disabled).toBe(true);
    act(() => callbacks[0]!(new Blob(['older'], { type: 'image/png' })));
    await flush();
    expect(buttonByText('Download PNG').disabled).toBe(true);
    expect(createObjectUrlMock).not.toHaveBeenCalled();
    act(() => callbacks[1]!(new Blob(['latest'], { type: 'image/png' })));
    await flush();
    expect(buttonByText('Download PNG').disabled).toBe(false);
    expect(buttonByText('Open upscaled').disabled).toBe(false);
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    expect(displayedImage().dataset.upscaledImage).toBe('true');
  });

  it('renders a real blob-backed <img> and never a visible <canvas>', async () => {
    nextImageSize = { width: 96, height: 96 };
    await renderLightbox();

    expect(displayedImage().dataset.upscaledImage).toBeUndefined();

    click(buttonByText('2×'));
    await flush();

    const image = displayedImage();
    expect(document.querySelector('canvas')).toBeNull();
    expect(image.dataset.upscaledImage).toBe('true');
    expect(image.dataset.upscaleResult).toBe('ready-nearest');
    expect(image.getAttribute('src')).toMatch(/^blob:/);
    expect(image.style.imageRendering).toBe('pixelated');
    expect(image.getAttribute('alt')).toBe('test');
    expect(image.draggable).toBe(false);
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
  });
});

describe('ImageLightbox pan controls', () => {
  it('zooms beyond the presets when a small icon already fits above 6×', async () => {
    await renderLightbox();
    setStageSize(832, 684);
    click(buttonByText('Original'));
    const press = (key: string) => act(() => document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    ));

    expect(displayedImage().style.width).toBe('652px');
    press('+');
    expect(displayedImage().style.width).toBe('815px');
    press('-');
    expect(displayedImage().style.width).toBe('652px');
    expect(buttonByText('Fit').getAttribute('aria-pressed')).toBe('true');
    press('-');
    expect(displayedImage().style.width).toBe('576px');
    await flush();
  });

  it('pinches from fit around the touch midpoint and continues panning with one finger', async () => {
    nextImageSize = { width: 525, height: 150 };
    await renderLightbox();
    setStageSize(832, 400);
    const stage = stageElement();
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 832, 400));
    const finger = (type: string, pointerId: number, clientX: number) =>
      dispatchPointer(stage, type, { pointerType: 'touch', pointerId, clientX, clientY: 200 });

    expect(displayedImage().style.width).toBe('525px');
    finger('pointerdown', 1, 366);
    finger('pointerdown', 2, 466);
    finger('pointermove', 2, 566);
    expect(displayedImage().style.width).toBe('1050px');
    expect(displayedImage().style.transform).toBe('translate3d(50px, 0px, 0)');
    finger('pointerup', 2, 566);
    finger('pointermove', 1, 386);
    expect(displayedImage().style.transform).toBe('translate3d(70px, 0px, 0)');
    finger('pointercancel', 1, 386);
    finger('pointermove', 1, 456);
    expect(displayedImage().style.transform).toBe('translate3d(70px, 0px, 0)');
    click(document.querySelector<HTMLButtonElement>('[aria-label="Reset view to fit"]')!);
    expect(displayedImage().style.width).toBe('525px');
    expect(displayedImage().style.transform).toBe('translate3d(0px, 0px, 0)');
    await flush();
  });

  async function renderPannableImage(): Promise<void> {
    nextImageSize = { width: 525, height: 150 };
    await renderLightbox();
    setStageSize(832, 400);
    click(buttonByText('6×'));
    await flush();
  }

  it('pans on primary-pointer drag, centers without changing zoom, and resets via Fit', async () => {
    await renderPannableImage();

    const stage = stageElement();
    const capture = vi.fn();
    Object.defineProperty(stage, 'setPointerCapture', {
      configurable: true,
      value: capture,
    });

    dispatchPointer(stage, 'pointerdown', { clientX: 400, clientY: 200 });
    dispatchPointer(stage, 'pointermove', { clientX: 480, clientY: 260 });
    dispatchPointer(stage, 'pointerup', { clientX: 480, clientY: 260 });

    expect(capture).toHaveBeenCalledWith(1);
    expect(displayedImage().style.transform).toBe('translate3d(80px, 60px, 0)');

    const center = document.querySelector<HTMLButtonElement>('[aria-label="Center image"]');
    if (!center) throw new Error('Center overlay button was not rendered');
    click(center);
    await flush();

    expect(displayedImage().style.transform).toBe('translate3d(0px, 0px, 0)');
    expect(buttonByText('6×').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[aria-label="Center image"]')).toBeNull();

    // The floating overlay Fit button resets both zoom and pan.
    dispatchPointer(stage, 'pointerdown', { clientX: 400, clientY: 200 });
    dispatchPointer(stage, 'pointermove', { clientX: 460, clientY: 240 });
    dispatchPointer(stage, 'pointerup', { clientX: 460, clientY: 240 });
    expect(displayedImage().style.transform).toBe('translate3d(60px, 40px, 0)');

    const resetView = document.querySelector<HTMLButtonElement>(
      '[aria-label="Reset view to fit"]',
    );
    if (!resetView) throw new Error('Reset view overlay button was not rendered');
    click(resetView);
    await flush();

    expect(displayedImage().style.transform).toBe('translate3d(0px, 0px, 0)');
    expect(buttonByText('6×').getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('[aria-label="Reset view to fit"]')).toBeNull();

    // The toolbar Fit button behaves identically.
    click(buttonByText('6×'));
    await flush();
    dispatchPointer(stage, 'pointerdown', { clientX: 400, clientY: 200 });
    dispatchPointer(stage, 'pointermove', { clientX: 450, clientY: 230 });
    dispatchPointer(stage, 'pointerup', { clientX: 450, clientY: 230 });
    expect(displayedImage().style.transform).toBe('translate3d(50px, 30px, 0)');

    const toolbarFit = document.querySelector<HTMLButtonElement>(
      'button[title="Fit image to the viewer"]',
    );
    if (!toolbarFit) throw new Error('Toolbar Fit button was not rendered');
    click(toolbarFit);
    await flush();

    expect(displayedImage().style.transform).toBe('translate3d(0px, 0px, 0)');
    expect(
      document.querySelector('button[aria-pressed="true"][title="Fit image to the viewer"]'),
    ).not.toBeNull();
  });

  it('accepts a touch tap without a synthesized click and keeps keyboard focus after floating actions', async () => {
    await renderPannableImage();
    const stage = stageElement();
    dispatchPointer(stage, 'pointerdown', { clientX: 400, clientY: 200 });
    dispatchPointer(stage, 'pointermove', { clientX: 445, clientY: 225 });
    dispatchPointer(stage, 'pointerup', { clientX: 445, clientY: 225 });
    expect(displayedImage().style.transform).toBe('translate3d(45px, 25px, 0)');

    const center = document.querySelector<HTMLButtonElement>('[aria-label="Center image"]')!;
    vi.spyOn(center, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 60, 44));
    const touch = (type: string, clientX = 120) =>
      dispatchPointer(center, type, { clientX, clientY: 120, pointerType: 'touch', pointerId: 2 });
    touch('pointerdown');
    touch('pointermove', 155);
    touch('pointerup');
    expect(displayedImage().style.transform).toBe('translate3d(45px, 25px, 0)');
    touch('pointerdown');
    touch('pointercancel');
    touch('pointerup');
    expect(displayedImage().style.transform).toBe('translate3d(45px, 25px, 0)');
    touch('pointerdown');
    touch('pointerup');
    expect(displayedImage().style.transform).toBe('translate3d(0px, 0px, 0)');
    expect(center.isConnected).toBe(false);
    expect(document.activeElement).toBe(stage);

    const fit = document.querySelector<HTMLButtonElement>('[aria-label="Reset view to fit"]')!;
    act(() => fit.focus());
    click(fit);
    expect(fit.isConnected).toBe(false);
    expect(document.activeElement).toBe(stage);
    const fitWidth = parseFloat(displayedImage().style.width);
    act(() => stage.dispatchEvent(
      new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }),
    ));
    expect(parseFloat(displayedImage().style.width)).toBeGreaterThan(fitWidth);
    await flush();
  });

  it('ignores right-click for dragging and leaves the native context menu alone', async () => {
    await renderPannableImage();

    const stage = stageElement();
    const image = displayedImage();
    const capture = vi.fn();
    Object.defineProperty(stage, 'setPointerCapture', {
      configurable: true,
      value: capture,
    });

    const rightDown = dispatchPointer(stage, 'pointerdown', {
      button: 2,
      clientX: 400,
      clientY: 200,
    });
    dispatchPointer(stage, 'pointermove', { clientX: 520, clientY: 320 });
    dispatchPointer(stage, 'pointerup', { clientX: 520, clientY: 320 });

    expect(rightDown.defaultPrevented).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(displayedImage().style.transform).toBe('translate3d(0px, 0px, 0)');

    const contextMenu = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    act(() => {
      image.dispatchEvent(contextMenu);
    });
    expect(contextMenu.defaultPrevented).toBe(false);
  });
});
