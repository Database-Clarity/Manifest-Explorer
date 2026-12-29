import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { ImageScalingMode } from '../../types/manifest';
import { supportsBungieAssetCors } from '../../manifest/hash';
import type { CpuUpscaleMode, RgbaImage } from '../../utils/upscale';
import type { UpscaleWorkerRequest, UpscaleWorkerResponse } from '../../utils/upscaleWorker';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  ImageIcon,
} from '../../ui/Icons';
import { useBackDismiss } from '../../utils/browserSteps';
import styles from './ImageLightbox.module.scss';

export interface ImageLightboxProps {
  url: string;
  path: string;
  defaultScaling: ImageScalingMode;
  onClose: () => void;
  onCopy: (text: string, label: string) => void;
}

type BackdropMode = 'dark' | 'checker' | 'light';
type ZoomSelection = 'fit' | number;
/** Lightbox-specific scaling modes. `original` is the browser's own rendering. */
type ScalingMode = 'anime4k' | 'perk-sdf' | 'mitchell' | 'nearest' | 'original';

interface LoadedAsset {
  url: string;
  image: HTMLImageElement;
  width: number;
  height: number;
  /** False when the CORS-enabled request failed and a plain image was used. */
  corsSafe: boolean;
}

interface DisplaySize {
  width: number;
  height: number;
  scale: number;
}

interface UpscaledAsset {
  /** Session-scoped `blob:` URL kept alive by the FIFO ring buffer. */
  url: string;
  blob: Blob;
  width: number;
  height: number;
}

interface UpscaleJob {
  asset: LoadedAsset;
  width: number;
  height: number;
  mode: Exclude<ScalingMode, 'original'>;
}

interface PanOffset {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

interface PinchState {
  distance: number;
  midpoint: PanOffset;
  pan: PanOffset;
  lastPan: PanOffset;
  display: DisplaySize;
}

function measurePinch(first: PanOffset, second: PanOffset, stage: HTMLElement) {
  const bounds = stage.getBoundingClientRect();
  return {
    distance: Math.hypot(second.x - first.x, second.y - first.y),
    midpoint: {
      x: (first.x + second.x) / 2 - bounds.left - bounds.width / 2,
      y: (first.y + second.y) / 2 - bounds.top - bounds.height / 2,
    },
  };
}

function StageControlButton({
  label,
  title,
  children,
  onActivate,
}: {
  label: string;
  title: string;
  children: ReactNode;
  onActivate: () => void;
}): ReactNode {
  const tap = useRef<{ id: number; x: number; y: number } | null>(null);

  return (
    <button
      type="button"
      className={styles.stageControlBtn}
      aria-label={label}
      title={title}
      onClick={onActivate}
      onPointerDown={(event) => {
        if (event.pointerType !== 'touch') return;
        tap.current = event.isPrimary && event.button === 0
          ? { id: event.pointerId, x: event.clientX, y: event.clientY }
          : null;
      }}
      onPointerMove={(event) => {
        const start = tap.current;
        if (start?.id === event.pointerId &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) {
          tap.current = null;
        }
      }}
      onPointerCancel={() => { tap.current = null; }}
      onLostPointerCapture={() => { tap.current = null; }}
      onPointerUp={(event) => {
        const start = tap.current;
        tap.current = null;
        if (start?.id !== event.pointerId ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right ||
          event.clientY < top || event.clientY > bottom) return;
        // A browser can suppress the synthesized click immediately after a
        // stage drag. Activate a completed touch tap through the same button.
        event.currentTarget.click();
      }}
    >
      {children}
    </button>
  );
}

type FeedbackKind = 'copied' | 'copy-unavailable' | 'export-unavailable';
type UpscaleResult =
  | 'idle'
  | 'loading'
  | 'ready-anime4k'
  | 'anime4k-cpu'
  | 'ready-perk-vector'
  | 'perk-fallback'
  | 'ready-smooth'
  | 'ready-nearest'
  | 'native'
  | 'cors'
  | 'engine-load'
  | 'source-limit'
  | 'auto-skipped'
  | 'render-fallback';

interface PngExport {
  blob: Blob;
  filename: string;
}

const MAX_PRESET_ZOOM = 6;
const ZOOM_LEVELS = [1, 2, 3, 4, MAX_PRESET_ZOOM] as const;
const KEYBOARD_ZOOM_STEP = 1.25;
const ZOOM_SCALE_EPSILON = 0.0001;
const MAX_CANVAS_SOURCE_DIMENSION = 2048;
const MAX_EXPORT_DIMENSION = 4096;
const MAX_EXPORT_PIXELS = 8_000_000;
const MAX_MOBILE_OUTPUT_DIMENSION = 2048;
const MAX_DESKTOP_OUTPUT_DIMENSION = 3072;
const MAX_MOBILE_OUTPUT_PIXELS = 4_194_304;
const MAX_DESKTOP_OUTPUT_PIXELS = 6_291_456;
const MAX_UPSCALE_SCALE = 12;
const STAGE_PADDING = 32;
const FEEDBACK_MS = 1_800;
const DOWNLOAD_URL_REVOKE_MS = 1_000;
const MAX_RETAINED_BLOB_URLS = 8;
const AUTO_UPSCALE_ICON_MAX_DIMENSION = 256;
const RESAMPLE_SETTLE_MS = 40;
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

type UpscaleModule = typeof import('../../utils/upscale');
type Anime4kModule = typeof import('../../utils/anime4k');

let upscaleModulePromise: Promise<UpscaleModule> | undefined;
let anime4kModulePromise: Promise<Anime4kModule> | undefined;

function loadUpscaleModule(): Promise<UpscaleModule> {
  if (upscaleModulePromise) return upscaleModulePromise;
  const promise = import('../../utils/upscale').catch((error: unknown) => {
    if (upscaleModulePromise === promise) upscaleModulePromise = undefined;
    throw error;
  });
  upscaleModulePromise = promise;
  return promise;
}

function loadAnime4kModule(): Promise<Anime4kModule> {
  if (anime4kModulePromise) return anime4kModulePromise;
  const promise = import('../../utils/anime4k').catch((error: unknown) => {
    if (anime4kModulePromise === promise) anime4kModulePromise = undefined;
    throw error;
  });
  anime4kModulePromise = promise;
  return promise;
}

function isStaleChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /failed to fetch dynamically imported module|dynamically imported module|loading chunk|mime type|preload/i.test(
    message,
  );
}

