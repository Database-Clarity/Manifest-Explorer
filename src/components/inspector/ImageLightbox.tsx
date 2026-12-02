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
import type { RgbaImage } from '../../utils/upscale';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  ImageIcon,
} from '../../ui/Icons';
import styles from './ImageLightbox.module.scss';

export interface ImageLightboxProps {
  url: string;
  path: string;
  defaultScaling: ImageScalingMode;
  onClose: () => void;
  onCopy: (text: string, label: string) => void;
}

type BackdropMode = 'dark' | 'checker' | 'light';
type ZoomSelection = 'fit' | 1 | 2 | 3 | 4 | 6;
/** Lightbox-specific scaling modes. `original` is the browser's own rendering. */
type ScalingMode = 'anime4k' | 'perk-sdf' | 'mitchell' | 'nearest' | 'original';

interface LoadedAsset {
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
  mode: ScalingMode;
  /** Source image URL so a cached result never leaks across assets. */
  sourceUrl: string;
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

type FeedbackKind = 'copied' | 'copy-unavailable' | 'export-unavailable';
type ExportAction = 'copy' | 'download' | 'open';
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

const ZOOM_LEVELS: readonly (1 | 2 | 3 | 4 | 6)[] = [1, 2, 3, 4, 6];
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
type PerkVectorModule = typeof import('../../utils/perkVector');

let upscaleModulePromise: Promise<UpscaleModule> | undefined;
let anime4kModulePromise: Promise<Anime4kModule> | undefined;
let perkVectorModulePromise: Promise<PerkVectorModule> | undefined;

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

function loadPerkVectorModule(): Promise<PerkVectorModule> {
  if (perkVectorModulePromise) return perkVectorModulePromise;
  const promise = import('../../utils/perkVector').catch((error: unknown) => {
    if (perkVectorModulePromise === promise) perkVectorModulePromise = undefined;
    throw error;
  });
  perkVectorModulePromise = promise;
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

/** Canvas-resampled modes (the rest render the raw <img>). */
function isCanvasMode(mode: ScalingMode): mode is 'anime4k' | 'perk-sdf' | 'mitchell' {
  return mode === 'anime4k' || mode === 'perk-sdf' || mode === 'mitchell';
}

/** Auto-run the heavier engines for compact, icon-shaped assets only. */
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
  const [asset, setAsset] = useState<LoadedAsset | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [upscaleResult, setUpscaleResult] = useState<UpscaleResult>('idle');
  const [upscaledAsset, setUpscaledAsset] = useState<UpscaledAsset | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [staleChunk, setStaleChunk] = useState(false);
  const [view, setView] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [feedback, setFeedback] = useState<FeedbackKind | null>(null);
  const [busyAction, setBusyAction] = useState<ExportAction | null>(null);
  const [pan, setPan] = useState<PanOffset>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const dpr = readDevicePixelRatio();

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
    setUpscaledAsset(null);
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
    setUpscaleResult('idle');
    setStaleChunk(false);

    const settle = (image: HTMLImageElement, corsSafe: boolean): void => {
      if (cancelled) return;
      setAsset({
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

  const display = useMemo<DisplaySize>(() => {
    if (!asset || asset.width <= 0 || asset.height <= 0) {
      return { width: 0, height: 0, scale: 1 };
    }

    const fitScale =
      view.width > 0 && view.height > 0
        ? Math.min(view.width / asset.width, view.height / asset.height)
        : 1;
    const baseScale =
      zoom === 'fit'
        ? mode === 'nearest'
          ? Math.max(1, Math.floor(fitScale))
          : fitScale
        : zoom;

    const scale = mode === 'nearest' && exactDevicePixels ? baseScale / dpr : baseScale;
    return {
      width: Math.max(1, asset.width * scale),
      height: Math.max(1, asset.height * scale),
      scale: baseScale,
    };
  }, [asset, view.width, view.height, zoom, mode, exactDevicePixels, dpr]);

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

  // Quick reset shortcuts, never hijacking text fields or browser chords.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key !== '0' && event.key !== 'r' && event.key !== 'R') return;
      if (event.target instanceof HTMLElement) {
        if (event.target.isContentEditable) return;
        const tag = event.target.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      }
      event.preventDefault();
      setZoom('fit');
      setPan({ x: 0, y: 0 });
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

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

  useEffect(() => {
    if (!asset) return;
    if (mode === 'original') {
      setUpscaleResult('idle');
      return;
    }

    const { width: targetWidth, height: targetHeight } = computeUpscaleTarget(
      asset.width,
      asset.height,
      display.width,
      display.height,
      dpr,
      mobileOutputBudget(),
    );

    // Avoid spending CPU or GPU resources when the browser can display all
    // requested device pixels from the source without reconstruction.
    if (targetWidth <= asset.width && targetHeight <= asset.height) {
      setUpscaleResult('native');
      return;
    }

    if (!asset.corsSafe) {
      setUpscaleResult('cors');
      return;
    }

    let cancelled = false;

    if (mode === 'nearest') {
      // Pixelated mode also becomes a genuine PNG <img> whenever it actually
      // scales up, so the native image context menu saves the pixelated output.
      setUpscaleResult('loading');
      void (async () => {
        try {
          const offscreen = document.createElement('canvas');
          offscreen.width = targetWidth;
          offscreen.height = targetHeight;
          const context = offscreen.getContext('2d');
          if (!context) {
            if (!cancelled) setUpscaleResult('render-fallback');
            return;
          }

          context.imageSmoothingEnabled = false;
          context.clearRect(0, 0, targetWidth, targetHeight);
          context.drawImage(asset.image, 0, 0, targetWidth, targetHeight);
          const blob = await canvasToPngBlob(offscreen);
          if (cancelled) return;
          const objectUrl = URL.createObjectURL(blob);
          if (cancelled) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          retainBlobUrl(objectUrl);
          setUpscaledAsset({
            url: objectUrl,
            blob,
            width: targetWidth,
            height: targetHeight,
            mode,
            sourceUrl: url,
          });
          setUpscaleResult('ready-nearest');
        } catch {
          if (!cancelled) setUpscaleResult('render-fallback');
        }
      })();

      return () => {
        cancelled = true;
      };
    }

    if (
      asset.width > MAX_CANVAS_SOURCE_DIMENSION ||
      asset.height > MAX_CANVAS_SOURCE_DIMENSION
    ) {
      setUpscaleResult('source-limit');
      return;
    }

    // Keep the lightbox shell and plain-image path small. The preference can
    // still auto-upscale compact icons; other assets load an engine only after
    // the user explicitly selects a canvas-based scaling mode.
    if (!userSelectedMode && !isEligibleAutoUpscaleIcon(asset)) {
      setUpscaleResult('auto-skipped');
      return;
    }

    setUpscaleResult('loading');
    const loadModules: Promise<
      readonly [UpscaleModule, Anime4kModule | null, PerkVectorModule | null]
    > =
      mode === 'anime4k'
        ? Promise.all([loadUpscaleModule(), loadAnime4kModule()]).then(
            ([upscaleModule, anime4kModule]) => [upscaleModule, anime4kModule, null] as const,
          )
        : mode === 'perk-sdf'
          ? Promise.all([loadUpscaleModule(), loadPerkVectorModule()]).then(
              ([upscaleModule, perkVectorModule]) => [upscaleModule, null, perkVectorModule] as const,
            )
          : loadUpscaleModule().then((upscaleModule) => [upscaleModule, null, null] as const);

    void loadModules
      .then(async ([upscaleModule, anime4kModule, perkVectorModule]) => {
        if (cancelled) return;
        // Canvas modes render into an offscreen canvas and publish a PNG blob
        // URL; the visible element is always a real <img>.
        const offscreen = document.createElement('canvas');
        offscreen.width = targetWidth;
        offscreen.height = targetHeight;
        const outContext = offscreen.getContext('2d');
        if (!outContext) {
          setUpscaleResult('render-fallback');
          return;
        }

        try {
          const sourceCanvas = document.createElement('canvas');
          sourceCanvas.width = asset.width;
          sourceCanvas.height = asset.height;
          const sourceContext = sourceCanvas.getContext('2d', { willReadFrequently: true });
          if (!sourceContext) {
            setUpscaleResult('render-fallback');
            return;
          }

          sourceContext.clearRect(0, 0, asset.width, asset.height);
          sourceContext.drawImage(asset.image, 0, 0);
          const sourceData = sourceContext.getImageData(0, 0, asset.width, asset.height);
          const source: RgbaImage = {
            data: sourceData.data,
            width: asset.width,
            height: asset.height,
          };

          let resampled: RgbaImage;
          let result: UpscaleResult = 'render-fallback';
          if (mode === 'anime4k') {
            // WebGL2 CNN, falling back to the CPU EASU 2x cascade without WebGL2.
            const gpuResult = anime4kModule?.upscaleAnime4k(source, targetWidth, targetHeight);
            resampled = gpuResult ?? upscaleModule.upscaleEasu(source, targetWidth, targetHeight);
            result = gpuResult ? 'ready-anime4k' : 'anime4k-cpu';
          } else if (mode === 'perk-sdf') {
            const method: { value: 'vector' | 'smooth' } = { value: 'smooth' };
            resampled = perkVectorModule
              ? perkVectorModule.upscalePerkSdf(
                  source,
                  targetWidth,
                  targetHeight,
                  (actualMethod) => {
                    method.value = actualMethod;
                  },
                )
              : upscaleModule.upscaleMitchell(source, targetWidth, targetHeight);
            result = method.value === 'vector' ? 'ready-perk-vector' : 'perk-fallback';
          } else {
            resampled = upscaleModule.upscale(source, targetWidth, targetHeight, mode);
            result = 'ready-smooth';
          }

          outContext.putImageData(
            new ImageData(
              resampled.data as Uint8ClampedArray<ArrayBuffer>,
              targetWidth,
              targetHeight,
            ),
            0,
            0,
          );

          const blob = await canvasToPngBlob(offscreen);
          if (cancelled) return;
          const objectUrl = URL.createObjectURL(blob);
          if (cancelled) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          retainBlobUrl(objectUrl);
          setUpscaledAsset({
            url: objectUrl,
            blob,
            width: targetWidth,
            height: targetHeight,
            mode,
            sourceUrl: url,
          });
          setUpscaleResult(result);
        } catch (error) {
          if (cancelled) return;
          // A late CORS failure can happen even after the image element loaded.
          setUpscaleResult(
            error instanceof DOMException && error.name === 'SecurityError'
              ? 'cors'
              : 'render-fallback',
          );
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setStaleChunk(isStaleChunkError(error));
          setUpscaleResult('engine-load');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [mode, asset, display.width, display.height, dpr, userSelectedMode, retryCount]);

  const stageClass =
    backdrop === 'dark'
      ? styles.stageDark
      : backdrop === 'light'
        ? styles.stageLight
        : styles.stageChecker;

  const showingUpscaled =
    upscaledAsset !== null &&
    upscaledAsset.sourceUrl === url &&
    upscaledAsset.mode === mode &&
    (upscaleResult === 'loading' ||
      (mode === 'nearest'
        ? upscaleResult === 'ready-nearest'
        : isCanvasMode(mode) && isReadyResult(upscaleResult)));

  const imageSrc = showingUpscaled ? upscaledAsset.url : url;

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
      : `${zoom}×`;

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
                    ? 'Upscaling blocked by CORS'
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

  const matchingUpscaledAsset = (): UpscaledAsset | null => {
    if (
      !upscaledAsset ||
      upscaledAsset.sourceUrl !== url ||
      upscaledAsset.mode !== mode
    ) {
      return null;
    }
    if (mode === 'nearest') {
      return upscaleResult === 'ready-nearest' || upscaleResult === 'loading'
        ? upscaledAsset
        : null;
    }
    return isCanvasMode(mode) && isReadyResult(upscaleResult) ? upscaledAsset : null;
  };

  const createPngExport = async (): Promise<PngExport> => {
    if (!asset) {
      throw new Error('The image has not loaded yet.');
    }

    // Reuse the already-encoded PNG that backs the visible <img> so copies,
    // downloads and new tabs are instant and pixel-identical.
    const cached = matchingUpscaledAsset();
    if (cached) {
      return {
        blob: cached.blob,
        filename: buildExportFilename(path, mode, cached.width, cached.height),
      };
    }

    // Original mode exports native pixels; pixelated and fallback modes export
    // the current on-screen size so the PNG matches what the lightbox shows.
    const size =
      mode === 'original'
        ? { width: asset.width, height: asset.height }
        : clampExportSize(display.width * dpr, display.height * dpr);

    const offscreen = document.createElement('canvas');
    offscreen.width = size.width;
    offscreen.height = size.height;
    const context = offscreen.getContext('2d');
    if (!context) {
      throw new Error('Could not create an export canvas.');
    }

    if (mode === 'nearest') {
      context.imageSmoothingEnabled = false;
    }
    context.clearRect(0, 0, size.width, size.height);
    context.drawImage(asset.image, 0, 0, size.width, size.height);

    const blob = await canvasToPngBlob(offscreen);
    return {
      blob,
      filename: buildExportFilename(path, mode, size.width, size.height),
    };
  };

  const canExport = asset !== null && !loadError && asset.width > 0 && asset.height > 0;
  const actionsDisabled = !canExport || busyAction !== null;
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
    if (!canExport || busyAction !== null) return;

    setBusyAction('copy');
    try {
      const exported = await createPngExport();
      const copied = await writePngToClipboard(exported.blob);
      showFeedback(copied ? 'copied' : 'copy-unavailable');
    } catch {
      showFeedback('copy-unavailable');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadPng = async (): Promise<void> => {
    if (!canExport || busyAction !== null) return;

    setBusyAction('download');
    try {
      const exported = await createPngExport();
      downloadBlob(exported.blob, exported.filename);
    } catch {
      showFeedback('export-unavailable');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenUpscaled = async (): Promise<void> => {
    if (!canExport || busyAction !== null || mode === 'original') return;

    setBusyAction('open');
    try {
      const cached = matchingUpscaledAsset();
      if (cached) {
        // Reuse the live session URL so the new tab keeps working after this
        // lightbox closes or switches modes.
        retainBlobUrl(cached.url);
        openUrlInNewTab(cached.url);
        return;
      }

      const exported = await createPngExport();
      const objectUrl = URL.createObjectURL(exported.blob);
      retainBlobUrl(objectUrl);
      openUrlInNewTab(objectUrl);
    } catch {
      showFeedback('export-unavailable');
    } finally {
      setBusyAction(null);
    }
  };

  const endDrag = (pointerId: number): void => {
    if (dragRef.current?.pointerId !== pointerId) return;
    dragRef.current = null;
    setIsDragging(false);
    const stage = stageRef.current;
    try {
      if (
        stage &&
        typeof stage.hasPointerCapture === 'function' &&
        stage.hasPointerCapture(pointerId)
      ) {
        stage.releasePointerCapture(pointerId);
      }
    } catch {
      // Pointer capture can be unavailable in some embedded webviews.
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
    endDrag(event.pointerId);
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
                    title={`${level}× zoom`}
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
                <button
                  type="button"
                  className={styles.stageControlBtn}
                  onClick={() => setPan({ x: 0, y: 0 })}
                  aria-label="Center image"
                  title="Center image"
                >
                  Center
                </button>
              )}
              <button
                type="button"
                className={styles.stageControlBtn}
                onClick={() => {
                  setZoom('fit');
                  setPan({ x: 0, y: 0 });
                }}
                aria-label="Reset view to fit"
                title="Fit image & reset pan (0)"
              >
                Fit
              </button>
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
              title="Copy image to clipboard"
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
              title="Download the current image as a PNG"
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
                title="Open the exported PNG in a new tab"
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