export function isReadyResult(result: UpscaleResult): boolean {
  return (
    result === 'ready-anime4k' ||
    result === 'anime4k-cpu' ||
    result === 'ready-perk-vector' ||
    result === 'perk-fallback' ||
    result === 'ready-smooth'
  );
}

function mobileOutputBudget(): boolean {
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const compactViewport =
    Math.min(window.innerWidth || 1280, window.innerHeight || 900) <= 768;
  return coarsePointer || compactViewport;
}

export function computeUpscaleTarget(
  assetWidth: number,
  assetHeight: number,
  displayWidth: number,
  displayHeight: number,
  dpr: number,
  mobile: boolean,
): { width: number; height: number } {
  const requestedWidth = Math.max(1, Math.round(displayWidth * dpr));
  const requestedHeight = Math.max(1, Math.round(displayHeight * dpr));
  const maxDimension = mobile ? MAX_MOBILE_OUTPUT_DIMENSION : MAX_DESKTOP_OUTPUT_DIMENSION;
  const maxPixels = mobile ? MAX_MOBILE_OUTPUT_PIXELS : MAX_DESKTOP_OUTPUT_PIXELS;
  const scale = Math.min(
    1,
    maxDimension / requestedWidth,
    maxDimension / requestedHeight,
    Math.sqrt(maxPixels / (requestedWidth * requestedHeight)),
    (assetWidth * MAX_UPSCALE_SCALE) / requestedWidth,
    (assetHeight * MAX_UPSCALE_SCALE) / requestedHeight,
  );
  let width = Math.max(1, Math.min(maxDimension, Math.round(requestedWidth * scale)));
  let height = Math.max(1, Math.min(maxDimension, Math.round(requestedHeight * scale)));
  while (width * height > maxPixels) {
    if (width / requestedWidth >= height / requestedHeight) width -= 1;
    else height -= 1;
  }
  return { width, height };
}

/**
 * Clamp a pan translation so an oversized image can never expose empty space:
 * at `+maxX` the left edge sits exactly `STAGE_PADDING / 2` inside the stage,
 * and at `-maxX` the right edge sits the same distance inside the other side.
 */
export function clampPanOffset(pan: PanOffset, display: Size, view: Size): PanOffset {
  const maxX = Math.max(0, (display.width - view.width) / 2);
  const maxY = Math.max(0, (display.height - view.height) / 2);
  const x = Math.min(maxX, Math.max(-maxX, pan.x));
  const y = Math.min(maxY, Math.max(-maxY, pan.y));
  return {
    x: x === 0 ? 0 : x,
    y: y === 0 ? 0 : y,
  };
}

/**
 * Session FIFO of live `blob:` URLs. Native browser actions such as
 * "Open image in new tab" keep pointing at these URLs after the lightbox
 * closes or switches modes, so only the oldest entry is revoked once the
 * ring buffer grows past its bound.
 */
const retainedBlobUrls: string[] = [];

export function retainBlobUrl(url: string): void {
  if (!url.startsWith('blob:')) return;
  const existingIndex = retainedBlobUrls.indexOf(url);
  if (existingIndex >= 0) retainedBlobUrls.splice(existingIndex, 1);
  retainedBlobUrls.push(url);
  while (retainedBlobUrls.length > MAX_RETAINED_BLOB_URLS) {
    const oldest = retainedBlobUrls.shift();
    if (oldest) URL.revokeObjectURL(oldest);
  }
}

const SCALING_OPTIONS: ReadonlyArray<{
  value: ScalingMode;
  label: string;
  title: string;
}> = [
  {
    value: 'anime4k',
    label: 'Anime4K',
    title:
      'Anime4K 3D-AA WebGL2 CNN: silky diagonals and clean detail with zero JPEG ringing (falls back to FSR EASU 2× cascade without WebGL2)',
  },
  {
    value: 'perk-sdf',
    label: 'Perk Vector',
    title:
      'SDF vector-contour reconstruction for flat monochrome perk/mod/ability icons (transparent PNG or opaque JPEG)',
  },
  {
    value: 'mitchell',
    label: 'Smooth',
    title: 'Mitchell-Netravali (B=1/3, C=1/3) cubic: balanced and ring-free',
  },
  {
    value: 'nearest',
    label: 'Pixelated',
    title: 'Nearest-neighbour integer scaling with exact whole-pixel blocks',
  },
  {
    value: 'original',
    label: 'Original',
    title: 'Browser-standard rendering (original quality)',
  },
];

const BACKDROP_OPTIONS: ReadonlyArray<{ value: BackdropMode; label: string }> = [
  { value: 'dark', label: 'Dark' },
  { value: 'checker', label: 'Checker' },
  { value: 'light', label: 'Light' },
];

/** Map the sitewide icon-scaling setting onto a lightbox mode. */
function toScalingMode(defaultScaling: ImageScalingMode): ScalingMode {
  switch (defaultScaling) {
    case 'integer':
      return 'nearest';
    case 'smooth':
      return 'mitchell';
    case 'sharp':
    default:
      return 'anime4k';
  }
}

/** Keep automatic resampling focused on compact icons. */
function isEligibleAutoUpscaleIcon(asset: LoadedAsset): boolean {
  const { width, height } = asset;
  return (
    width > 0 &&
    height > 0 &&
    width <= AUTO_UPSCALE_ICON_MAX_DIMENSION &&
    height <= AUTO_UPSCALE_ICON_MAX_DIMENSION &&
    Math.min(width, height) / Math.max(width, height) >= 0.5
  );
}

function readDevicePixelRatio(): number {
  if (typeof window === 'undefined') return 1;
  return window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
}

/** Build a filesystem-safe basename from the manifest asset path. */
function exportFilenameBase(path: string): string {
  const basename = path.split(/[\\/]/).pop() ?? 'image';
  const withoutQuery = basename.split(/[?#]/)[0] ?? basename;
  const withoutExtension = withoutQuery.replace(/\.[^.]*$/, '');
  const cleaned = withoutExtension
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return cleaned || 'image';
}

function buildExportFilename(
  path: string,
  mode: ScalingMode,
  width: number,
  height: number,
): string {
  const base = exportFilenameBase(path);
  return mode === 'original'
    ? `${base}-${width}x${height}.png`
    : `${base}-${mode}-${width}x${height}.png`;
}

/** Keep offscreen exports inside the same bounds the preview canvas respects. */
function clampExportSize(width: number, height: number): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const dimensionScale = Math.min(1, MAX_EXPORT_DIMENSION / Math.max(safeWidth, safeHeight));
  const pixelScale = Math.min(1, Math.sqrt(MAX_EXPORT_PIXELS / (safeWidth * safeHeight)));
  const scale = Math.min(dimensionScale, pixelScale);
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      reject(new Error('PNG export is not supported.'));
      return;
    }

    try {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('PNG export failed.'));
        }
      }, 'image/png');
    } catch (error) {
      reject(error instanceof Error ? error : new Error('PNG export failed.'));
    }
  });
}

function sourcePixels(asset: LoadedAsset): RgbaImage {
  const canvas = document.createElement('canvas');
  canvas.width = asset.width;
  canvas.height = asset.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Could not read the image pixels.');
  context.drawImage(asset.image, 0, 0);
  return { data: context.getImageData(0, 0, asset.width, asset.height).data,
    width: asset.width, height: asset.height };
}

function pixelsToPng(image: RgbaImage): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create an export canvas.');
  context.putImageData(
    new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height), 0, 0,
  );
  return canvasToPngBlob(canvas);
}

function drawPng(asset: LoadedAsset, width: number, height: number, nearest: boolean): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create an export canvas.');
  context.imageSmoothingEnabled = !nearest;
  context.drawImage(asset.image, 0, 0, width, height);
  return canvasToPngBlob(canvas);
}

function runUpscaleWorker(
  request: UpscaleWorkerRequest,
  signal: AbortSignal,
): Promise<Exclude<UpscaleWorkerResponse, { error: string }>> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('../../utils/upscaleWorker.ts', import.meta.url), {
      type: 'module',
      name: 'image-upscale',
    });
    const abort = () => {
      dispose();
      reject(signal.reason);
    };
    const dispose = () => {
      worker.terminate();
      signal.removeEventListener('abort', abort);
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<UpscaleWorkerResponse>) => {
      dispose();
      if ('error' in event.data) reject(new Error(event.data.error));
      else resolve(event.data);
    };
    worker.onerror = (event) => {
      dispose();
      event.preventDefault();
      reject(new Error(event.message || 'Image worker could not start.'));
    };
    worker.onmessageerror = () => {
      dispose();
      reject(new Error('Could not read the image worker result.'));
    };
    try {
      worker.postMessage(request, [request.source.data.buffer as ArrayBuffer]);
    } catch (error) {
      dispose();
      reject(error);
    }
  });
}

async function encodeCpuUpscale(
  source: RgbaImage,
  asset: LoadedAsset,
  width: number,
  height: number,
  mode: CpuUpscaleMode,
  signal: AbortSignal,
) {
  if (typeof Worker !== 'undefined') {
    try {
      const completed = await runUpscaleWorker({ source, width, height, mode }, signal);
      signal.throwIfAborted();
      return { blob: 'blob' in completed ? completed.blob : await pixelsToPng(completed.image),
        method: completed.method };
    } catch {
      signal.throwIfAborted();
      if (source.data.byteLength === 0) source = sourcePixels(asset);
    }
  }
  const upscaler = await loadUpscaleModule();
  signal.throwIfAborted();
  const { image, method } = await upscaler.resampleCpu(source, width, height, mode);
  signal.throwIfAborted();
  return { blob: await pixelsToPng(image), method };
}

async function writePngToClipboard(blob: Blob): Promise<boolean> {
  if (typeof ClipboardItem === 'undefined') return false;
  const clipboard = navigator.clipboard;
  if (!clipboard || typeof clipboard.write !== 'function') return false;

  try {
    await clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), DOWNLOAD_URL_REVOKE_MS);
}

function openUrlInNewTab(objectUrl: string): void {
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

/** Visible, enabled controls inside the lightbox card, in tab order. */
function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getClientRects().length > 0,
  );
}

export function ImageLightbox({
  url,
  path,
  defaultScaling,
  onClose,
  onCopy,
}: ImageLightboxProps): ReactNode {
  const [mode, setMode] = useState<ScalingMode>(() => toScalingMode(defaultScaling));
  const [userSelectedMode, setUserSelectedMode] = useState(false);
  const [zoom, setZoom] = useState<ZoomSelection>('fit');
  const [exactDevicePixels, setExactDevicePixels] = useState(false);
  const [backdrop, setBackdrop] = useState<BackdropMode>('dark');
  const [loadedAsset, setAsset] = useState<LoadedAsset | null>(null);
  const asset = loadedAsset?.url === url ? loadedAsset : null;
  const [loadError, setLoadError] = useState(false);
  const [completedJob, setCompletedJob] = useState<{
    job: UpscaleJob;
    result: UpscaleResult;
    output?: UpscaledAsset;
  } | null>(null);
  const [nativeExport, setNativeExport] = useState<{
    request: { asset: LoadedAsset; width: number; height: number; mode: ScalingMode };
    png: PngExport;
  } | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [staleChunk, setStaleChunk] = useState(false);
  const [view, setView] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [feedback, setFeedback] = useState<FeedbackKind | null>(null);
  const [copying, setCopying] = useState(false);
  const [pan, setPan] = useState<PanOffset>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [pinchDisplay, setPinchDisplay] = useState<DisplaySize | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const touchPointers = useRef(new Map<number, PanOffset>());
  const pinchRef = useRef<PinchState | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const dpr = readDevicePixelRatio();

  useBackDismiss(true, onClose);

  useEffect(() => {
    // Remember the trigger so closing the viewer can hand focus back to it.
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Focus the dialog shell itself, not the Close button: users should be able
    // to hold Space immediately to pan without accidentally activating Close.
    dialogRef.current?.focus({ preventScroll: true });

    const handleFocusTrap = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;

      const active = document.activeElement;
      const activeInside = active instanceof Node && dialog.contains(active);
      if (event.shiftKey) {
        if (!activeInside || active === first || active === dialog) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
        return;
      }

      if (!activeInside || active === last || active === dialog) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    document.addEventListener('keydown', handleFocusTrap, true);

    return () => {
      document.removeEventListener('keydown', handleFocusTrap, true);
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    setZoom('fit');
    setPan({ x: 0, y: 0 });
    setPinchDisplay(null);
    setIsDragging(false);
    touchPointers.current.clear();
    dragRef.current = null;
    pinchRef.current = null;
    setCompletedJob(null);
    setNativeExport(null);
    setFeedback(null);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  }, [url]);

  useEffect(() => {
    setMode(toScalingMode(defaultScaling));
    setUserSelectedMode(false);
  }, [defaultScaling]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const update = (): void => {
      setView({
        width: Math.max(1, stage.clientWidth - STAGE_PADDING),
        height: Math.max(1, stage.clientHeight - STAGE_PADDING),
      });
    };

    update();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(stage);
    window.addEventListener('resize', update);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setAsset(null);
    setLoadError(false);
    setStaleChunk(false);

    const settle = (image: HTMLImageElement, corsSafe: boolean): void => {
      if (cancelled) return;
      setAsset({
        url,
        image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        corsSafe,
      });
    };

    const loadPlain = (): HTMLImageElement => {
      const plainImage = new Image();
      plainImage.decoding = 'async';
      plainImage.onload = () => settle(plainImage, false);
      plainImage.onerror = () => {
        if (cancelled) return;
        setLoadError(true);
      };
      plainImage.src = url;
      return plainImage;
    };

    if (!supportsBungieAssetCors(url)) {
      const plainImage = loadPlain();
      return () => {
        cancelled = true;
        plainImage.onload = null;
        plainImage.onerror = null;
      };
    }

    let fallbackImage: HTMLImageElement | null = null;
    const corsImage = new Image();
    corsImage.crossOrigin = 'anonymous';
    corsImage.decoding = 'async';
    corsImage.onload = () => settle(corsImage, true);
    corsImage.onerror = () => {
      if (cancelled) return;
      fallbackImage = loadPlain();
    };
    corsImage.src = url;

    return () => {
      cancelled = true;
      corsImage.onload = null;
      corsImage.onerror = null;
      if (fallbackImage) {
        fallbackImage.onload = null;
        fallbackImage.onerror = null;
      }
    };
  }, [url]);

  const availableFit = asset && view.width > 0 && view.height > 0
    ? Math.min(view.width / asset.width, view.height / asset.height) : 1;
  const fitScale = mode === 'nearest' ? Math.max(1, Math.floor(availableFit)) : availableFit;
  const maxZoomScale = Math.max(MAX_PRESET_ZOOM, fitScale * 4);
  const display = useMemo<DisplaySize>(() => {
    if (!asset || asset.width <= 0 || asset.height <= 0) {
      return { width: 0, height: 0, scale: 1 };
    }
    const baseScale = zoom === 'fit' ? fitScale : zoom;
    const scale = mode === 'nearest' && exactDevicePixels ? baseScale / dpr : baseScale;
    return {
      width: Math.max(1, asset.width * scale),
      height: Math.max(1, asset.height * scale),
      scale: baseScale,
    };
  }, [asset, fitScale, zoom, mode, exactDevicePixels, dpr]);

  const clampedPan = useMemo(
    () => clampPanOffset(pan, display, view),
    [pan, display, view],
  );
  const maxPanX = Math.max(0, (display.width - view.width) / 2);
  const maxPanY = Math.max(0, (display.height - view.height) / 2);
  const canPan = maxPanX > 0.5 || maxPanY > 0.5;
  const isPanned = Math.abs(clampedPan.x) > 0.5 || Math.abs(clampedPan.y) > 0.5;

  // Keep the stored offset inside the legal range as zoom, viewport and asset
  // dimensions change (for example when Fit shrinks an oversized image).
  useLayoutEffect(() => {
    setPan((current) => {
      const next = clampPanOffset(current, display, view);
      return next.x === current.x && next.y === current.y ? current : next;
    });
  }, [display.width, display.height, view.width, view.height]);

  // Space + drag panning: only while the dialog shell (or the stage itself)
  // owns focus. Toolbar/footer controls keep their native Space activation.
  useEffect(() => {
    const isInteractiveTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return true;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      return (
        tag === 'BUTTON' ||
        tag === 'INPUT' ||
        tag === 'SELECT' ||
        tag === 'TEXTAREA' ||
        tag === 'A'
      );
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== 'Space' || event.defaultPrevented) return;
      const dialog = dialogRef.current;
      const active = document.activeElement;
      if (!dialog || (active !== dialog && active !== stageRef.current)) return;
      if (isInteractiveTarget(event.target)) return;
      event.preventDefault();
      setSpaceHeld(true);
    };

    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.code !== 'Space') return;
      setSpaceHeld(false);
    };

    const handleBlur = (): void => {
      setSpaceHeld(false);
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!(event.target instanceof HTMLElement) || !dialogRef.current?.contains(event.target)) return;
      if (event.target.isContentEditable || event.target.matches('input, select, textarea')) return;
      if (event.key === '0' || event.key.toLowerCase() === 'r') {
        event.preventDefault();
        if (overlayRef.current?.contains(event.target)) stageRef.current?.focus({ preventScroll: true });
        setZoom('fit');
        setPan({ x: 0, y: 0 });
        return;
      }
      const direction = event.key === '+' || event.key === '=' ? 1 : event.key === '-' ? -1 : 0;
      if (!direction || !asset) return;
      event.preventDefault();
      const { scale } = display;
      let next: ZoomSelection;
      if (direction > 0) {
        next = ZOOM_LEVELS.find((level) => level > scale + ZOOM_SCALE_EPSILON)
          ?? Math.min(maxZoomScale, scale * KEYBOARD_ZOOM_STEP);
      } else if (zoom !== 'fit' && scale > MAX_PRESET_ZOOM + ZOOM_SCALE_EPSILON) {
        const step = Math.max(MAX_PRESET_ZOOM, scale / KEYBOARD_ZOOM_STEP);
        next = fitScale > MAX_PRESET_ZOOM && fitScale < scale - ZOOM_SCALE_EPSILON &&
          step <= fitScale + ZOOM_SCALE_EPSILON ? 'fit' : step;
      } else {
        next = ZOOM_LEVELS.filter((level) => level < scale - ZOOM_SCALE_EPSILON).at(-1) ?? 'fit';
      }
      const nextScale = next === 'fit' ? fitScale : next;
      if (direction * (nextScale - scale) <= ZOOM_SCALE_EPSILON) return;
      if (next === 'fit' && overlayRef.current?.contains(event.target)) {
        stageRef.current?.focus({ preventScroll: true });
      }
      const ratio = nextScale / scale;
      // Preserve the image point at the viewport center before clamping to the new bounds.
      setPan({ x: clampedPan.x * ratio, y: clampedPan.y * ratio });
      setZoom(next);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [asset, clampedPan, display.scale, fitScale, maxZoomScale, zoom]);

  // Non-passive wheel listener so preventDefault() reliably claims trackpad
  // and mouse-wheel deltas for panning instead of scrolling the page.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const handleWheel = (event: WheelEvent): void => {
      if (!canPan) return;
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const deltaX = event.deltaX;
      const deltaY = event.deltaY;
      setPan((current) =>
        clampPanOffset(
          { x: current.x - deltaX, y: current.y - deltaY },
          display,
          view,
        ),
      );
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [canPan, display, view]);

  // Keep the current image output during the gesture and resample once on release.
  const outputDisplay = pinchDisplay ?? display;
  const target = asset
    ? computeUpscaleTarget(asset.width, asset.height, outputDisplay.width, outputDisplay.height, dpr, mobileOutputBudget())
    : { width: 0, height: 0 };
  const expectedResult: UpscaleResult =
    !asset ? 'idle'
      : !asset.corsSafe ? 'cors'
      : mode === 'original' ? 'idle'
      : target.width <= asset.width && target.height <= asset.height ? 'native'
      : mode !== 'nearest' && (asset.width > MAX_CANVAS_SOURCE_DIMENSION || asset.height > MAX_CANVAS_SOURCE_DIMENSION)
        ? 'source-limit'
      : mode !== 'nearest' && !userSelectedMode && !isEligibleAutoUpscaleIcon(asset) ? 'auto-skipped'
      : 'loading';
  const job = useMemo<UpscaleJob | null>(
    () => expectedResult === 'loading' && asset && mode !== 'original'
      ? { asset, width: target.width, height: target.height, mode } : null,
    [asset, expectedResult, mode, target.width, target.height, retryCount],
  );

  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { asset, width, height, mode } = job;

    const run = async (): Promise<void> => {
      try {
        let blob: Blob;
        let result: UpscaleResult;
        if (mode === 'nearest') {
          blob = await drawPng(asset, width, height, true);
          result = 'ready-nearest';
        } else {
          const anime4k = mode === 'anime4k' ? await loadAnime4kModule() : null;
          signal.throwIfAborted();
          const source = sourcePixels(asset);
          // Keep the WebGL2 CNN path and its existing PNG encoding intact.
          const gpu = anime4k?.upscaleAnime4k(source, width, height);
          if (gpu) {
            blob = await pixelsToPng(gpu);
            result = 'ready-anime4k';
          } else {
            const cpuMode = mode === 'anime4k' ? 'easu' : mode;
            const cpu = await encodeCpuUpscale(source, asset, width, height, cpuMode, signal);
            blob = cpu.blob;
            result = mode === 'anime4k' ? 'anime4k-cpu'
              : mode === 'mitchell' ? 'ready-smooth'
              : cpu.method === 'vector' ? 'ready-perk-vector' : 'perk-fallback';
          }
        }
        signal.throwIfAborted();
        const objectUrl = URL.createObjectURL(blob);
        retainBlobUrl(objectUrl);
        setCompletedJob({ job, result, output: { url: objectUrl, blob, width, height } });
      } catch (error) {
        if (signal.aborted) return;
        const stale = isStaleChunkError(error);
        const cors = error instanceof DOMException && error.name === 'SecurityError';
        setStaleChunk(stale);
        setCompletedJob({ job, result: cors ? 'cors' : stale || error instanceof TypeError
          ? 'engine-load' : 'render-fallback' });
      }
    };
    if (mode === 'nearest') {
      void run();
      return () => controller.abort();
    }
    // A zoom burst only starts its last expensive job. Terminating the
    // previous worker also releases its large intermediate buffers.
    const timer = window.setTimeout(() => { void run(); }, RESAMPLE_SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [job]);

  const currentJob = completedJob?.job === job ? completedJob : null;
  const upscaleResult = currentJob?.result ?? expectedResult;
  const upscaledAsset = currentJob?.output;
  const showingUpscaled = upscaledAsset !== undefined;
  const isCorsTainted = upscaleResult === 'cors';
  const nativeSize = asset && mode === 'original'
    ? { width: asset.width, height: asset.height }
    : clampExportSize(outputDisplay.width * dpr, outputDisplay.height * dpr);
  const nativeRequest = useMemo(
    () => asset && !isCorsTainted && !showingUpscaled && upscaleResult !== 'loading'
      ? { asset, width: nativeSize.width, height: nativeSize.height, mode } : null,
    [asset, isCorsTainted, mode, nativeSize.width, nativeSize.height, showingUpscaled, upscaleResult],
  );
  const [failedExport, setFailedExport] = useState<typeof nativeRequest>(null);
  useEffect(() => {
    if (!nativeRequest) return;
    let cancelled = false;
    const { asset, width, height, mode } = nativeRequest;
    void (async () => {
      try {
        const blob = await drawPng(asset, width, height, mode === 'nearest');
        if (!cancelled) setNativeExport({ request: nativeRequest, png: {
          blob, filename: buildExportFilename(path, mode, width, height),
        } });
      } catch {
        if (!cancelled) setFailedExport(nativeRequest);
      }
    })();
    return () => { cancelled = true; };
  }, [nativeRequest, path]);

  const stageClass =
    backdrop === 'dark'
      ? styles.stageDark
      : backdrop === 'light'
        ? styles.stageLight
        : styles.stageChecker;

  const imageSrc = upscaledAsset?.url ?? url;

  const imageStyle: CSSProperties = {
    width: display.width,
    height: display.height,
    imageRendering: mode === 'nearest' ? 'pixelated' : 'auto',
    transform: `translate3d(${clampedPan.x}px, ${clampedPan.y}px, 0)`,
    willChange: isDragging ? 'transform' : undefined,
  };

  const stageClassName = [
    styles.stage,
    stageClass,
    canPan || spaceHeld ? styles.stagePannable : '',
    isDragging ? styles.stageDragging : '',
  ]
    .filter(Boolean)
    .join(' ');

  const scaleLabel =
    zoom === 'fit'
      ? `Fit ${display.scale.toFixed(2)}×`
      : `${Number(zoom.toFixed(2))}×`;

  const upscaleStatus =
    upscaleResult === 'ready-anime4k'
      ? 'Anime4K WebGL2'
      : upscaleResult === 'anime4k-cpu'
        ? 'CPU fallback (WebGL2 unavailable)'
        : upscaleResult === 'ready-perk-vector'
          ? 'Perk Vector'
          : upscaleResult === 'perk-fallback'
            ? 'Smooth fallback (full-color art)'
            : upscaleResult === 'ready-smooth'
              ? 'Smooth'
              : upscaleResult === 'ready-nearest'
                ? 'Pixelated'
                : upscaleResult === 'native'
                  ? 'Shown at native resolution'
                  : upscaleResult === 'cors'
                    ? 'PNG export blocked by CORS'
                    : upscaleResult === 'engine-load'
                      ? 'Failed to load upscaler'
                      : upscaleResult === 'source-limit'
                        ? 'Upscaling unavailable for this image size'
                        : upscaleResult === 'auto-skipped'
                          ? 'Automatic upscaling skipped'
                          : upscaleResult === 'render-fallback'
                            ? 'Upscaling unavailable — showing original'
                            : upscaleResult === 'loading'
                              ? 'Upscaling…'
                              : '';

  const showFeedback = (kind: FeedbackKind): void => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    setFeedback(kind);
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedback(null);
    }, FEEDBACK_MS);
  };

  const readyPng = upscaledAsset
    ? { blob: upscaledAsset.blob, filename: buildExportFilename(path, mode, upscaledAsset.width, upscaledAsset.height) }
    : nativeExport?.request === nativeRequest ? nativeExport.png : null;
  const canExport = !isCorsTainted && !loadError && readyPng !== null;
  const actionsDisabled = !canExport || copying;
  const exportHint = isCorsTainted ? 'PNG export blocked by the image host’s CORS policy'
    : !asset ? 'Image has not loaded'
    : failedExport !== null && failedExport === nativeRequest ? 'PNG export unavailable'
    : !readyPng ? 'Preparing the current image for PNG export'
    : undefined;
  const copyLabel =
    feedback === 'copied'
      ? 'Copied image'
      : feedback === 'copy-unavailable'
        ? 'Copy unavailable'
        : 'Copy image';
  const statusMessage =
    feedback === 'copied'
      ? 'Image copied to clipboard'
      : feedback === 'copy-unavailable'
        ? 'Copy unavailable'
        : feedback === 'export-unavailable'
          ? 'Export unavailable'
          : '';

  const handleCopyImage = async (): Promise<void> => {
    if (!readyPng || actionsDisabled) return;
    setCopying(true);
    try {
      const copied = await writePngToClipboard(readyPng.blob);
      showFeedback(copied ? 'copied' : 'copy-unavailable');
    } catch {
      showFeedback('copy-unavailable');
    } finally {
      setCopying(false);
    }
  };

  const handleDownloadPng = (): void => {
    if (!readyPng || actionsDisabled) return;
    try {
      downloadBlob(readyPng.blob, readyPng.filename);
    } catch {
      showFeedback('export-unavailable');
    }
  };

  const handleOpenUpscaled = (): void => {
    if (!readyPng || actionsDisabled || mode === 'original') return;
    try {
      const objectUrl = upscaledAsset?.url ?? URL.createObjectURL(readyPng.blob);
      retainBlobUrl(objectUrl);
      openUrlInNewTab(objectUrl);
    } catch {
      showFeedback('export-unavailable');
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    // Only the primary button pans. Never prevent or capture right-click so
    // the native image context menu stays 100% intact.
    if (event.button !== 0) return;
    if (overlayRef.current?.contains(event.target as Node)) return;

    const stage = event.currentTarget;
    // Programmatically focus the stage so Space+drag keeps working after the
    // user has previously interacted with the image itself.
    stage.focus({ preventScroll: true });

    if (event.pointerType === 'touch' && asset) {
      const touches = touchPointers.current;
      if (touches.size >= 2) return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size === 2) {
        const [first, second] = touches.values();
        const pinch = measurePinch(first!, second!, stage);
        pinchRef.current = { ...pinch, pan: clampedPan, lastPan: clampedPan, display };
        setPinchDisplay(display);
        dragRef.current = null;
        setIsDragging(true);
        event.preventDefault();
        return;
      }
    }

    if (!canPan && !spaceHeld) return;

    event.preventDefault();
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can be unavailable in some embedded webviews.
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: clampedPan.x,
      originY: clampedPan.y,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const touches = touchPointers.current;
    if (touches.has(event.pointerId)) {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const pinch = pinchRef.current;
      if (pinch && asset) {
        event.preventDefault();
        const [first, second] = touches.values();
        const current = measurePinch(first!, second!, event.currentTarget);
        if (pinch.distance < 1) {
          if (current.distance >= 1) Object.assign(pinch, current);
          return;
        }
        const scale = Math.min(
          maxZoomScale,
          Math.max(Math.min(fitScale, 1), pinch.display.scale * current.distance / pinch.distance),
        );
        const ratio = scale / pinch.display.scale;
        const cssScale = mode === 'nearest' && exactDevicePixels ? scale / dpr : scale;
        pinch.lastPan = clampPanOffset(
          {
            x: current.midpoint.x + (pinch.pan.x - pinch.midpoint.x) * ratio,
            y: current.midpoint.y + (pinch.pan.y - pinch.midpoint.y) * ratio,
          },
          { width: asset.width * cssScale, height: asset.height * cssScale },
          view,
        );
        setPan(pinch.lastPan);
        setZoom(scale);
        return;
      }
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    setPan(
      clampPanOffset(
        {
          x: drag.originX + event.clientX - drag.startX,
          y: drag.originY + event.clientY - drag.startY,
        },
        display,
        view,
      ),
    );
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const { pointerId, currentTarget: stage } = event;
    const touches = touchPointers.current;
    const pinch = touches.delete(pointerId) ? pinchRef.current : null;
    if (pinch) {
      pinchRef.current = null;
      setPinchDisplay(null);
      const remaining = touches.entries().next().value;
      if (remaining) {
        const [id, point] = remaining;
        dragRef.current = {
          pointerId: id,
          startX: point.x,
          startY: point.y,
          originX: pinch.lastPan.x,
          originY: pinch.lastPan.y,
        };
      }
      setIsDragging(remaining !== undefined);
    } else if (dragRef.current?.pointerId === pointerId) {
      dragRef.current = null;
      setIsDragging(false);
    }
    if (stage.hasPointerCapture?.(pointerId)) stage.releasePointerCapture(pointerId);
  };

  const handleStageDoubleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (overlayRef.current?.contains(event.target as Node)) return;
    const wasPanned = isPanned;
    setPan({ x: 0, y: 0 });
    if (!wasPanned && zoom !== 'fit') setZoom('fit');
  };

  if (typeof document === 'undefined') {
    return null;
  }

  // Portal to <body> so the viewer escapes the inspector's stacking context
  // (mobile pane z-index 80, global header 70) and always paints on top.
  return createPortal(
    <div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label="Image viewer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.card} ref={dialogRef} tabIndex={-1}>
        <div className={styles.header}>
          <span className={styles.title}>
            <ImageIcon size={14} />
            <span className={styles.path} title={path}>
              {path}
            </span>
          </span>
          <button
            type="button"
            className={styles.iconButton}
            onClick={onClose}
            aria-label="Close image viewer"
            title="Close (Esc)"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className={styles.toolbar}>
          <div className={styles.group}>
            <span className={styles.groupLabel}>Scaling</span>
            <div className={styles.segmented} role="group" aria-label="Image scaling mode">
              {SCALING_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`${styles.segment} ${
                    mode === option.value ? styles.segmentActive : ''
                  }`}
                  onClick={() => {
                    setUserSelectedMode(true);
                    setMode(option.value);
                  }}
                  aria-pressed={mode === option.value}
                  title={option.title}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.toolbarRow}>
            <div className={styles.group}>
              <span className={styles.groupLabel}>Zoom</span>
              <div className={styles.zoomGroup} role="group" aria-label="Zoom level">
                <button
                  type="button"
                  className={`${styles.zoomBtn} ${
                    zoom === 'fit' ? styles.zoomBtnActive : ''
                  }`}
                  onClick={() => {
                    setZoom('fit');
                    setPan({ x: 0, y: 0 });
                  }}
                  aria-pressed={zoom === 'fit'}
                  title="Fit image to the viewer"
                >
                  Fit
                </button>
                {ZOOM_LEVELS.map((level) => (
                  <button
                    key={level}
                    type="button"
                    className={`${styles.zoomBtn} ${
                      zoom === level ? styles.zoomBtnActive : ''
                    }`}
                    onClick={() => setZoom(level)}
                    aria-pressed={zoom === level}
                    title={`${level}× zoom (+ / −)`}
                  >
                    {level}×
                  </button>
                ))}
              </div>
            </div>

            {mode === 'nearest' && (
              <label className={styles.toggle}>
                <input
                  type="checkbox"
                  checked={exactDevicePixels}
                  onChange={(event) => setExactDevicePixels(event.target.checked)}
                  title="Exact device pixels (1:1 DPR)"
                  aria-label="Exact device pixels (1:1 DPR)"
                />
                <span>1:1 DPR</span>
              </label>
            )}

            <div className={styles.group}>
              <span className={styles.groupLabel}>Backdrop</span>
              <div className={styles.segmented} role="group" aria-label="Preview backdrop">
                {BACKDROP_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`${styles.segment} ${
                      backdrop === option.value ? styles.segmentActive : ''
                    }`}
                    onClick={() => setBackdrop(option.value)}
                    aria-pressed={backdrop === option.value}
                    title={`${option.label} backdrop`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div
          ref={stageRef}
          className={stageClassName}
          data-scaling={mode}
          data-backdrop={backdrop}
          tabIndex={-1}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onLostPointerCapture={(event) => {
            if (event.target === event.currentTarget) handlePointerEnd(event);
          }}
          onDoubleClick={handleStageDoubleClick}
        >
          {loadError ? (
            <p className={styles.message}>This image could not be loaded.</p>
          ) : !asset ? (
            <p className={styles.message}>Loading image…</p>
          ) : (
            <img
              crossOrigin={!showingUpscaled && asset.corsSafe ? 'anonymous' : undefined}
              src={imageSrc}
              alt={exportFilenameBase(path)}
              className={styles.image}
              style={imageStyle}
              draggable={false}
              data-upscale-result={upscaleResult}
              data-upscaled-image={showingUpscaled ? 'true' : undefined}
            />
          )}

          {asset && !loadError && (isPanned || zoom !== 'fit') && (
            <div ref={overlayRef} className={styles.stageControls}>
              {isPanned && (
                <StageControlButton
                  label="Center image"
                  title="Center image"
                  onActivate={() => {
                    stageRef.current?.focus({ preventScroll: true });
                    setPan({ x: 0, y: 0 });
                  }}
                >
                  Center
                </StageControlButton>
              )}
              <StageControlButton
                label="Reset view to fit"
                title="Fit image & reset pan (0)"
                onActivate={() => {
                  stageRef.current?.focus({ preventScroll: true });
                  setZoom('fit');
                  setPan({ x: 0, y: 0 });
                }}
              >
                Fit
              </StageControlButton>
            </div>
          )}
        </div>

        <div className={styles.footer}>
          <div className={styles.meta}>
            <span>
              Original{' '}
              <span className={styles.metaValue}>
                {asset ? `${asset.width} × ${asset.height}` : '—'}
              </span>
            </span>
            <span>
              {scaleLabel}{' '}
              <span className={styles.metaValue}>
                {Math.round(display.width)} × {Math.round(display.height)} CSS px
              </span>
            </span>
            <span>
              {Math.round(display.width * dpr)} × {Math.round(display.height * dpr)} device px
            </span>
            <span className={styles.upscaleStatus} aria-live="polite">
              {upscaleResult === 'engine-load' && staleChunk
                ? 'Update available —'
                : upscaleStatus || '\u00a0'}
              {upscaleResult === 'engine-load' && (
                <button
                  type="button"
                  className={styles.retryButton}
                  onClick={() => {
                    if (staleChunk) {
                      window.location.reload();
                      return;
                    }
                    setStaleChunk(false);
                    setRetryCount((current) => current + 1);
                  }}
                >
                  {staleChunk ? 'Reload' : 'Retry'}
                </button>
              )}
            </span>
          </div>

          <div className={styles.actions}>
            <button
              type="button"
              className={styles.actionBtn}
              onClick={() => onCopy(url, 'Copied image URL')}
              title="Copy image URL"
            >
              <CopyIcon size={12} />
              Copy URL
            </button>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.actionBtn}
            >
              <ExternalLinkIcon size={12} />
              Open original
            </a>
            <button
              type="button"
              className={styles.actionBtn}
              onClick={() => {
                void handleCopyImage();
              }}
              disabled={actionsDisabled}
              title={exportHint ?? "Copy image to clipboard"}
            >
              {feedback === 'copied' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              {copyLabel}
            </button>
            <button
              type="button"
              className={styles.actionBtn}
              onClick={() => {
                void handleDownloadPng();
              }}
              disabled={actionsDisabled}
              title={exportHint ?? "Download the current image as a PNG"}
            >
              <DownloadIcon size={12} />
              Download PNG
            </button>
            {mode !== 'original' && (
              <button
                type="button"
                className={styles.actionBtn}
                onClick={() => {
                  void handleOpenUpscaled();
                }}
                disabled={actionsDisabled}
                title={exportHint ?? "Open the exported PNG in a new tab"}
              >
                <ExternalLinkIcon size={12} />
                Open upscaled
              </button>
            )}
            <button type="button" className={styles.actionBtn} onClick={onClose}>
              Close
            </button>
            <span className="sr-only" role="status" aria-live="polite">
              {statusMessage}
            </span>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
