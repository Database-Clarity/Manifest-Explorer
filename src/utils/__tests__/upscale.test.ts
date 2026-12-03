import { afterEach, describe, expect, it, vi } from 'vitest';
import { upscaleAnime4k } from '../anime4k';
import * as generalUpscaleModule from '../upscale';
import {
  upscale,
  upscaleEasu,
  upscaleMitchell,
  upscaleNearest,
  type RgbaImage,
} from '../upscale';
import { upscalePerkSdf, upscalePerkSdfWithStatus } from '../perkVector';

type Pixel = [number, number, number, number];

function makeImage(
  width: number,
  height: number,
  fill: (x: number, y: number) => Pixel,
): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = fill(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { data, width, height };
}

const OPAQUE_WHITE: Pixel = [255, 255, 255, 255];
const OPAQUE_BLACK: Pixel = [0, 0, 0, 255];
const TRANSPARENT_BLACK: Pixel = [0, 0, 0, 0];

interface FakeWebgl {
  gl: WebGL2RenderingContext;
  readPixelsCalls: Array<{ format: number; type: number; pixels: ArrayBufferView }>;
}

let createdCanvas: HTMLCanvasElement | undefined;
const originalGetContext = HTMLCanvasElement.prototype.getContext;

function createFakeWebgl(
  extensions: string[] = ['EXT_color_buffer_half_float'],
  framebufferStatus = 0x8cd5,
): FakeWebgl {
  const readPixelsCalls: FakeWebgl['readPixelsCalls'] = [];
  let id = 0;
  const object = () => ({ id: id++ });
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TEXTURE_2D: 0x0de1,
    RGBA16F: 0x881a,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    HALF_FLOAT: 0x140b,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE2: 0x84c2,
    MAX_TEXTURE_SIZE: 0x0d33,
    getExtension: (name: string) => (extensions.includes(name) ? {} : null),
    getParameter: () => 8192,
    createShader: object,
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: () => true,
    getShaderInfoLog: () => null,
    deleteShader: vi.fn(),
    createProgram: object,
    attachShader: vi.fn(),
    bindAttribLocation: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: () => true,
    getProgramInfoLog: () => null,
    deleteProgram: vi.fn(),
    getUniformLocation: object,
    createTexture: object,
    bindTexture: vi.fn(),
    texImage2D: vi.fn(),
    texParameteri: vi.fn(),
    createFramebuffer: object,
    bindFramebuffer: vi.fn(),
    framebufferTexture2D: vi.fn(),
    checkFramebufferStatus: () => framebufferStatus,
    deleteFramebuffer: vi.fn(),
    deleteTexture: vi.fn(),
    createVertexArray: object,
    bindVertexArray: vi.fn(),
    createBuffer: object,
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    viewport: vi.fn(),
    useProgram: vi.fn(),
    activeTexture: vi.fn(),
    uniform1i: vi.fn(),
    uniform2f: vi.fn(),
    drawArrays: vi.fn(),
    readPixels: (
      _x: number,
      _y: number,
      _width: number,
      _height: number,
      format: number,
      type: number,
      pixels: ArrayBufferView,
    ) => {
      readPixelsCalls.push({ format, type, pixels });
      if (pixels instanceof Uint8Array) pixels.fill(128);
    },
  } as unknown as WebGL2RenderingContext;

  return { gl, readPixelsCalls };
}

function useFakeWebgl(...contexts: FakeWebgl[]): void {
  const pending = [...contexts];
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, contextId: string) {
    if (contextId !== 'webgl2') return null;
    createdCanvas = this;
    return pending.shift()?.gl ?? null;
  } as typeof HTMLCanvasElement.prototype.getContext;
}

afterEach(() => {
  createdCanvas?.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  createdCanvas = undefined;
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  vi.restoreAllMocks();
});

describe('upscale — exact output dimensions', () => {
  const source = makeImage(8, 6, () => OPAQUE_WHITE);

  const cases: ReadonlyArray<[string, (s: RgbaImage, w: number, h: number) => RgbaImage]> = [
    ['nearest', upscaleNearest],
    ['mitchell', upscaleMitchell],
    ['easu', upscaleEasu],
  ];

  for (const [label, fn] of cases) {
    it(`${label} produces the requested dimensions`, () => {
      const out = fn(source, 32, 24);
      expect(out.width).toBe(32);
      expect(out.height).toBe(24);
      expect(out.data.length).toBe(32 * 24 * 4);
    });

    it(`${label} produces the requested dimensions for non-integer zoom`, () => {
      const out = fn(source, 30, 22);
      expect(out.width).toBe(30);
      expect(out.height).toBe(22);
      expect(out.data.length).toBe(30 * 22 * 4);
    });
  }
});

describe('upscale — EASU 2× cascade', () => {
  it('produces exact dimensions at 4× (cascade path)', () => {
    const out = upscaleEasu(makeImage(16, 16, () => OPAQUE_WHITE), 64, 64);
    expect(out.width).toBe(64);
    expect(out.height).toBe(64);
    expect(out.data.length).toBe(64 * 64 * 4);
  });

  it('stays within a tight local source window on a sharp step edge', () => {
    const srcW = 16;
    const srcH = 16;
    const source = makeImage(srcW, srcH, (x) => (x < 8 ? OPAQUE_BLACK : OPAQUE_WHITE));
    const dstW = 64; // 4x — exercises the 2x cascade
    const dstH = 64;
    const out = upscaleEasu(source, dstW, dstH);

    for (let y = 0; y < dstH; y += 1) {
      for (let x = 0; x < dstW; x += 1) {
        // Source-space centre of this output pixel, matching EASU's own mapping.
        const sx = (x + 0.5) * (srcW / dstW) - 0.5;
        const sy = (y + 0.5) * (srcH / dstH) - 0.5;
        const fx = Math.floor(sx);
        const fy = Math.floor(sy);

        // The cascade's second pass reconstructs from the 2x intermediate, so
        // its effective neighbourhood is one extra source texel wider than a
        // single pass. A 4x4 window (fx-1..fx+2) still guarantees zero ringing.
        let min = 255;
        let max = 0;
        for (let j = -1; j <= 2; j += 1) {
          for (let i = -1; i <= 2; i += 1) {
            const cx = fx + i < 0 ? 0 : fx + i >= srcW ? srcW - 1 : fx + i;
            const cy = fy + j < 0 ? 0 : fy + j >= srcH ? srcH - 1 : fy + j;
            const v = source.data[(cy * srcW + cx) * 4] ?? 0;
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }

        const o = (y * dstW + x) * 4;
        for (let c = 0; c < 3; c += 1) {
          const value = out.data[o + c] ?? 0;
          expect(value).toBeGreaterThanOrEqual(min - 1);
          expect(value).toBeLessThanOrEqual(max + 1);
        }
      }
    }
  });
});

describe('upscale — premultiplied alpha preservation', () => {
  const cases: ReadonlyArray<[string, (s: RgbaImage, w: number, h: number) => RgbaImage]> = [
    ['easu', upscaleEasu],
    ['mitchell', upscaleMitchell],
    ['nearest', upscaleNearest],
  ];

  for (const [label, fn] of cases) {
    it(`${label} never bleeds transparent black into opaque white`, () => {
      // Left half transparent black, right half opaque white.
      const source = makeImage(16, 16, (x) => (x < 8 ? TRANSPARENT_BLACK : OPAQUE_WHITE));
      const out = fn(source, 32, 32);

      for (let i = 0; i < out.data.length; i += 4) {
        const a = out.data[i + 3] ?? 0;
        if (a < 128) continue;
        // Wherever the pixel is meaningfully opaque, it must still be white:
        // a straight-alpha filter would darken it to roughly the alpha value.
        expect(out.data[i] ?? 0).toBeGreaterThanOrEqual(235);
        expect(out.data[i + 1] ?? 0).toBeGreaterThanOrEqual(235);
        expect(out.data[i + 2] ?? 0).toBeGreaterThanOrEqual(235);
      }
    });
  }
});

describe('upscale — perk-sdf on a transparent monochrome PNG', () => {
  it('tightens the contour, keeps the interior white and leaves no dark fringe', () => {
    // A 16x16 white square glyph (rows/cols 4..11) on transparency.
    const source = makeImage(16, 16, (x, y) =>
      x >= 4 && x <= 11 && y >= 4 && y <= 11 ? OPAQUE_WHITE : TRANSPARENT_BLACK,
    );
    const out = upscalePerkSdf(source, 64, 64);

    // Interior (dead centre) is fully opaque white.
    const centre = (32 * 64 + 32) * 4;
    expect(out.data[centre + 3] ?? 0).toBeGreaterThanOrEqual(240);
    expect(out.data[centre] ?? 0).toBeGreaterThanOrEqual(235);

    // Outside the glyph is fully transparent.
    const corner = (2 * 64 + 2) * 4;
    expect(out.data[corner + 3] ?? 0).toBeLessThanOrEqual(12);

    // Zero dark fringe: wherever alpha is visible, the colour is still white.
    for (let i = 0; i < out.data.length; i += 4) {
      const a = out.data[i + 3] ?? 0;
      if (a < 16) continue;
      expect(out.data[i] ?? 0).toBeGreaterThanOrEqual(235);
      expect(out.data[i + 1] ?? 0).toBeGreaterThanOrEqual(235);
      expect(out.data[i + 2] ?? 0).toBeGreaterThanOrEqual(235);
    }
  });

  it('preserves a 1px-wide line without collapsing it', () => {
    // A single 1px vertical white line at x=8 on transparency.
    const source = makeImage(16, 16, (x) => (x === 8 ? OPAQUE_WHITE : TRANSPARENT_BLACK));
    const out = upscalePerkSdf(source, 64, 64);

    let maxAlpha = 0;
    for (let y = 0; y < 64; y += 1) {
      for (let x = 28; x <= 40; x += 1) {
        const a = out.data[(y * 64 + x) * 4 + 3] ?? 0;
        if (a > maxAlpha) maxAlpha = a;
      }
    }
    // The 1px stroke must survive contour fitting at near-full strength.
    expect(maxAlpha).toBeGreaterThanOrEqual(200);
  });

  it('fills to the frame when a transparent glyph is clipped at a corner', () => {
    const source = makeImage(16, 12, (x, y) =>
      x < 8 && y < 6 ? OPAQUE_WHITE : TRANSPARENT_BLACK,
    );
    const out = upscalePerkSdf(source, 192, 84);
    const alpha = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    expect(alpha(0, 0)).toBe(255);
    expect(alpha(0, 20)).toBe(255);
    expect(alpha(40, 0)).toBe(255);
    expect(alpha(0, 60)).toBe(0);
    expect(alpha(120, 0)).toBe(0);
  });

  it('extends solid foreground RGB through partly transparent contour pixels', () => {
    const tint: Pixel = [231, 47, 159, 255];
    const source = makeImage(12, 12, (x, y) => {
      if (x >= 4 && x <= 7 && y >= 3 && y <= 8) return tint;
      return x === 3 && y >= 3 && y <= 8 ? [0, 0, 0, 170] : TRANSPARENT_BLACK;
    });
    const out = upscalePerkSdf(source, 47, 43);
    const fringe: Pixel[] = [];
    for (let i = 0; i < out.data.length; i += 4) {
      const alpha = out.data[i + 3]!;
      if (alpha > 0 && alpha < 255) fringe.push([out.data[i]!, out.data[i + 1]!, out.data[i + 2]!, alpha]);
    }
    expect(fringe.length).toBeGreaterThan(10);
    expect(fringe.every(([r, g, b]) => r === tint[0] && g === tint[1] && b === tint[2])).toBe(true);
  });

  it('retains a faint hairline below the isoline alongside crisp vector contours', () => {
    const source = makeImage(32, 32, (x, y) => {
      if (y >= 6 && y <= 10 && x >= 5 && x <= 25) return OPAQUE_WHITE;
      if (y === 16 && x >= 5 && x <= 25) return [255, 255, 255, 110 - (x - 5) * 3];
      return TRANSPARENT_BLACK;
    });
    const out = upscalePerkSdf(source, 128, 128);
    const at = (x: number, y: number) => out.data[((y * 4 + 1) * 128 + x * 4 + 1) * 4 + 3]!;
    expect(at(12, 8)).toBe(255);
    expect(at(12, 13)).toBe(0);
    expect(at(12, 16)).toBeGreaterThan(60);
    expect(at(12, 16)).toBeLessThan(128);
  });

  it('fits a continuous faint diagonal from its sampled edge coverage', () => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let sample = 0; sample < 32; sample += 1) {
        const along = (x + (sample + 0.5) / 32) / scale;
        if (along < 3 || along > 29) continue;
        const center = (14.12 + 0.2 * along) * scale;
        const halfWidth = 0.24 * scale;
        area += Math.max(0, Math.min(y + 1, center + halfWidth) - Math.max(y, center - halfWidth));
      }
      return area * 184 / 32;
    };
    const source = makeImage(32, 32, (x, y) => {
      if (x >= 6 && x < 26 && y >= 3 && y < 9) return OPAQUE_WHITE;
      return [255, 255, 255, Math.round(coverage(x, y, 1))];
    });
    const result = upscalePerkSdf(source, 128, 128);
    let squaredError = 0, count = 0;
    for (let x = 32; x < 96; x += 1) {
      const center = Math.floor(14.12 * 4 + 0.2 * x);
      for (let y = center - 4; y <= center + 4; y += 1) {
        const actual = result.data[(y * result.width + x) * 4 + 3]!;
        squaredError += (actual - coverage(x, y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(squaredError / count)).toBeLessThan(24);
  });

  it('retains the faint continuation of a taper next to its traced body at asymmetric zoom', () => {
    const source = makeImage(24, 16, (x, y) => {
      if (y >= 4 && y <= 6 && x >= 3 && x <= 8) return OPAQUE_WHITE;
      if (y === 5 && x >= 9 && x <= 14) return [255, 255, 255, 110 - (x - 9) * 9];
      return TRANSPARENT_BLACK;
    });
    const out = upscalePerkSdf(source, 240, 48);
    const alpha = (x: number, y: number) => out.data[((y * 3 + 1) * 240 + x * 10 + 5) * 4 + 3]!;
    expect(alpha(5, 5)).toBe(255);
    expect(alpha(12, 5)).toBeGreaterThan(45);
    expect(alpha(12, 5)).toBeLessThan(128);
    expect(alpha(12, 8)).toBe(0);
  });

  it('preserves the sampled opacity of a small translucent accent', () => {
    const source = makeImage(24, 24, (x, y) => {
      if (x >= 3 && x <= 9 && y >= 5 && y <= 16) return OPAQUE_WHITE;
      if (x === 16 && y === 12) return [255, 255, 255, 190];
      return TRANSPARENT_BLACK;
    });
    const out = upscalePerkSdf(source, 96, 96);
    const dot = out.data[((12 * 4 + 1) * 96 + 16 * 4 + 1) * 4 + 3]!;
    expect(dot).toBeGreaterThan(150);
    expect(dot).toBeLessThanOrEqual(190);
    expect(out.data[((12 * 4 + 1) * 96 + 6 * 4 + 1) * 4 + 3]).toBe(255);
  });

  it('preserves rotation and mirror symmetry when a traced glyph has both', () => {
    const source = makeImage(23, 23, (x, y) => {
      const u = Math.abs(x - 11), v = Math.abs(y - 11);
      const alpha = Math.round(255 * Math.min(1, Math.max(0, 10.7 - u - v * 0.42, 10.7 - v - u * 0.42)));
      return [255, 255, 255, alpha];
    });
    const out = upscalePerkSdf(source, 101, 101);
    const alpha = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    for (let y = 0; y < out.height; y += 1) {
      for (let x = 0; x < out.width; x += 1) {
        expect(alpha(x, y)).toBe(alpha(100 - y, x));
        expect(alpha(x, y)).toBe(alpha(100 - x, y));
      }
    }
  });

  it('keeps an intentionally asymmetric accent on a symmetric body', () => {
    const source = makeImage(32, 32, (x, y) => {
      if (Math.hypot(x - 15.5, y - 15.5) < 9) return OPAQUE_WHITE;
      if (x === 3 && y === 11) return [255, 255, 255, 202];
      return TRANSPARENT_BLACK;
    });
    const out = upscalePerkSdf(source, 128, 128);
    const alpha = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    expect(alpha(13, 45)).toBeGreaterThan(150);
    expect(alpha(114, 45)).toBe(0);
  });

  it('finds an off-center mirror axis while keeping an unmatched accent', () => {
    const source = makeImage(32, 30, (x, y) => {
      if (x === 2 && y === 10) return [255, 255, 255, 202];
      const distance = Math.hypot(x - 13.5, y - 14);
      const bias = x === 20 && y === 8 ? 0.05 : 0;
      const alpha = Math.round(255 * Math.max(0, Math.min(1, 9.3 - distance - bias)));
      return [255, 255, 255, alpha];
    });
    const out = upscalePerkSdf(source, 128, 120);
    const alpha = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    for (let y = 16; y < 100; y += 1) {
      for (let x = 18; x < 56; x += 1) {
        expect(Math.abs(alpha(x, y) - alpha(111 - x, y))).toBeLessThanOrEqual(1);
      }
    }
    expect(alpha(9, 41)).toBeGreaterThan(150);
    expect(alpha(102, 41)).toBe(0);
  });

  it('fits mirrored sub-shapes consistently inside an asymmetric glyph', () => {
    const source = makeImage(48, 32, (x, y) => {
      if (x < 17 && y < 7) return OPAQUE_WHITE;
      const localX = x < 24 ? x - 4 : 43 - x;
      const localY = y - 11;
      if (localX < 0 || localX >= 14 || localY < 0 || localY >= 14) return TRANSPARENT_BLACK;
      const edge = Math.min(localY - localX * 0.32, 11.4 - localY - localX * 0.17, 11.2 - localX);
      return [255, 255, 255, Math.round(255 * Math.min(1, Math.max(0, edge + 0.5)))];
    });
    const out = upscalePerkSdf(source, 192, 128);
    let difference = 0;
    for (let y = 42; y < 101; y += 1) {
      for (let x = 10; x < 76; x += 1) {
        const a = out.data[(y * out.width + x) * 4 + 3]!;
        const b = out.data[(y * out.width + out.width - 1 - x) * 4 + 3]!;
        difference = Math.max(difference, Math.abs(a - b));
      }
    }
    expect(difference).toBeLessThanOrEqual(1);
  });

  it('retains a partial-alpha recess inside a solid silhouette', () => {
    const source = makeImage(24, 24, (x, y) => {
      if (x < 4 || x > 19 || y < 4 || y > 19) return TRANSPARENT_BLACK;
      return x === 12 && y === 12 ? [255, 255, 255, 115] : OPAQUE_WHITE;
    });
    const out = upscalePerkSdf(source, 96, 96);
    expect(out.data[(49 * 96 + 49) * 4 + 3]).toBeLessThan(150);
    expect(out.data[(41 * 96 + 49) * 4 + 3]).toBe(255);
  });

  it('keeps supported gray accents on their original side of half coverage', () => {
    const source = makeImage(24, 24, (x, y) => {
      if (x === 3 && y === 12) return [255, 255, 255, 109];
      if (x < 7 || x > 19 || y < 4 || y > 19) return TRANSPARENT_BLACK;
      return x === 12 && y === 12 ? [255, 255, 255, 149] : OPAQUE_WHITE;
    });
    const out = upscalePerkSdf(source, 120, 120);
    const alpha = (x: number) => out.data[(62 * out.width + x * 5 + 2) * 4 + 3]!;
    expect(alpha(3)).toBe(109);
    expect(alpha(12)).toBe(149);
  });

  it('preserves opposing narrow bands against their local backgrounds', () => {
    const source = makeImage(36, 28, (x, y) => {
      if (x < 4 || x > 31) return TRANSPARENT_BLACK;
      if (y === 7) return [255, 255, 255, 100];
      if (y === 19) return [255, 255, 255, 155];
      return y >= 15 && y <= 23 ? OPAQUE_WHITE : TRANSPARENT_BLACK;
    });
    const out = upscalePerkSdf(source, 180, 140);
    const alpha = (x: number, y: number) => out.data[((y * 5 + 2) * out.width + x * 5 + 2) * 4 + 3]!;
    for (let x = 7; x <= 28; x += 1) {
      expect(alpha(x, 7)).toBeCloseTo(100, 0);
      expect(alpha(x, 19)).toBeCloseTo(155, 0);
      expect(alpha(x, 6)).toBe(0);
      expect(alpha(x, 20)).toBe(255);
    }
  });

  it('keeps a smooth circular ring at consistent radius through diagonal turns', () => {
    const source = makeImage(32, 32, (x, y) => {
      const distance = Math.abs(Math.hypot(x - 15.5, y - 15.5) - 9);
      return [255, 255, 255, Math.round(255 * Math.min(1, Math.max(0, 1.7 - distance)))];
    });
    const out = upscalePerkSdf(source, 192, 192);
    const atRadius = (radius: number, angle: number) => {
      const x = Math.floor(96 + radius * 6 * Math.cos(angle));
      const y = Math.floor(96 + radius * 6 * Math.sin(angle));
      return out.data[(y * out.width + x) * 4 + 3]!;
    };
    for (let step = 0; step < 64; step += 1) {
      const angle = step * Math.PI / 32;
      expect(atRadius(9, angle)).toBeGreaterThan(235);
      expect(atRadius(7, angle)).toBeLessThan(80);
      expect(atRadius(11, angle)).toBeLessThan(80);
    }
  });

  it('fits neighboring round dots while keeping the gaps between them', () => {
    const circles = [[9.31, 13.36], [14.21, 13.41], [19.11, 13.46], [24.01, 13.51]] as const;
    const coverage = (x: number, y: number, scale: number) => {
      let sum = 0;
      for (let sample = 0; sample < 48; sample += 1) {
        const position = (y + (sample + 0.5) / 48) / scale;
        for (const [centerX, centerY] of circles) {
          const half = Math.sqrt(Math.max(0, 2.11 ** 2 - (position - centerY) ** 2));
          sum += Math.max(0, Math.min(x + 1, (centerX + half) * scale) - Math.max(x, (centerX - half) * scale));
        }
      }
      return sum / 48;
    };
    const source = makeImage(34, 26, (x, y) => [255, 255, 255, Math.round(255 * coverage(x, y, 1))]);
    const out = upscalePerkSdf(source, 136, 104);
    let error = 0, count = 0;
    for (let y = 42; y < 65; y += 1) {
      for (let x = 27; x < 108; x += 1) {
        error += (out.data[(y * 136 + x) * 4 + 3]! - 255 * coverage(x, y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(4.5);
  });

  it.each([false, true])('fits a diamond through its vertices and split markers (markers %s)', (markers) => {
    const coverage = (x: number, y: number, scale: number) => {
      const interval = (lo: number, hi: number) => Math.max(0, Math.min(x + 1, hi * scale) - Math.max(x, lo * scale));
      let sum = 0;
      for (let sample = 0; sample < 64; sample += 1) {
        const position = (y + (sample + 0.5) / 64) / scale;
        const distance = Math.abs(position - 24);
        sum += interval(24 - 19.18 + distance, 24 + 19.18 - distance)
          - interval(24 - 17.82 + distance, 24 + 17.82 - distance);
        if (markers && position >= 11.18 && position < 17.87) {
          sum += interval(11.22, Math.min(17.71, 48 - position - 20.29))
            + interval(Math.max(11.22, 48 - position - 16.28), 17.71);
        }
      }
      return sum / 64;
    };
    const source = makeImage(48, 48, (x, y) => {
      const inside = x >= 21 && x < 27 && y >= 21 && y < 27;
      return [255, 255, 255, Math.round(255 * Math.max(coverage(x, y, 1), Number(inside)))];
    });
    const out = upscalePerkSdf(source, 192, 192);
    let error = 0, count = 0;
    for (let y = 12; y < 180; y += 1) {
      for (let x = 12; x < 180; x += 1) {
        if (Math.abs(Math.abs(x + 0.5 - 96) + Math.abs(y + 0.5 - 96) - 76) > 8) continue;
        error += (out.data[(y * 192 + x) * 4 + 3]! - 255 * coverage(x, y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(4.5);
  });

  it('keeps a thin circular band continuous across the crown above joined interior shapes', () => {
    const coverage = (x: number, y: number, scale: number) => {
      const overlap = (lo: number, hi: number) => Math.max(0, Math.min(y + 1, hi * scale) - Math.max(y, lo * scale));
      let sum = 0;
      for (let sample = 0; sample < 32; sample += 1) {
        const dx = (x + (sample + 0.5) / 32) / scale - 22;
        if (Math.abs(dx) >= 16) continue;
        const outer = Math.sqrt(16 ** 2 - dx ** 2);
        const inner = Math.sqrt(Math.max(0, 14.8 ** 2 - dx ** 2));
        sum += overlap(22 - outer, 22 + outer) - overlap(21.35 - inner, Math.min(33.75, 21.35 + inner));
      }
      return sum / 32;
    };
    const source = makeImage(44, 44, (x, y) => [255, 255, 255, Math.round(255 * coverage(x, y, 1))]);
    const out = upscalePerkSdf(source, 176, 176);
    let error = 0, count = 0;
    for (let y = 22; y < 35; y += 1) {
      for (let x = 62; x < 114; x += 1) {
        error += (out.data[(y * 176 + x) * 4 + 3]! - 255 * coverage(x, y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(5);
  });

  it('fits closely spaced concentric rings using all four boundaries', () => {
    const centerX = 22.34, centerY = 21.57, radii = [17.2, 16.1, 15.08, 14.03];
    const coverage = (x: number, y: number, scale: number) => {
      let sum = 0;
      for (let row = 0; row < 24; row += 1) {
        const dy = (y + (row + 0.5) / 24) / scale - centerY;
        for (const [i, radius] of radii.entries()) {
          if (Math.abs(dy) >= radius) continue;
          const span = Math.sqrt(radius ** 2 - dy ** 2);
          const width = Math.max(0, Math.min(x + 1, (centerX + span) * scale) - Math.max(x, (centerX - span) * scale));
          sum += i % 2 ? -width : width;
        }
      }
      return sum / 24;
    };
    const source = makeImage(44, 44, (x, y) => [255, 255, 255, Math.round(coverage(x, y, 1) * 255)]);
    const out = upscalePerkSdf(source, 176, 176);
    let squaredError = 0, count = 0;
    for (let y = 0; y < 176; y += 1) {
      for (let x = 0; x < 176; x += 1) {
        const r = Math.hypot((x + 0.5) / 4 - centerX, (y + 0.5) / 4 - centerY);
        if (r < 13.6 || r > 17.6) continue;
        squaredError += (out.data[(y * out.width + x) * 4 + 3]! - 255 * coverage(x, y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(squaredError / count)).toBeLessThan(5);
  });

  it('keeps partially covered punctures open at even zoom factors', () => {
    const source = makeImage(36, 24, (x, y) => {
      if (x < 3 || x > 32 || y < 3 || y > 20) return TRANSPARENT_BLACK;
      return y === 11 && (x === 10 || x === 25) ? [255, 255, 255, 105] : OPAQUE_WHITE;
    });
    const out = upscalePerkSdf(source, 144, 96);
    const center = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    for (const x of [10 * 4, 25 * 4]) {
      for (const dx of [1, 2]) {
        for (const dy of [1, 2]) expect(center(x + dx, 44 + dy)).toBeLessThan(128);
      }
      expect(center(x + 6, 46)).toBe(255);
    }
  });

  it.each(['dot', 'hole'] as const)('retains the native area of an isolated %s at 2×', (kind) => {
    const source = makeImage(20, 20, (x, y) => {
      if (x === 10 && y === 12) return [255, 255, 255, kind === 'dot' ? 173 : 82];
      const solid = kind === 'dot'
        ? x >= 5 && x < 14 && y >= 4 && y < 8
        : x >= 4 && x < 16 && y >= 4 && y < 16;
      return solid ? OPAQUE_WHITE : TRANSPARENT_BLACK;
    });
    const out = upscalePerkSdf(source, 40, 40);
    const phase = (x: number, y: number) => {
      const alpha = out.data[(y * out.width + x) * 4 + 3]!;
      return kind === 'dot' ? alpha : 255 - alpha;
    };
    const measured = (phase(20, 24) + phase(21, 24) + phase(20, 25) + phase(21, 25)) / 4;
    expect(measured).toBeGreaterThan(165);
    expect(measured).toBeLessThanOrEqual(173);
  });

  it.each(['dot', 'hole'] as const)('fits a small circular %s without faceting its edge', (kind) => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let j = 0; j < 24; j += 1) {
        const dy = (y + (j + 0.5) / 24) / scale - 10.81;
        const chord = Math.sqrt(Math.max(0, 1.23 ** 2 - dy ** 2));
        area += Math.max(0, Math.min(x + 1, (12.28 + chord) * scale) - Math.max(x, (12.28 - chord) * scale));
      }
      return area / 24;
    };
    const source = makeImage(26, 26, (x, y) => {
      const phase = coverage(x, y, 1);
      const inside = x >= 3 && x < 23 && y >= 3 && y < 23;
      return [255, 255, 255, Math.round(255 * (kind === 'dot' ? phase : Number(inside) - phase))];
    });
    const out = upscalePerkSdf(source, 104, 104);
    let error = 0, samples = 0;
    for (let y = 34; y < 52; y += 1) {
      for (let x = 42; x < 57; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const phase = kind === 'dot' ? alpha : 255 - alpha;
        error += (phase - coverage(x, y, 4) * 255) ** 2;
        samples += 1;
      }
    }
    expect(Math.sqrt(error / samples)).toBeLessThan(3);
  });

  it.each(['rail', 'slot'] as const)('keeps the flat ends of an isolated subpixel %s', (kind) => {
    const overlap = (start: number, end: number, low: number, high: number) =>
      Math.max(0, Math.min(end, high) - Math.max(start, low));
    const coverage = (x: number, y: number, scale: number) =>
      overlap(x, x + 1, 7.25 * scale, 17.5 * scale) * overlap(y, y + 1, 9.25 * scale, 10.5 * scale);
    const source = makeImage(26, 20, (x, y) => {
      const value = coverage(x, y, 1);
      const inside = x >= 3 && x < 23 && y >= 3 && y < 17;
      const alpha = kind === 'rail' ? value : Number(inside) - value;
      return [255, 255, 255, Math.round(alpha * 255)];
    });
    const out = upscalePerkSdf(source, 104, 80);
    for (let y = 36; y < 43; y += 1) {
      for (let x = 28; x < 71; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const phase = kind === 'rail' ? alpha : 255 - alpha;
        expect(Math.abs(phase - coverage(x, y, 4) * 255), `${kind} at (${x}, ${y})`).toBeLessThan(6);
      }
    }
  });

  it('keeps a one-texel slot open through both antialiased edges of a bar', () => {
    const interval = (index: number, lo: number, hi: number) => Math.max(0, Math.min(index + 1, hi) - Math.max(index, lo));
    const coverage = (x: number, y: number, scale: number) => interval(y, 6.36 * scale, 19.65 * scale)
      * (interval(x, 4 * scale, 21 * scale) - interval(x, 12.2 * scale, 12.8 * scale));
    const source = makeImage(26, 24, (x, y) => [255, 255, 255, Math.round(255 * coverage(x, y, 1))]);
    const out = upscalePerkSdf(source, 104, 96);
    let error = 0, count = 0;
    for (let y = 24; y < 80; y += 1) {
      for (let x = 48; x < 52; x += 1) {
        error += (out.data[(y * out.width + x) * 4 + 3]! - coverage(x, y, 4) * 255) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(4);
  });

  it('keeps two lightly filtered slanted slots separate through a long run', () => {
    const slit = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 32; i += 1) {
        const center = 8.31 * scale + 0.257 * (x + (i + 0.5) / 32);
        for (const offset of [0, 2.7]) {
          const midpoint = center + offset * scale;
          area += Math.max(0, Math.min(y + 1, midpoint + 0.35 * scale) - Math.max(y, midpoint - 0.35 * scale));
        }
      }
      return area / 32;
    };
    const source = makeImage(42, 29, (x, y) => {
      if (x < 2 || x >= 40 || y < 3 || y >= 26) return [255, 255, 255, 0];
      const filtered = 0.88 * slit(x, y, 1) + 0.06 * (slit(x, y - 1, 1) + slit(x, y + 1, 1));
      return [255, 255, 255, Math.round((1 - filtered) * 255)];
    });
    const out = upscalePerkSdf(source, 168, 116);
    let squaredError = 0, count = 0;
    for (let x = 30; x < 140; x += 1) {
      const midpoint = 8.31 * 4 + 0.257 * (x + 0.5);
      for (const offset of [0, 10.8]) {
        const alpha = out.data[(Math.floor(midpoint + offset) * out.width + x) * 4 + 3]!;
        expect(alpha).toBeLessThan(128);
      }
      expect(out.data[(Math.floor(midpoint + 5.4) * out.width + x) * 4 + 3]!).toBeGreaterThan(230);
      const yStart = Math.floor(8.31 * 4 + 0.257 * x) - 4;
      for (let y = yStart; y < yStart + 20; y += 1) {
        const deficit = 255 - out.data[(y * out.width + x) * 4 + 3]!;
        squaredError += (deficit - slit(x, y, 4) * 255) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(squaredError / count)).toBeLessThan(30);
  });

  it('recovers the visible part of a taper clipped at the frame edge', () => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 48; i += 1) {
        const u = (x + (i + 0.5) / 48) / scale;
        if (u >= 14) continue;
        const center = 9.42 + 0.052 * (u + 0.31);
        const half = 0.097 * (u + 0.31);
        area += Math.max(0, Math.min(y + 1, (center + half) * scale) - Math.max(y, (center - half) * scale));
      }
      return area / 48;
    };
    const source = makeImage(24, 20, (x, y) => [255, 255, 255, Math.round(coverage(x, y, 1) * 255)]);
    const out = upscalePerkSdf(source, 96, 80);
    let squaredError = 0, count = 0;
    for (let y = 33; y < 44; y += 1) {
      for (let x = 0; x < 25; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        squaredError += (alpha - coverage(x, y, 4) * 255) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(squaredError / count)).toBeLessThan(10);
  });

  it('fits a curved silhouette within the first source row', () => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 48; i += 1) {
        const u = (x + (i + 0.5) / 48) / scale;
        if (u < 4 || u >= 28) continue;
        const top = 0.41 + 0.0038 * (u - 16.17) ** 2;
        area += Math.max(0, Math.min(y + 1, 13.2 * scale) - Math.max(y, top * scale));
      }
      return area / 48;
    };
    const source = makeImage(32, 20, (x, y) => [255, 255, 255, Math.round(coverage(x, y, 1) * 255)]);
    const out = upscalePerkSdf(source, 128, 80);
    for (let y = 0; y < 7; y += 1) {
      for (let x = 38; x < 92; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        expect(Math.abs(alpha - coverage(x, y, 4) * 255)).toBeLessThan(7);
      }
    }
  });

  it('preserves the gaps between straight strokes as they converge', () => {
    const slopes = [0.73, 0.46, 0.19, -0.19, -0.46, -0.73];
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let j = 0; j < 48; j += 1) {
        const u = (y + (j + 0.5) / 48) / scale;
        if (u < 9.25 || u >= 29.4) continue;
        let end = x;
        for (const slope of slopes) {
          const center = (17.14 + slope * (u - 29.4)) * scale;
          const lo = Math.max(x, center - 0.78 * scale);
          const hi = Math.min(x + 1, center + 0.78 * scale);
          if (hi <= lo) continue;
          area += Math.max(0, hi - Math.max(lo, end));
          end = Math.max(end, hi);
        }
      }
      return area / 48;
    };
    const source = makeImage(36, 36, (x, y) => [255, 255, 255, Math.round(coverage(x, y, 1) * 255)]);
    const out = upscalePerkSdf(source, 144, 144);
    let squaredError = 0, count = 0;
    for (let y = 88; y < 114; y += 1) {
      for (let x = 45; x < 95; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        squaredError += (alpha - coverage(x, y, 4) * 255) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(squaredError / count)).toBeLessThan(7);
  });

  it('fits a short pointed cutout next to a broad dark region', () => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 48; i += 1) {
        const u = (x + (i + 0.5) / 48) / scale;
        const offset = u - 7.18;
        if (offset < 0 || u >= 21) continue;
        const low = u < 13 ? 11.43 - 0.02 * offset : 8;
        const high = u < 13 ? 11.43 + 0.37 * offset : 16;
        area += Math.max(0, Math.min(y + 1, high * scale) - Math.max(y, low * scale));
      }
      return area / 48;
    };
    const source = makeImage(28, 24, (x, y) => {
      const solid = x >= 3 && x < 25 && y >= 3 && y < 21;
      return [255, 255, 255, solid ? Math.round((1 - coverage(x, y, 1)) * 255) : 0];
    });
    const out = upscalePerkSdf(source, 112, 96);
    let squaredError = 0, count = 0;
    for (let y = 43; y < 55; y += 1) {
      for (let x = 27; x < 45; x += 1) {
        const deficit = 255 - out.data[(y * out.width + x) * 4 + 3]!;
        squaredError += (deficit - coverage(x, y, 4) * 255) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(squaredError / count)).toBeLessThan(8);
  });

  it('keeps a curved stroke continuous as it tapers below one texel', () => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 48; i += 1) {
        const u = (x + (i + 0.5) / 48) / scale;
        if (u < 5 || u >= 27) continue;
        const center = 4.34 + 0.024 * (u - 26) ** 2;
        const half = (0.97 - 0.036 * (u - 5)) / 2;
        area += Math.max(0, Math.min(y + 1, (center + half) * scale) - Math.max(y, (center - half) * scale));
      }
      return area / 48;
    };
    const source = makeImage(32, 24, (x, y) => {
      const solid = x >= 7 && x < 25 && y >= 16 && y < 21;
      return [255, 255, 255, solid ? 255 : Math.round(coverage(x, y, 1) * 255)];
    });
    const out = upscalePerkSdf(source, 128, 96);
    let squaredError = 0, count = 0;
    for (let x = 52; x < 104; x += 1) {
      const center = Math.floor(4 * (4.34 + 0.024 * ((x + 0.5) / 4 - 26) ** 2));
      for (let y = center - 3; y <= center + 3; y += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        squaredError += (alpha - coverage(x, y, 4) * 255) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(squaredError / count)).toBeLessThan(16);
  });

  it.each([
    { circleY: 8.4, radius: 4, barY: 12.66 },
    { circleY: 2.22, radius: 10, barY: 12.28 },
  ])('retains the gap between a rounded shape and a straight edge at $barY', ({ circleY, radius, barY }) => {
    const coverage = (x: number, y: number, scale: number) => {
      const overlap = (start: number, end: number) => Math.max(0, Math.min(y + 1, end) - Math.max(y, start));
      let circle = 0;
      for (let i = 0; i < 48; i += 1) {
        const dx = (x + (i + 0.5) / 48) / scale - 15.1;
        const halfHeight = Math.sqrt(Math.max(0, radius * radius - dx * dx));
        circle += overlap((circleY - halfHeight) * scale, (circleY + halfHeight) * scale);
      }
      const bar = x >= 4 * scale && x < 26 * scale ? overlap(barY * scale, 19 * scale) : 0;
      return circle / 48 + bar;
    };
    const source = makeImage(30, 23, (x, y) => [255, 255, 255, Math.round(255 * coverage(x, y, 1))]);
    const out = upscalePerkSdf(source, 120, 92);
    let squaredError = 0, count = 0;
    for (let y = 48; y < 52; y += 1) {
      for (let x = 42; x < 79; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        squaredError += (alpha - coverage(x, y, 4) * 255) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(squaredError / count)).toBeLessThan(12);
  });

  it.each(['rail', 'slot'] as const)('resolves both edges of a split subpixel %s with slanted ends', (kind) => {
    const coverage = (x: number, y: number, scale: number) => {
      const left = Math.max(x, 11.65 * scale), right = Math.min(x + 1, 12.29 * scale);
      if (right <= left) return 0;
      const offset = (left + right) / (2 * scale) - 12;
      const top = (6.35 + 0.6 * offset) * scale, bottom = (17.72 - 0.45 * offset) * scale;
      return (right - left) * Math.max(0, Math.min(y + 1, bottom) - Math.max(y, top));
    };
    const source = makeImage(26, 24, (x, y) => {
      const inside = x >= 3 && x < 23 && y >= 3 && y < 21;
      const phase = coverage(x, y, 1);
      const alpha = kind === 'rail' ? Math.max(phase, Number(x >= 4 && x < 8 && inside)) : Number(inside) - phase;
      return [255, 255, 255, Math.round(alpha * 255)];
    });
    const out = upscalePerkSdf(source, 104, 96);
    let error = 0, count = 0;
    for (let y = 24; y < 72; y += 1) {
      for (let x = 43; x < 53; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const phase = kind === 'rail' ? alpha : 255 - alpha;
        error += (phase - coverage(x, y, 4) * 255) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(3);
  });

  it.each(['stroke', 'channel'] as const)('joins a slanted %s to a straight bar without a rounded shoulder', (kind) => {
    const coverage = (x: number, y: number, scale: number) => {
      let sum = 0;
      for (let sample = 0; sample < 64; sample += 1) {
        const along = (y + (sample + 0.5) / 64) / scale;
        if (along < 11.25 || along >= 24) continue;
        const offset = along - 13.5;
        const center = 14.12 + 0.37 * offset, half = 1.12 - 0.06 * offset;
        const left = along < 13.5625 ? 4 : center - half;
        const right = along < 13.5625 ? 27 : center + half;
        sum += Math.max(0, Math.min(x + 1, right * scale) - Math.max(x, left * scale));
      }
      return sum / 64;
    };
    const source = makeImage(32, 32, (x, y) => {
      const inside = x >= 2 && x < 30 && y >= 3 && y < 29;
      const area = coverage(x, y, 1);
      return [255, 255, 255, Math.round(255 * (kind === 'stroke' ? area : Number(inside) - area))];
    });
    const out = upscalePerkSdf(source, 128, 128);
    let error = 0, count = 0;
    for (let y = 52; y < 60; y += 1) {
      for (let x = 48; x < 68; x += 1) {
        const alpha = out.data[(y * 128 + x) * 4 + 3]!;
        const phase = kind === 'stroke' ? alpha : 255 - alpha;
        error += (phase - 255 * coverage(x, y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(2.5);
  });

  it('recovers a long taper whose first samples fit inside one source texel', () => {
    const coverage = (x: number, y: number, scale: number) => {
      let sum = 0;
      for (let sample = 0; sample < 32; sample += 1) {
        const position = (y + (sample + 0.5) / 32) / scale;
        if (position < 5.48 || position >= 20) continue;
        const offset = position - 5.48;
        const center = 12.31 + 0.01 * offset, half = 0.11 * offset;
        sum += Math.max(0, Math.min(x + 1, (center + half) * scale) - Math.max(x, (center - half) * scale));
      }
      return sum / 32;
    };
    const source = makeImage(32, 32, (x, y) => {
      const inside = x > 4 && x < 8 && y > 6 && y < 24;
      return [255, 255, 255, Math.round(255 * Math.max(coverage(x, y, 1), Number(inside)))];
    });
    const out = upscalePerkSdf(source, 128, 128);
    let error = 0, count = 0;
    for (let y = 20; y < 48; y += 1) {
      for (let x = 46; x < 57; x += 1) {
        error += (out.data[(y * 128 + x) * 4 + 3]! - 255 * coverage(x, y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(2);
  });

  it.each([false, true])('reconstructs a curved subpixel band from neighboring sections (faint %s)', (faint) => {
    const coverage = (x: number, y: number, scale: number) => {
      let sum = 0;
      for (let sample = 0; sample < 32; sample += 1) {
        const position = (y + (sample + 0.5) / 32) / scale;
        if (position < (faint ? 7 : 5) || position >= 26) continue;
        const offset = position - 14.5;
        const center = faint ? 12.82 + 0.085 * offset + 0.005 * offset ** 2
          : 12.76 + 0.085 * offset + 0.01 * offset ** 2;
        const half = faint ? 0.10 + 0.012 * offset : 0.185 + 0.003 * offset ** 2;
        sum += Math.max(0, Math.min(x + 1, (center + half) * scale) - Math.max(x, (center - half) * scale));
      }
      return sum / 32;
    };
    const source = makeImage(32, 32, (x, y) => {
      const inside = x > 4 && x < 8 && y > 6 && y < 24;
      const alpha = Math.max(coverage(x, y, 1), Number(inside));
      return [255, 255, 255, Math.round(alpha * 255)];
    });
    const out = upscalePerkSdf(source, 128, 128);
    let error = 0, count = 0;
    for (let y = 40; y < (faint ? 82 : 74); y += 1) {
      for (let x = 46; x < 57; x += 1) {
        error += (out.data[(y * out.width + x) * 4 + 3]! - 255 * coverage(x, y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(faint ? 38 : 45);
  });

  it.each(['outer', 'inner'] as const)('keeps a subpixel right angle at an %s corner', (kind) => {
    const overlap = (i: number, min: number, max: number) => Math.max(0, Math.min(i + 1, max) - Math.max(i, min));
    const coverage = (x: number, y: number, scale: number) =>
      overlap(x, 8.25 * scale, 17.75 * scale) * overlap(y, 7.5 * scale, 15.25 * scale);
    const source = makeImage(26, 24, (x, y) => {
      const alpha = coverage(x, y, 1);
      const inside = x >= 3 && x < 23 && y >= 3 && y < 21;
      return [255, 255, 255, Math.round(255 * (kind === 'outer' ? alpha : Number(inside) - alpha))];
    });
    const out = upscalePerkSdf(source, 104, 96);
    for (let y = 27; y < 34; y += 1) {
      for (let x = 30; x < 38; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const phase = kind === 'outer' ? alpha : 255 - alpha;
        expect(Math.abs(phase - coverage(x, y, 4) * 255), `${kind} at (${x}, ${y})`).toBeLessThan(6);
      }
    }
  });

  it.each([
    { kind: 'strokes', junction: 'crossing' }, { kind: 'channels', junction: 'crossing' },
    { kind: 'strokes', junction: 'T' }, { kind: 'channels', junction: 'T' },
  ])('keeps $kind from swelling at a $junction junction', ({ kind, junction }) => {
    const overlap = (i: number, a: number, b: number) => Math.max(0, Math.min(i + 1, b) - Math.max(i, a));
    const coverage = (x: number, y: number, scale: number) => {
      const vertical = overlap(x, 10.22 * scale, 11.28 * scale) * overlap(y, (junction === 'T' ? 10.25 : 5) * scale, 17 * scale);
      const horizontal = overlap(y, 9.39 * scale, 10.25 * scale) * overlap(x, 5 * scale, 18 * scale);
      return vertical + horizontal - (junction === 'crossing' ? vertical * horizontal : 0);
    };
    const source = makeImage(24, 24, (x, y) => {
      const cross = coverage(x, y, 1);
      const inside = x >= 3 && x < 21 && y >= 3 && y < 21;
      return [255, 255, 255, Math.round(255 * (kind === 'strokes' ? cross : Number(inside) - cross))];
    });
    const out = upscalePerkSdf(source, 96, 96);
    for (let y = 32; y < 44; y += 1) {
      for (let x = 36; x < 48; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const phase = kind === 'strokes' ? alpha : 255 - alpha;
        expect(Math.abs(phase - 255 * coverage(x, y, 4)), `${kind} at (${x}, ${y})`).toBeLessThan(6);
      }
    }
  });

  it.each([
    { slope: 0, bend: 0 }, { slope: 0.14, bend: 0 }, { slope: 0.4, bend: 0 },
    { slope: 0.94, bend: 0 }, { slope: -1.07, bend: 0 }, { slope: 0.11, bend: 0.05 },
  ])('reconstructs local edge coverage at slope $slope and bend $bend', ({ slope, bend }) => {
    const offset = slope < 0 ? 53.15 : 19.15;
    const position = (y: number) => offset + slope * y + bend * (y - 30) ** 2;
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let row = 0; row < 32; row += 1) {
        const edge = position((y + (row + 0.5) / 32) / scale) * scale;
        area += Math.max(0, Math.min(1, edge - x));
      }
      return area * 255 / 32;
    };
    const source = makeImage(64, 64, (x, y) => [255, 255, 255, Math.round(coverage(x, y, 1))]);
    const out = upscalePerkSdf(source, 256, 256);
    let squaredError = 0, samples = 0;
    const start = bend ? 104 : 32, end = bend ? 132 : Math.abs(slope) > 0.7 ? 160 : 224;
    for (let y = start; y < end; y += 1) {
      const center = Math.floor(position(y / 4) * 4);
      for (let x = center - 3; x <= center + 3; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        squaredError += (alpha - coverage(x, y, 4)) ** 2;
        samples += 1;
      }
    }
    expect(Math.sqrt(squaredError / samples)).toBeLessThan(4);
  });

  it.each(['outline', 'cutout'] as const)('fits both rectangles of an axis-aligned frame %s', (kind) => {
    const coverage = (x: number, y: number, scale: number) => {
      const overlap = (pixel: number, lo: number, hi: number) =>
        Math.max(0, Math.min(pixel + 1, hi * scale) - Math.max(pixel, lo * scale));
      return overlap(x, 10.28, 22.54) * overlap(y, 9.67, 21.15)
        - overlap(x, 11.53, 21.18) * overlap(y, 10.82, 19.84);
    };
    const source = makeImage(32, 32, (x, y) => {
      if (x < 4 || x >= 28 || y < 4 || y >= 28) return TRANSPARENT_BLACK;
      const alpha = coverage(x, y, 1);
      return [255, 255, 255, Math.round((kind === 'outline' ? alpha : 1 - alpha) * 255)];
    });
    const out = upscalePerkSdf(source, 128, 128);
    for (let y = 36; y < 88; y += 1) {
      for (let x = 38; x < 94; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const phase = kind === 'outline' ? alpha : 255 - alpha;
        expect(Math.abs(phase - coverage(x, y, 4) * 255)).toBeLessThan(5);
      }
    }
  });

  it('recovers a coherent edge when a few sections spread the same coverage across two texels', () => {
    const source = makeImage(32, 32, (x, y) => {
      if (x < 5 || x > 17 || y < 4 || y >= 28) return TRANSPARENT_BLACK;
      const noisy = y % 3 === 0;
      const alpha = x < 16 ? 255 : x === 16 ? (noisy ? 222 : 255) : (noisy ? 122 : 89);
      return [255, 255, 255, alpha];
    });
    const out = upscalePerkSdf(source, 128, 128);
    for (let y = 48; y < 52; y += 1) {
      const alpha = (x: number) => out.data[(y * out.width + x) * 4 + 3]!;
      expect(alpha(67)).toBe(255);
      expect(alpha(68)).toBe(255);
      expect(alpha(69)).toBeGreaterThan(90);
      expect(alpha(70)).toBe(0);
    }
  });

  it.each([
    { kind: 'stroke' },
    { kind: 'cutout' },
  ])('fits a short exposed edge along a $kind junction', ({ kind }) => {
    const coverage = (x: number, y: number, scale: number) => {
      let mass = 0;
      for (let i = 0; i < 32; i += 1) {
        const along = (y + (i + 0.5) / 32) / scale;
        const edge = along < 13 ? 22 : along < 16 ? 17.63 + 0.36 * (along - 14.5) : 21;
        mass += Math.max(0, Math.min(1, edge * scale - x));
      }
      return mass * 255 / 32;
    };
    const source = makeImage(32, 32, (x, y) => {
      if (x < 3 || x >= 29 || y < 3 || y >= 29) return TRANSPARENT_BLACK;
      const alpha = coverage(x, y, 1);
      return [255, 255, 255, Math.round(kind === 'stroke' ? alpha : 255 - alpha)];
    });
    const out = upscalePerkSdf(source, 128, 128);
    for (let y = 56; y < 60; y += 1) {
      for (let x = 67; x < 74; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        expect(Math.abs((kind === 'stroke' ? alpha : 255 - alpha) - coverage(x, y, 4))).toBeLessThan(5);
      }
    }
  });

  it.each([
    { kind: 'stroke', intercept: 5.37, halfWidth: 0.495, slope: 0.37, bend: 0, taper: 0, rmsLimit: 8 },
    { kind: 'gap', intercept: 5.37, halfWidth: 0.495, slope: 0.37, bend: 0, taper: 0, rmsLimit: 8 },
    { kind: 'diagonal stroke', intercept: 0.37, halfWidth: 0.495, slope: 1, bend: 0, taper: 0, rmsLimit: 7 },
    { kind: 'diagonal gap', intercept: 0.37, halfWidth: 0.495, slope: 1, bend: 0, taper: 0, rmsLimit: 7 },
    { kind: 'curved stroke', intercept: 11.05, halfWidth: 0.52, slope: 0.27, bend: 0.03, taper: 0.017, rmsLimit: 13 },
    { kind: 'curved gap', intercept: 11.05, halfWidth: 0.52, slope: 0.27, bend: 0.03, taper: 0.017, rmsLimit: 13 },
    { kind: 'texel-boundary tapered stroke', intercept: 12, halfWidth: 0.37, slope: 0, bend: 0, taper: 0.014, rmsLimit: 2 },
    { kind: 'texel-boundary tapered gap', intercept: 12, halfWidth: 0.37, slope: 0, bend: 0, taper: 0.014, rmsLimit: 2 },
    { kind: 'variable-width stroke', intercept: 10.24, halfWidth: 0.54, slope: 0.21, bend: 0, taper: 0, rmsLimit: 4 },
    { kind: 'variable-width gap', intercept: 10.24, halfWidth: 0.54, slope: 0.21, bend: 0, taper: 0, rmsLimit: 4 },
  ])('fits both edges of a narrow $kind', ({ kind, intercept, halfWidth, slope, bend, taper, rmsLimit }) => {
    const gap = kind.endsWith('gap');
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 32; i += 1) {
        const u = (x + (i + 0.5) / 32) / scale;
        const center = (intercept + slope * u + bend * (u - 16) ** 2) * scale;
        const variation = kind.startsWith('variable') ? 0.13 * Math.sin((u - 16) * 0.69) : 0;
        const half = (halfWidth + taper * (u - 16) + variation) * scale;
        area += Math.max(0, Math.min(y + 1, center + half) - Math.max(y, center - half));
      }
      return area / 32;
    };
    const source = makeImage(32, 32, (x, y) => {
      const inside = x > 0 && x < 31 && y > 0 && y < 31;
      const alpha = inside ? (gap ? 1 - coverage(x, y, 1) : coverage(x, y, 1)) : 0;
      return [255, 255, 255, Math.round(alpha * 255)];
    });
    const out = upscalePerkSdf(source, 128, 128);
    let squaredError = 0;
    // Stay far enough inside the image for the full cross-section support
    // around the feature, including the shifted diagonal samples.
    for (let y = 20; y < 108; y += 1) {
      for (let x = 20; x < 108; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const phase = gap ? 255 - alpha : alpha;
        squaredError += (phase - coverage(x, y, 4) * 255) ** 2;
      }
    }
    expect(Math.sqrt(squaredError / 88 ** 2)).toBeLessThan(rmsLimit);
  });

  it('fits the middle of a compact diagonal stroke from three matching slices', () => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 48; i += 1) {
        const along = (x + (i + 0.5) / 48) / scale;
        if (along < 9.1 || along > 13.8) continue;
        const center = (9.4 + along - 11) * scale;
        const halfWidth = 0.52 * scale;
        area += Math.max(0, Math.min(y + 1, center + halfWidth) - Math.max(y, center - halfWidth));
      }
      return area * 255 / 48;
    };
    const source = makeImage(26, 26, (x, y) => [255, 255, 255, Math.round(coverage(x, y, 1))]);
    const out = upscalePerkSdf(source, 104, 104);
    let error = 0, samples = 0;
    for (let x = 44; x < 48; x += 1) {
      for (let y = 25; y < 52; y += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        error += (alpha - coverage(x, y, 4)) ** 2;
        samples += 1;
      }
    }
    expect(Math.sqrt(error / samples)).toBeLessThan(4);
  });

  it.each([
    { kind: 'stroke', capped: false }, { kind: 'cutout', capped: false },
    { kind: 'stroke', capped: true }, { kind: 'cutout', capped: true },
  ])('fits the endpoint on a $kind (flat cap: $capped)', ({ kind, capped }) => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 48; i += 1) {
        const along = (x + (i + 0.5) / 48) / scale - 10.25;
        if (along < 0 || along > 6) continue;
        const base = capped ? 10.34 + 0.25 * along : 10.5;
        const lower = base * scale;
        const upper = (base + (capped ? 0.8 + 0.05 * along : 0.66 * along)) * scale;
        area += Math.max(0, Math.min(y + 1, upper) - Math.max(y, lower));
      }
      return area * 255 / 48;
    };
    const source = makeImage(26, 26, (x, y) => {
      const inside = x >= 3 && x < 23 && y >= 3 && y < 23;
      const alpha = coverage(x, y, 1);
      return [255, 255, 255, Math.round(kind === 'stroke' ? alpha : Number(inside) * 255 - alpha)];
    });
    const out = upscalePerkSdf(source, 104, 104);
    // Check the endpoint and the section joining it to the wider body.
    for (const start of [40, 44]) {
      let error = 0, samples = 0;
      for (let x = start; x < start + 4; x += 1) {
        for (let y = 36; y < 48; y += 1) {
          const alpha = out.data[(y * out.width + x) * 4 + 3]!;
          const phase = kind === 'stroke' ? alpha : 255 - alpha;
          error += (phase - coverage(x, y, 4)) ** 2;
          samples += 1;
        }
      }
      expect(Math.sqrt(error / samples)).toBeLessThan(6);
    }
  });

  it.each(['horizontal', 'vertical', 'inverted', 'staggered'] as const)(
    'uses both flanks to recover an overdrawn split (%s)', (kind) => {
      const horizontal = kind !== 'vertical';
      const inverted = kind === 'inverted';
      const source = makeImage(32, 32, (x, y) => {
        const [u, v] = horizontal ? [x, y] : [y, x];
        if (u < 4 || u >= 28 || v < 4 || v >= 28) return TRANSPARENT_BLACK;
        const middle = u >= 11 && u < 21;
        const outside = v < 16 ? 255 : v === 16 ? 213 : 0;
        const inside = v < 15 ? 0 : v === 15 ? 159 : v === 16 && kind !== 'staggered' ? 207 : 255;
        const alpha = middle ? inside : outside;
        return [255, 255, 255, inverted ? 255 - alpha : alpha];
      });
      const out = upscalePerkSdf(source, 128, 128);
      const phaseAt = (u: number, v: number) => {
        const [x, y] = horizontal ? [u, v] : [v, u];
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        return inverted ? 255 - alpha : alpha;
      };
      const flank = Array.from({ length: 8 }, (_, i) => phaseAt(32, 60 + i));
      const middle = Array.from({ length: 8 }, (_, i) => phaseAt(64, 60 + i));
      expect(flank.slice(0, 6).every(alpha => alpha >= 245)).toBe(true);
      expect(Math.abs(flank[7]! - 87)).toBeLessThanOrEqual(3);
      if (kind === 'staggered') {
        expect(middle[3]).toBeGreaterThan(245);
      } else {
        expect(middle.every((alpha, i) => Math.abs(alpha + flank[i]! - 255) <= 3)).toBe(true);
      }
    },
  );

  it.each(['stroke', 'cutout'] as const)('fits a short %s between nearby parallel details', (kind) => {
    const coverage = (x: number, y: number, scale: number) => {
      let area = 0;
      for (let i = 0; i < 48; i += 1) {
        const u = (x + (i + 0.5) / 48) / scale;
        const bands = [10.43, 14.57];
        if (u >= 11 && u < 14) bands.push(12.5 + 0.55 * (u - 12.5));
        for (const center of bands) {
          area += Math.max(0, Math.min(y + 1, (center + 0.39) * scale) - Math.max(y, (center - 0.39) * scale));
        }
      }
      return area * 255 / 48;
    };
    const source = makeImage(26, 26, (x, y) => {
      if (x < 3 || x >= 23 || y < 3 || y >= 23) return TRANSPARENT_BLACK;
      const alpha = coverage(x, y, 1);
      return [255, 255, 255, Math.round(kind === 'stroke' ? alpha : 255 - alpha)];
    });
    const out = upscalePerkSdf(source, 104, 104);
    let error = 0, samples = 0;
    for (let x = 48; x < 52; x += 1) {
      for (let y = 44; y < 56; y += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const phase = kind === 'stroke' ? alpha : 255 - alpha;
        error += (phase - coverage(x, y, 4)) ** 2;
        samples += 1;
      }
    }
    expect(Math.sqrt(error / samples)).toBeLessThan(6);
  });

  it.each(['stripes', 'channels'] as const)('resolves unequal adjacent %s from shared pixel coverage', (kind) => {
    const coverage = (x: number, scale: number) => {
      const overlap = (lo: number, hi: number) => Math.max(0, Math.min(x + 1, hi * scale) - Math.max(x, lo * scale));
      return overlap(9.246, 10.439) + overlap(11.875, 13.439);
    };
    const source = makeImage(24, 24, (x, y) => {
      if (x < 4 || x >= 20 || y < 3 || y >= 21) return TRANSPARENT_BLACK;
      const alpha = coverage(x, 1);
      return [255, 255, 255, Math.round((kind === 'stripes' ? alpha : 1 - alpha) * 255)];
    });
    const out = upscalePerkSdf(source, 96, 96);
    for (let x = 34; x < 58; x += 1) {
      const alpha = out.data[(48 * out.width + x) * 4 + 3]!;
      expect(Math.abs((kind === 'stripes' ? alpha : 255 - alpha) - 255 * coverage(x, 4))).toBeLessThan(5);
    }
  });

  it.each(['strokes', 'channels'] as const)('keeps closely spaced parallel %s separate', (kind) => {
    const coverage = (y: number, scale: number) => {
      let area = 0;
      for (let band = 0; band < 4; band += 1) {
        const center = (9.43 + (band - 1.5) * 2.04) * scale;
        const halfWidth = 0.58 * scale;
        area += Math.max(0, Math.min(y + 1, center + halfWidth) - Math.max(y, center - halfWidth));
      }
      return area * 255;
    };
    const source = makeImage(32, 32, (x, y) => {
      const inside = x >= 2 && x < 30 && y >= 2 && y < 30;
      const amount = kind === 'strokes' ? coverage(y, 1) : 255 - coverage(y, 1);
      return [255, 255, 255, inside ? Math.round(amount) : 0];
    });
    const out = upscalePerkSdf(source, 128, 128);
    let error = 0, count = 0;
    for (let y = 12; y < 76; y += 1) {
      for (let x = 24; x < 104; x += 1) {
        const alpha = out.data[(y * out.width + x) * 4 + 3]!;
        const amount = kind === 'strokes' ? alpha : 255 - alpha;
        error += (amount - coverage(y, 4)) ** 2;
        count += 1;
      }
    }
    expect(Math.sqrt(error / count)).toBeLessThan(9);
  });

  it('keeps a narrow slanted opening between two fitted contours', () => {
    const source = makeImage(36, 36, (x, y) => {
      if (x < 3 || x > 32 || y < 3 || y > 32) return TRANSPARENT_BLACK;
      const distance = Math.abs(x - y - 0.15);
      const alpha = Math.round(255 * Math.max(0, Math.min(1, distance - 0.18)));
      return [255, 255, 255, alpha];
    });
    const out = upscalePerkSdf(source, 144, 144);
    const at = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    for (let y = 28; y < 112; y += 1) {
      expect(at(y, y)).toBeLessThan(128);
      expect(at(y - 5, y)).toBeGreaterThan(200);
      expect(at(y + 6, y)).toBeGreaterThan(200);
    }
  });

  it('keeps the last well-supported sample of a taper from fading prematurely', () => {
    const taper = [[225, 185], [255, 95], [255, 25], [200, 0], [12, 0]];
    const source = makeImage(24, 24, (x, y) => {
      if (y >= 5 && y < 11 && x >= 11 && x < 15) return OPAQUE_WHITE;
      return [255, 255, 255, taper[y - 11]?.[x - 11] ?? 0];
    });
    const out = upscalePerkSdf(source, 96, 96);
    const alpha = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    const center = (alpha(45, 57) + alpha(46, 57) + alpha(45, 58) + alpha(46, 58)) / 4;
    expect(center).toBeGreaterThan(184);
    expect(alpha(51, 58)).toBe(0);
  });

  it('keeps the clipped end of a subpixel stem opaque and continuous at 4×', () => {
    const source = makeImage(24, 24, (x, y) => {
      if (y >= 8 && y < 12 && x >= 3 && x < 21) return OPAQUE_WHITE;
      const alpha = y < 8 ? [143, 79][x - 10] ?? 0 : 0;
      return [255, 255, 255, alpha];
    });
    const out = upscalePerkSdf(source, 96, 96);
    const alpha = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    for (let y = 0; y < 24; y += 1) {
      expect(alpha(42, y)).toBeGreaterThanOrEqual(240);
      expect(alpha(44, y)).toBeGreaterThanOrEqual(240);
      expect(alpha(40, y)).toBeLessThanOrEqual(15);
      expect(alpha(46, y)).toBeLessThanOrEqual(15);
    }
  });

  it('reconstructs the thin end of a diagonal taper with an opaque core and clear shoulders', () => {
    const sections = [[11, 14], [0, 90, 37], [0, 0, 154, 68], [0, 0, 9, 202, 110],
      [0, 0, 0, 27, 230, 153], [0, 0, 0, 0, 54, 247, 190], [0, 0, 0, 0, 0, 81, 255, 221]];
    const source = makeImage(24, 24, (x, y) => {
      const alpha = y >= 12 && y <= 17 && x >= 11 && x <= 16 ? 255 : sections[y - 5]?.[x - 5] ?? 0;
      return [255, 255, 255, alpha];
    });
    const out = upscalePerkSdf(source, 96, 96);
    const alpha = (x: number, y: number) => out.data[(y * out.width + x) * 4 + 3]!;
    for (let y = 29; y < 39; y += 1) {
      let core = 0, intermediate = 0;
      for (let x = 20; x < 47; x += 1) {
        if (alpha(x, y) >= 240) core += 1;
        if (alpha(x, y) >= 25 && alpha(x, y) <= 230) intermediate += 1;
      }
      expect(core).toBeGreaterThan(0);
      expect(intermediate).toBeLessThanOrEqual(4);
    }
    expect(alpha(25, 24)).toBeGreaterThan(70);
  });

  it('resolves a subpixel interruption as a clear gap between solid shapes', () => {
    const source = makeImage(24, 24, (x, y) => {
      if (x < 6 || x > 14 || y < 3 || y > 19) return TRANSPARENT_BLACK;
      const caps = y === 10 ? 143 : y === 11 ? 111 : 255;
      const shoulder = x === 6 || x === 14 ? 0.77 : 1;
      return [255, 255, 255, Math.round(caps * shoulder)];
    });
    const out = upscalePerkSdf(source, 96, 96);
    for (let x = 29; x <= 53; x += 1) {
      const alpha = (y: number) => out.data[(y * out.width + x) * 4 + 3]!;
      expect(alpha(40)).toBeGreaterThanOrEqual(240);
      expect(alpha(43)).toBeLessThanOrEqual(15);
      expect(alpha(44)).toBeLessThanOrEqual(15);
      expect(alpha(47)).toBeGreaterThanOrEqual(240);
    }
  });

  it.each([
    {
      glyph: 'triangle',
      contains: (x: number, y: number) => y > 10 && y < 25 && Math.abs(x - 15.6) < (y - 10) * 0.82,
      rmsLimit: 6.2,
      fringeLimit: 26,
    },
    {
      glyph: 'annulus',
      contains: (x: number, y: number) => Math.abs(Math.hypot(x - 16.2, y - 15.8) - 10.4) < 1.65,
      rmsLimit: 2.5,
      fringeLimit: 5,
    },
  ])('keeps a traced $glyph close to its source coverage with narrow antialiasing', ({ glyph, contains, rmsLimit, fringeLimit }) => {
    const coverage = (x: number, y: number, scale: number) => {
      let samples = 0;
      for (let j = 0; j < 12; j += 1) {
        for (let i = 0; i < 12; i += 1) {
          const px = (x + (i + 0.5) / 12) / scale;
          const py = (y + (j + 0.5) / 12) / scale;
          if (contains(px, py)) samples += 1;
        }
      }
      return Math.round(samples * 255 / 144);
    };
    const source = makeImage(32, 32, (x, y) => [255, 255, 255, coverage(x, y, 1)]);
    const out = upscalePerkSdf(source, 128, 128);
    let squaredError = 0, fringePixels = 0;
    for (let y = 0; y < out.height; y += 1) {
      for (let x = 0; x < out.width; x += 1) {
        const actual = out.data[(y * out.width + x) * 4 + 3]!;
        const expected = coverage(x, y, 4);
        squaredError += (actual - expected) ** 2;
        if ((expected === 0 && actual > 12) || (expected === 255 && actual < 243)) fringePixels += 1;
      }
    }
    expect(Math.sqrt(squaredError / (out.width * out.height))).toBeLessThan(rmsLimit);
    expect(fringePixels).toBeLessThan(fringeLimit);
    if (glyph === 'triangle') {
      // The acute triangle corner should stay solid through the last fully
      // covered source pixel, with no translucent pocket near the tip.
      let total = 0;
      for (let y = 96; y < 100; y += 1) {
        for (let x = 104; x < 108; x += 1) total += out.data[(y * out.width + x) * 4 + 3]!;
      }
      expect(total / 16).toBeGreaterThanOrEqual(252);
    }
  });

});

// Lossless row-major alpha from the native 96 × 96 Bungie PNGs. Keeping the full
// native mask exercises the same contour topology and symmetry as the lightbox.
const perkMasks = {
  'sword-logic': [
    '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',
    'NYcSGrI+iTk2PO6pzvVDqQzP5Jn8Z+QfGIv52Q==',
  ].join(''),
  'bait-and-switch': [
    'eNrt2WloE2kYB/Bno8ajxbHg0Wp1BMXiAfkgbsEr1NvaGpSCuy4aFdPq7mqViu0WJSDF64NT6bpeyKAI1ogdRCLsijseC6t+iQUvvIJb3HXxmFqP',
    'Ws3yX2eS1pr2HZtM3k/O/8skk5cfZGbyzDNPiOzYsWPnS0/O3IE8+bnAy+H8eMddADI/vwAA3mdx80/oPn7kxXd/YfjneflTdT2Clp6c/AoA2weE',
    '4ebknwae9CIvKjj5DcAvRL0aa/nw/QDM0a+im3z8KcBbJxEVR5xc/OXAn/p2LMZw8auAGn371ZsCC8psSaISf2e5Biw1loTWWfB3AhQCI5ONJUer',
    'LfgSQDdY/lBjyaaAJT9CYQb/zmEsyfvDkq8x/XBszXQL/iET/0IKrkIZGj1m+LVE0ypXj7Xo/0saw/9ZX5BRVLWteETS/mGEmX5l66KR39fs9g5L',
    'yldMfF+7delFgfqDiwYl5b9n+IXkmLm0oqb2bP2j5tiu6zULMxLyF/rXUqfl4QqQS339fn+VJEm7ZVmW6xRFOauq5/Z9l5WSCwujefZux4FsqxV+',
    'hTfN5Y3LAk80lwGBMj3z3G73JJfLNU4UxWxBSMgPA6If7DhpSfwu8jw8WTkzo8t+lplP5I3b84Y8xvZ+oHzG57/L34Cw3dT3xe3R6Ju21ypdrSsb',
    '7zDxNUCQ2HwzUWkH39vO1+tiY7A8t1tyvtYVX09jXckwht/D3N/cJV9PaLPYwW8B6KCpH3/2/2nnn6JHn3z2nxLv66dQTuj4hKmk7bXyaV2MBPMT',
    '9Js780s79bWAt3/H4w80mfkgKu6C33imnHGV6oegLqHfV7zfcOwHF/sXoPuKid+7Q3243eprl/YW0vwhn+lN9u+hNfIRRQmGorkVjuWZpr3T61th',
    'nB+ijS+vHFo/a3BK6nPmx3dpgpF06pOq+i8Do3jeX6qBCSlgtgB0UdM07bFx4Ov103BVVVW1AZhBvZVfVVU933Zunmna0wvVRQkMPSST/vxbosW+',
    'Uv9O4/Z+LPgcr3/fMist8f78HsMv+7hsaPGBI2W53ZPpn18x+9sd0SXOvFUbVuYkefz3mPTPR4ko++vp+ZkW+2eW/xtRv/QU9Oes/vNObE1fS/5D',
    'pt8SLV1Tgxb8WpP+GcOtP9/p/XMTy58WfT7dZcl/QMwC7bP+fO0Q0kkQskVRFEe49Ex0u93uPI/HcxyQjPnA6wIuBW5Z23wjh4s/GdHRmy/Sg4uf',
    'ETvBJ25xugP8BezlOB/jPt/76cMjxlaO88kpxvgZb3nNV51NfOfDFOA73452Vxzn87z/X6A5QBPH/0eIcvIHkR07duzYac3/l5dwcg==',
  ].join(''),
  'rampage': [
    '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',
  ].join(''),
  'kinetic-tremors': [
    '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',
  ].join(''),
  'incandescent': [
    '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',
    'Q/4PZs9oew==',
  ].join(''),
  'demolitionist': [
    'eNrtmVtIFFEYgH81DVGUaLOLxBaW9bBqEkqGuPgSdKeHHjyEhlAUPZTQRYoY6sGBIESsEXpIiKCHegkKKqjoIUqQNgwisIyykCLSCktp5c+zs+vc',
    'zjlz2TkPgf/TnLOz37ezZ+acf84PMB/zMReaJhePqMnFyxSk8PIEFJ9Moty/6H+Lxng8Hq8AgHVxSxSFQl90NzWi3QDQj5aoCQO/cQRl8vf8Qan8',
    'bhTxS1XJfFQl87MVuPKzFIj5xclsBTr/ayJxHAB2K5ZYCkD8C3IZ/Abu2SxBnliwr87BF9zpDkFVe67LFVzoXz533HSURoQebmpLRcvuTKxkCCJ9',
    've5/kfqzc6Hzh06jLcaq7IIFHeOeFgYVR/bYug4l0RETm62CbW+wx9sgn0F8VAUXE4nEYH2q4ySyYnKrSbD+no9b6RRicoAuhiTV7EJ2TLcYghlf',
    'd+qp1PfT+MvIi5kjhgDP+nkOHhj4YyiIbdznwD1T0PFwXsTfD0EEZnz9hIg/XB5AYMZXCfGBBGZ87CtiyAJ/eMShiC+BX7xPgRlf6QmPOFTiWWDG',
    'Qxt6jBrwKLDg/fPdBFZ8AL5YYMMH4YsEdnwgPl/gwAfj8wROfEA+W8DAB+WzBCw81HXfT339LY+rf3C9e4Vb2sLEZ67gdf45Jn2qNTLByY/sAlXE',
    'Pwiwd9KJH9sE0CPia+AiyC89TL+/GgBqP9jxg3Re3kGPGktz3fBsQXp8C+hx2VMr/kYh7a3lj6/myKp492eZfjFXzfjT+hnN3PtTY6RtnOdrZ7p5',
    'bC6J+7Ur3dXJe740Zl7Inh9uZ9pbxvWO97FMLv6aMz9onMSTPb9tz3RUvqHNJ4sz7ROc+U3jZrbM+flHc7ojNkqbL5elm+1J9vysCVJn5vry91Il',
    'AKxSp/Tm944l9Om+xVlfNGFuzlkfxxKfTK3kyNA33vqouST/hsDv/Ea87D2ZBK1e+dXe8WZB4UNv+Gt+8BbBMy/467m+8GZByXMJeIbgvaIodH/g',
    'j6Io9ENUFUXRN4du+scD9BqCFxTyGADiiDg++9JNtzWwFABSs8Xt/AD48mHj9SsyJOKb8L/X+MEPWgQ8/h0Djzha4Q1fMYKJJtMYRF7x+A8LjcW2',
    'YcCjoGL0y4EcyyCXD7P5JrwGkNP2+UvMA/7dhRL7XVS8dLa5MBqN0k2NnGg0GqU/YGWBbWiLuj66CmJX1rpmFfzValVftfj0vFq3Rd9lKd9Q4Oc1',
    '3k1Ast2tFwtI9sUAkYCEUWvgC0g4pQyegIRVKWELSHiFGJaAhFnncQpIuGUku4CEXaWyCkj4RTCzgMiosRkCIqeElxEQWRVCXUDkFSBV2fVNVW59',
    'Ni2QWZ1VZRd/1fna8nyY4x9LQ/Rl',
  ].join(''),
  'kill-clip': [
    'eNrtmGtIFFEUx4/ra21DM5TdHqLFooUJhZSFlRWUJZaElS2RZlBGD1Qywl4SBYkplvUhTBCTdnNT0ozCSBcS8QEmIbaKoWm5+F7zmS9uuXNnd2Zn',
    'tZg7fmr+n86cs/zmcvfc/713AESJEiVKlChR/7Ucx4b05er7l1W7/dwW5QVaZNZ4a1VBVpJUWL5yCrHU5ikk3cXP4RGTPnlTuOFLdj1snEFxniMW',
    'fHugYHSP5E4T0iBNsfDHVALR3dPHaeYVtwHGBJ0RBB/HQPa5XmLwZ/aR0310rI55YN/MeOpyJ8VHDrI7sn/5YdPI8WMaAKzy54+/w6Z/UkkBqhCa',
    '3FCGV9kygJgi3n5QwKJ3HjVlgxHKA6dqKncBILaeL/79YPqeNDP+qQznS1AYgD81RRUAt37w5EuT3CBojO724+a8b6UTABSb0hMu8NLIf/4VBozv',
    '3WxdUlGFQEkv4o23r8T4776cmhdVORmKRnnz79KjV9ooUos6SYcMfPFBuM1HbDpZu6lWh1AdT7xdEx5+pM0yXUXPePJXZmZm5+bmv0q0XW4xm97i',
    '7MY/aX7Qv/xap9OVAmTq/lXhrjR+yDFWA/LX6sdXo9ZJ5uUjhIwAbLNcSCE76UgD1e3gTcWjHxIVgvCnZQl0eEwxa+bPVfJWC8CvATWOBpzjEZOP',
    '0PB+cv4NSR+OMqDJio9+bSLm+27HwawyBFnz0RtSfg08wdELKODyR0j50TK6+zeun+XyJwn5BsfzOCoCDeLyqwn58fateKDKueFz+BFk/A7nGPq4',
    'Am8Rl59M2J8qaQcV9LgfRBx+017C9VUB13F0wvmrFX9QE2Zn0x+MRuM3gFLj39WtVOLzaBnEU6nP4NXTVluUER0gEcCY7T7iLvdZHONPwnNxmv+J',
    'PMUkP5vFLfiSVMx/hFEUIcrmkaiLKnZ78OffoxCnbJSW1uPZCSeY4efzrhOXcozPJvkH31EMNaewhMY3EF0dS7CNWS8VeR19T1pD1IGFGHOAnd7a',
    'SW9QwWQdTh/665jL0SGFvr3PRABs8yLgx9JWk2nJHfpi2f6O3G5oXkvADzCj8qnjjDxOz/a4fBnRBHWaQVPlWak59VYO2k96dU9FjQsYdKGc1MK8',
    'p/NS56O3hArgkTm15hOI1dZ+zl4ID1ZcBEic5ND1Z52F/FylnWHCh3JChN5KViRo9T0TCA3rtdd2OIhfOEWJEiVKlChRf/Qb4JaB1A==',
  ].join(''),
  'hatchling': [
    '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',
  ].join(''),
  'voltshot': [
    'eNrtmGtMXEUUxwe7izzKoyrSuEGQmmpjKaVKSxrUpDa1IdamNEgbQezDghVodJXqYsVqYsBioaTF1lDxQ+kr2jW0JhoIK1ITYkvq0ojVKBsh0kpo',
    'dG1Ydrvb/HXuC3a7O/dedT6Y3P8HZph7zm9n75wzZ2YJMWTIkCFDJIonfNmWJ5O4wVNf61jDb+ppH33LkR5bP26dxQ+/Yrg3nR/d1BjYxTFs5va5',
    'CzjG5H2uscUc8TkTo/M44heOT9zPEX/3Ze9yjvjZTmzlud8cQwdP/FaMJnHEp/2JdULH4SiLd4Qo9e0zbbaC+H/D/wxdYgeoS0KI0u30r9e+RDc2',
    'WmoLgBw1PhDYpJe/3Sw0s77HGaLOh2dOkHdymhr/okVoSoBHtfCRG+xeroLPxSNC+x2GiKb5h4TY3rls/j48S5vVQI0Wvr80xH/DO2z+CBpocxq4',
    'R53vOXHT3jr/NzMLvwjopZt+AD8qY2Hj/81T71tXxig2WXLnFk8Ri78DmDQRUg206Iq6B47IvYFPWHYfA8gnpAsoVMZcrh0JrhBZms91Nj1jmXb8',
    'qlXqnHSbGHwXgHdJ4nUgk2hY369XyUYlOCB2DihxHUaJ1OkHUgRciyKa4vNlySjOC5vQqcXrkflLBJ8Hm4HzRBv/eopk1QUUiyt4IjK/UPA52A9l',
    'c1DN36WS1U5gKu/vAN+MS5H5FYKL2wcc1sh3z5asVgEYmUNIGQKRF3iXAmjSxp98Qjkn0X87KR+Rt4g6ffwr+zOmzaboSDWxAllhyOaM/A3WBidw',
    'QwR8U7l2sbT12u3FcfYQpVR/8FbZoqBj4y9CxanvBl5caIkLpi/d0nj41JfOEZ8yQff5L47tr1mhpQBHZZXu6f7VF/wFvWM9zc/lhZrWAuWvCM+P',
    'Enb+Hrzweeu2GW/HlDEg7ahAx/OFeelht7lyYBk5Ts26Na3vuRmXDofyMHICrweySfIwgGGN8fmqYtangb+c8kkufZcJ2vj+O2WzS8C4OJYdkX+b',
    '+HA7IJVJHfX3KtA0KAwxSuSo+OEtQJ02/u/yGSsawFPVdGiKeah6TKhCp9GviX9ttWyVDeCuFJo9Fxl8GzaKN0bHjXnq/JG90xWmFLhAyFmAeSjO',
    'wUtSJehvkMfa29fGtofo9qoW28YFMz0bgd2E0OSxspLx8j651HRG66rAA8BD9PhEM4ihJodSyzJZ+XtoqKfthfnTfikQThwmD/5g3sQXXL1piLG+',
    'g+tlo6elVOvDcfb37E3TwQfekIw+hVeolG1ilYysx0t08f2p4uvxSRVvpztGZaEqdfGl/LXBL8Zz0SG1QMjSxZ+IpSa3juFD0fjhbN03GhbfvVK8',
    'lGDSEnz9+U/4P9eLbz/+Cmr/+UUvbP5WvFezTjnB78GgieePIH5vDkd8zBCqeN7z23GEJ74KZ6M54gsDzkSO+DU+5x0c8cW+Hp6zr0GbmR894aSn',
    'jOPk84d77+VHT24d28aPbq78aXc8vx2h4ujmOH6/ihZtyiSGDBkyZOj/rr8ARM47CQ==',
  ].join(''),
  'rewind-rounds': [
    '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',
  ].join(''),
};

async function renderPerkFixture(name: keyof typeof perkMasks, size: number) {
  const packed = Uint8Array.from(atob(perkMasks[name]), byte => byte.charCodeAt(0));
  const decoded = new Response(packed).body!.pipeThrough(new DecompressionStream('deflate'));
  const values = new Uint8Array(await new Response(decoded).arrayBuffer());
  const source = makeImage(96, 96, (x, y) => [255, 255, 255, values[y * 96 + x]!]);
  const result = upscalePerkSdf(source, size, size);
  const alpha = (x: number, y: number) => result.data[4 * (y * size + x) + 3]!;
  return { alpha, scale: size / 96, result, values };
}

function patchAreaRms(
  fixture: Awaited<ReturnType<typeof renderPerkFixture>>, x0: number, y0: number, w: number, h: number,
) {
  const { alpha, scale, values } = fixture;
  let squaredError = 0;
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    let area = 0;
    for (let j = Math.floor(y * scale); j < Math.ceil((y + 1) * scale); j++) {
      const dy = Math.min((y + 1) * scale, j + 1) - Math.max(y * scale, j);
      for (let i = Math.floor(x * scale); i < Math.ceil((x + 1) * scale); i++) {
        const dx = Math.min((x + 1) * scale, i + 1) - Math.max(x * scale, i);
        area += alpha(i, j) * dx * dy;
      }
    }
    squaredError += ((area / (scale * scale) - values[y * 96 + x]!) / 255) ** 2;
  }
  return Math.sqrt(squaredError / (w * h));
}

// Each genuine region in these glyphs occupies several native pixels. Check
// the faint silhouette as well as the normal half-coverage contour.
function smallestInkComponent(image: RgbaImage, threshold: number, dark = false) {
  const { width, height, data } = image;
  const inside = (p: number) => (dark ? 255 - data[p * 4 + 3]! : data[p * 4 + 3]!) >= threshold;
  const seen = new Uint8Array(width * height), queue = new Int32Array(seen.length);
  let smallest = Infinity;
  for (let p = 0; p < seen.length; p++) {
    if (seen[p] || !inside(p)) continue;
    let count = 1;
    queue[0] = p;
    seen[p] = 1;
    for (let i = 0; i < count; i++) {
      const current = queue[i]!, x = current % width, y = Math.floor(current / width);
      for (let j = Math.max(0, y - 1); j <= Math.min(height - 1, y + 1); j++) {
        for (let k = Math.max(0, x - 1); k <= Math.min(width - 1, x + 1); k++) {
          const next = j * width + k;
          if (seen[next] || !inside(next)) continue;
          seen[next] = 1;
          queue[count++] = next;
        }
      }
    }
    smallest = Math.min(smallest, count);
  }
  return smallest;
}

describe.each([358, 575, 576, 577, 651, 652, 653])('perk vector at %i destination pixels', size => {
  it('keeps the Sword Logic blade, serrations, hilt and both pommels free of diffuse coverage', async () => {
    const sword = await renderPerkFixture('sword-logic', size);
    const { alpha, scale } = sword;
    expect(patchAreaRms(sword, 40, 53, 6, 6)).toBeLessThan(0.022);
    let diffuse = 0;
    for (const [x0, y0, x1, y1] of [[12, 3, 28, 15], [22, 14, 35, 30], [15, 51, 33, 65],
      [9, 73, 27, 89], [53, 48, 84, 90]] as const) {
      for (let y = Math.ceil(y0 * scale); y < y1 * scale; y++) {
        for (let x = Math.ceil(x0 * scale); x < x1 * scale; x++) {
          const value = alpha(x, y);
          if (value < 20 || value > 235) continue;
          let low = 255, high = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const neighbor = alpha(x + dx, y + dy);
            low = Math.min(low, neighbor);
            high = Math.max(high, neighbor);
          }
          if (low >= 20 || high <= 235) diffuse++;
        }
      }
    }
    expect(diffuse).toBeLessThanOrEqual(6);
  });

  it('draws both Bait and Switch streaks continuously from the faint end into the wedge', async () => {
    const { alpha, scale, result } = await renderPerkFixture('bait-and-switch', size);
    for (const threshold of [13, 128]) expect(smallestInkComponent(result, threshold)).toBeGreaterThan(scale ** 2);
    for (const upper of [true, false]) {
      let weakest = 255, body = 255, widest = 0;
      for (let x = Math.ceil(43.5 * scale); x < 53.1 * scale; x++) {
        const u = (x + 0.5) / scale - 44;
        const center = upper ? 33.45 + 0.269 * u : 62.9 - 0.271 * u;
        let peak = 0, partial = 0;
        for (let y = Math.floor((center - 0.7) * scale); y <= Math.ceil((center + 0.7) * scale); y++) {
          const a = alpha(x, y);
          peak = Math.max(peak, a);
          if (a > 20 && a < 235) partial++;
        }
        weakest = Math.min(weakest, peak);
        if (x >= 44.5 * scale) body = Math.min(body, peak);
        widest = Math.max(widest, partial);
      }
      expect(weakest).toBeGreaterThan(25);
      expect(body).toBeGreaterThan(85);
      expect(widest).toBeLessThanOrEqual(4);
    }
  });

  it('joins the Rampage circle and diamond once between the two open ends of each tangent wedge', async () => {
    const { alpha, scale, result } = await renderPerkFixture('rampage', size);
    expect(smallestInkComponent(result, 13, true)).toBeGreaterThan(scale ** 2);
    for (const mirrorX of [false, true]) for (const mirrorY of [false, true]) {
      let contact = 0, runs = 0, previousContact = false, left = 0, right = 0;
      for (let i = Math.ceil(24 * scale); i < 37 * scale; i++) {
        const u = (i + 0.5) / scale, center = 61 - u;
        let peak = 0;
        for (let j = Math.floor((center - 1.6) * scale); j < Math.ceil((center + 1.6) * scale); j++) {
          const x = mirrorX ? size - 1 - i : i;
          const y = mirrorY ? Math.round(100 * scale) - 1 - j : j;
          peak = Math.max(peak, 255 - alpha(x, y));
        }
        if (u < 25.5) left = Math.max(left, peak);
        if (u > 35.5) right = Math.max(right, peak);
        if (u >= 26 && u <= 34) {
          if (peak < 10) { contact++; if (!previousContact) runs++; }
          previousContact = peak < 10;
        }
      }
      expect(Math.min(left, right)).toBeGreaterThan(235);
      expect(runs).toBe(1);
      expect(contact).toBeGreaterThan(2.5 * scale);
    }
  });

  it('keeps all three Kinetic Tremors points solid, the ground ripples separate and the arc ends continuous', async () => {
    const { alpha, scale, result } = await renderPerkFixture('kinetic-tremors', size);
    for (const threshold of [13, 128]) expect(smallestInkComponent(result, threshold)).toBeGreaterThan(scale ** 2);
    const pixel = (x: number, y: number) => Math.floor(y * scale) * size + Math.floor(x * scale);
    const star = new Uint8Array(size * size);
    const queue = [pixel(48, 64)];
    star[queue[0]!] = 1;
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i]!, x = p % size, y = Math.floor(p / size);
      for (let j = Math.max(0, y - 1); j <= Math.min(size - 1, y + 1); j++) {
        for (let k = Math.max(0, x - 1); k <= Math.min(size - 1, x + 1); k++) {
          const q = j * size + k;
          if (!star[q] && alpha(k, j) >= 128) {
            star[q] = 1;
            queue.push(q);
          }
        }
      }
    }
    for (const [x, y] of [[26.3, 68.1], [48.3, 69.5], [70.4, 67.9]] as const) {
      expect(alpha(Math.floor(x * scale), Math.floor(y * scale))).toBeGreaterThan(220);
      expect(star[pixel(x, y)]).toBe(1);
    }
    for (const [x, y] of [[37, 67], [59, 67], [48, 73.6]] as const) {
      expect(alpha(Math.floor(x * scale), Math.floor(y * scale))).toBeGreaterThan(220);
      expect(star[pixel(x, y)]).toBe(0);
    }
    for (const mirror of [false, true]) {
      let weakest = 255;
      for (let y = Math.ceil(24 * scale); y < 30 * scale; y++) {
        let peak = 0;
        for (let x = Math.floor(19 * scale); x < Math.ceil(23 * scale); x++) {
          peak = Math.max(peak, alpha(mirror ? size - 1 - x : x, y));
        }
        weakest = Math.min(weakest, peak);
      }
      expect(weakest).toBeGreaterThan(70);
      // The terminal sections of the two outer arcs lie below native half
      // coverage. Each remains a single thin stroke at integer and Fit zoom.
      for (let y = Math.ceil(54 * scale); y < 59 * scale; y++) {
        let peak = 0, partial = 0;
        for (let x = Math.floor(12 * scale); x < Math.ceil(20 * scale); x++) {
          const value = alpha(mirror ? size - 1 - x : x, y);
          peak = Math.max(peak, value);
          if (value > 12 && value < 243) partial++;
        }
        expect(peak).toBeGreaterThan(50);
        expect(partial).toBeLessThanOrEqual(4);
      }
    }
  });
  it('keeps the Rewind Rounds arc monotone through the fitted section and the gap below it clear', async () => {
    const { alpha, scale, values } = await renderPerkFixture('rewind-rounds', size);
    expect(values[88 * 96 + 38]).toBe(0);
    let peak = 0;
    for (let y = Math.ceil(88 * scale - 0.5); y < Math.ceil(89 * scale - 0.5); y++) {
      for (let x = Math.ceil(38 * scale - 0.5); x < Math.ceil(39 * scale - 0.5); x++) peak = Math.max(peak, alpha(x, y));
    }
    expect(peak).toBe(0);
    let previous: number | undefined;
    for (let x = Math.ceil(37 * scale); x < 39 * scale; x++) {
      let crossing: number | undefined;
      for (let y = Math.floor(85 * scale); y <= 89 * scale; y++) {
        const upper = alpha(x, y), lower = alpha(x, y + 1);
        if (upper < 128 || lower >= 128) continue;
        crossing = y + 0.5 + (upper - 127.5) / (upper - lower);
        break;
      }
      expect(crossing).toBeDefined();
      if (previous !== undefined) {
        expect(crossing! - previous).toBeGreaterThanOrEqual(0);
        expect(crossing! - previous).toBeLessThan(0.7);
      }
      previous = crossing;
    }
  });
});

// Fit zoom lands on 6.79 destination pixels per native texel. The per-texel
// fitted-edge pass used to run at that scale and paint its block result over
// the smooth vector edge, which left one-pixel saddles and square steps on
// edges that are solid in the 96x96 artwork.
describe('perk vector at a fractional Fit scale', () => {
  const size = 652;

  it('keeps the Bait and Switch middle round and strap rims free of cutouts', async () => {
    const { alpha, scale } = await renderPerkFixture('bait-and-switch', size);
    // Sample the destination row that begins inside each source texel edge.
    // Both rows are fully covered in the native 96x96 mask.
    const coverage = (x: number, edge: number) =>
      alpha(Math.round(x * scale), Math.floor(edge * scale));
    for (let x = 19; x <= 27; x += 1) expect(coverage(x, 54.8)).toBeGreaterThan(0.6);
    for (let x = 22; x <= 28; x += 1) expect(coverage(x, 58.05)).toBeGreaterThan(0.6);
  });

  it('keeps the Bait and Switch ring and middle round edges smooth', async () => {
    const { alpha, scale } = await renderPerkFixture('bait-and-switch', size);
    const crossing = (fixed: number, from: number, to: number, horizontal: boolean) => {
      const at = (p: number) => horizontal ? alpha(p, fixed) : alpha(fixed, p);
      const first = Math.round(from * scale), last = Math.round(to * scale);
      const step = Math.sign(last - first);
      let previous = at(first);
      for (let p = first + step; p !== last + step; p += step) {
        const value = at(p);
        if (previous < 0.5 && value >= 0.5) {
          return (p - step + step * (0.5 - previous) / (value - previous)) / scale;
        }
        previous = value;
      }
      return undefined;
    };
    // The right flank of the vertical ring runs monotonically from the apex
    // into the side of the casing, with no pixel-scale backtracking.
    let previous: number | undefined;
    for (let y = 20; y <= 30; y += 1) {
      const x = crossing(Math.round((y + 0.5) * scale), 44, 54, true);
      expect(x).toBeDefined();
      if (previous !== undefined) {
        expect(x! - previous).toBeGreaterThanOrEqual(-0.05);
        expect(x! - previous).toBeLessThan(1);
      }
      previous = x;
    }
    // The top and bottom edges of the middle round stay level across the
    // straight section between their rounded caps.
    for (const [from, to] of [[40, 44], [57, 53]] as const) {
      const edge: number[] = [];
      for (let x = 18; x <= 28; x += 1) {
        const y = crossing(Math.round((x + 0.5) * scale), from, to, false);
        expect(y).toBeDefined();
        edge.push(y!);
      }
      expect(Math.max(...edge) - Math.min(...edge)).toBeLessThan(0.15);
    }
  });
});

describe.each([358, 576, 652])('perk vector control features at %i pixels', size => {
  it.each([
    ['incandescent', 31, 50, 5, 5, 0.045],
    ['demolitionist', 76, 68, 5, 5, 0.033],
    ['kill-clip', 27, 32, 5, 5, 0.042],
    ['hatchling', 73, 6, 8, 7, 0.018],
    ['voltshot', 13, 58, 5, 7, 0.022],
  ] as const)('preserves the native area of the %s accent, spur or taper', async (name, x, y, w, h, limit) => {
    expect(patchAreaRms(await renderPerkFixture(name, size), x, y, w, h)).toBeLessThan(limit);
  });
});

describe('upscale — perk-sdf on a noisy opaque monochrome JPEG', () => {
  it('suppresses flat-region ringing and reconstructs a crisp contour', () => {
    const n = 32;
    // Deterministic PRNG for reproducible JPEG-like mosquito noise.
    let seed = 12345;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };

    // Dark charcoal background with a white glyph square, plus small ringing.
    const bg: Pixel = [40, 40, 40, 255];
    const source = makeImage(n, n, (x, y) => {
      const inside = x >= 10 && x <= 21 && y >= 10 && y <= 21;
      const base: Pixel = inside ? OPAQUE_WHITE : bg;
      const noise = Math.round((rnd() - 0.5) * 24);
      return [base[0] + noise, base[1] + noise, base[2] + noise, 255];
    });

    const out = upscalePerkSdf(source, 128, 128);

    // Opaque output.
    expect(out.data[3] ?? 0).toBe(255);

    // Background corners are clean and dark — no bright mosquito noise left.
    for (const [sx, sy] of [
      [2, 2],
      [29, 2],
      [2, 29],
      [29, 29],
    ] as const) {
      const p = (sy * 128 + sx) * 4;
      expect(out.data[p] ?? 0).toBeLessThanOrEqual(60);
      expect(out.data[p + 1] ?? 0).toBeLessThanOrEqual(60);
      expect(out.data[p + 2] ?? 0).toBeLessThanOrEqual(60);
    }

    // Glyph interior is clean and light. The glyph square spans source rows/cols
    // 10..21, so its centre lands at output (64, 64) at 4x.
    const centre = (64 * 128 + 64) * 4;
    expect(out.data[centre] ?? 0).toBeGreaterThanOrEqual(200);

    // Crisp contour: the blended transition across a horizontal scan through
    // the glyph centre spans only a few pixels.
    let blend = 0;
    for (let x = 0; x < 128; x += 1) {
      const v = out.data[(64 * 128 + x) * 4] ?? 0;
      if (v > 60 && v < 200) blend += 1;
    }
    expect(blend).toBeLessThanOrEqual(8);
  });

  it('discards weak JPEG specks and pinholes while keeping a solid one-pixel cutout', () => {
    const source = makeImage(24, 24, (x, y) => {
      if (x === 4 && y === 4) return [157, 157, 157, 255];
      if (x === 10 && y === 10) return [110, 110, 110, 255];
      if (x === 13 && y === 13) return OPAQUE_BLACK;
      return x >= 6 && x <= 17 && y >= 6 && y <= 17 ? OPAQUE_WHITE : OPAQUE_BLACK;
    });
    const out = upscalePerkSdf(source, 96, 96);
    const at = (x: number, y: number) => out.data[((y * 4 + 1) * 96 + x * 4 + 1) * 4];
    expect(at(4, 4)).toBe(0);
    expect(at(10, 10)).toBe(255);
    expect(at(13, 13)).toBe(0);
  });

  it('preserves a coherent low-contrast seam inside an otherwise flat opaque glyph', () => {
    const source = makeImage(24, 24, (x, y) => {
      if (x < 4 || x > 19 || y < 4 || y > 19) return OPAQUE_BLACK;
      if (y === 10 && x >= 6 && x <= 17) return [163, 163, 163, 255];
      return OPAQUE_WHITE;
    });
    const out = upscalePerkSdf(source, 96, 96);
    const red = (x: number, y: number) => out.data[((y * 4 + 1) * 96 + x * 4 + 1) * 4]!;
    expect(red(12, 10)).toBeGreaterThan(128);
    expect(red(12, 10)).toBeLessThan(205);
    expect(red(12, 8)).toBe(255);
    expect(red(12, 12)).toBe(255);
  });

  it('keeps a narrow gray diagonal seam visible against both bright flanks', () => {
    const source = makeImage(32, 32, (x, y) => {
      if (x < 4 || x > 27 || y < 4 || y > 27) return OPAQUE_BLACK;
      return x === y ? [164, 164, 164, 255] : OPAQUE_WHITE;
    });
    const out = upscalePerkSdf(source, 160, 160);
    for (let p = 10; p < 22; p += 1) {
      const y = p * 5 + 2;
      expect(out.data[(y * out.width + y) * 4]).toBeLessThan(205);
      expect(out.data[(y * out.width + y + 10) * 4]).toBe(255);
    }
  });

  it('keeps both 45° gray seams continuous between the source samples', () => {
    for (const sign of [-1, 1]) {
      const source = makeImage(32, 32, (x, y) => {
        if (x < 4 || x > 27 || y < 4 || y > 27) return [0, 0, 0, 255];
        const offset = sign === 1 ? x - y : x + y - 31;
        return offset === 0 ? [80, 80, 80, 255] : OPAQUE_WHITE;
      });
      const out = upscalePerkSdf(source, 128, 128);
      const seam = Array.from({ length: 48 }, (_, index) => {
        const y = 40 + index;
        const x = sign === 1 ? y : 127 - y;
        return out.data[(y * out.width + x) * 4]!;
      });
      expect(Math.max(...seam)).toBeLessThan(110);
      expect(Math.max(...seam) - Math.min(...seam)).toBeLessThan(16);
    }
  });
});

describe('upscale — perk-sdf on a flat 2-colour gold+white .jpg-like trait', () => {
  // Real .jpg Traits like Headseeker are a white vector glyph on a flat gold
  // (#c8aa38) background. The old saturation-based bypass wrongly treated them
  // as photographic art and fell back to blurry Mitchell.
  const GOLD: Pixel = [200, 170, 56, 255];

  it('reconstructs a razor-sharp contour instead of bypassing to Mitchell', () => {
    // A flat gold background with a white circle glyph (hard, un-anti-aliased).
    const source = makeImage(16, 16, (x, y) => {
      const dx = x - 7.5;
      const dy = y - 7.5;
      return dx * dx + dy * dy <= 25 ? OPAQUE_WHITE : GOLD;
    });

    const sdf = upscalePerkSdf(source, 64, 64);
    const mit = upscaleMitchell(source, 64, 64);

    // Interior is cleanly white.
    const centre = (32 * 64 + 32) * 4;
    expect(sdf.data[centre] ?? 0).toBeGreaterThanOrEqual(245);
    expect(sdf.data[centre + 1] ?? 0).toBeGreaterThanOrEqual(245);
    expect(sdf.data[centre + 2] ?? 0).toBeGreaterThanOrEqual(245);

    // Background stays flat gold — no chroma drift or posterization.
    const corner = (2 * 64 + 2) * 4;
    expect(Math.abs((sdf.data[corner] ?? 0) - 200)).toBeLessThanOrEqual(12);
    expect(Math.abs((sdf.data[corner + 1] ?? 0) - 170)).toBeLessThanOrEqual(12);
    expect(Math.abs((sdf.data[corner + 2] ?? 0) - 56)).toBeLessThanOrEqual(12);

    // The SDF path engaged: it must NOT be byte-identical to Mitchell (the old
    // colour-bypass made them identical).
    let diff = 0;
    for (let i = 0; i < sdf.data.length; i += 4) {
      if (
        sdf.data[i] !== mit.data[i] ||
        sdf.data[i + 1] !== mit.data[i + 1] ||
        sdf.data[i + 2] !== mit.data[i + 2]
      ) {
        diff += 1;
      }
    }
    expect(diff).toBeGreaterThan(100);

    // Sharper than Mitchell: the contour transition spans fewer intermediate
    // (anti-aliased) pixels.
    const intermediates = (img: RgbaImage): number => {
      let n = 0;
      for (let i = 0; i < img.data.length; i += 4) {
        const r = img.data[i] ?? 0;
        if (r >= 210 && r <= 250) n += 1;
      }
      return n;
    };
    expect(intermediates(sdf)).toBeLessThan(intermediates(mit));
  });
});

describe('upscale — perk-sdf keeps dark gaps separated (no white bridging)', () => {
  it('keeps two bright bars separated by a 1px dark channel dark at the centre', () => {
    // Two 3px-wide bright white bars (source cols 5..7 and 9..11) separated by a
    // single 1px dark channel (col 8) on an opaque black background. A too-wide
    // resampling kernel lifts the 1px gap above the 0.5 iso-level and bridges the
    // two bars together — it must stay cleanly separated and dark.
    const source = makeImage(16, 16, (x) =>
      x >= 5 && x <= 7 ? OPAQUE_WHITE : x >= 9 && x <= 11 ? OPAQUE_WHITE : OPAQUE_BLACK,
    );
    const out = upscalePerkSdf(source, 64, 64);

    // Source gap col 8 maps to output cols 32..35; the centre of the channel is
    // output col 33.5. Every pixel inside the channel must remain dark.
    let maxGap = 0;
    for (let y = 0; y < 64; y += 1) {
      for (let x = 32; x <= 35; x += 1) {
        const r = out.data[(y * 64 + x) * 4] ?? 0;
        if (r > maxGap) maxGap = r;
      }
    }
    // Never bridged: the dark channel centre stays well below the mid-grey that
    // would signal the two white bars have merged.
    expect(maxGap).toBeLessThan(96);

    // And the white bars themselves stay bright.
    const barInterior = (32 * 64 + 26) * 4; // source col 6.5 → output ~26
    expect(out.data[barInterior] ?? 0).toBeGreaterThanOrEqual(235);
  });

  it('connects the thin phase at exact diagonal saddles in opaque glyphs', () => {
    for (const [stroke, surround] of [[OPAQUE_WHITE, OPAQUE_BLACK], [OPAQUE_BLACK, OPAQUE_WHITE]]) {
      const source = makeImage(24, 24, (x, y) => x === y && x > 2 && x < 21 ? stroke! : surround!);
      const out = upscalePerkSdf(source, 96, 96);
      const wanted = stroke![0];
      for (let p = 16; p < 80; p += 1) {
        expect(Math.abs(out.data[(p * 96 + p) * 4]! - wanted)).toBeLessThan(48);
      }
    }

    // This diagonal is also a 1px-wide channel through two bright wedges.
    const channel = makeImage(24, 24, (x, y) =>
      x === y || x < 3 || y < 3 || x >= 21 || y >= 21 ? OPAQUE_BLACK : OPAQUE_WHITE,
    );
    const out = upscalePerkSdf(channel, 96, 96);
    for (let p = 16; p < 80; p += 1) {
      expect(out.data[(p * 96 + p) * 4]!).toBeLessThan(48);
    }
  });
});

describe('upscale — perk-sdf invert symmetry (white ⇄ black)', () => {
  it('reconstructs black-on-white as the exact inversion of white-on-black', () => {
    // Opaque white circle on black, and its photographic inverse (black circle on
    // white). Border-based palette orientation gives both inputs the same
    // coverage field and byte rounding follows the direction of the glyph.
    const circle = (x: number, y: number): Pixel => {
      const dx = x - 7.5;
      const dy = y - 7.5;
      return dx * dx + dy * dy <= 25 ? OPAQUE_WHITE : OPAQUE_BLACK;
    };
    const inverse = (x: number, y: number): Pixel => {
      const dx = x - 7.5;
      const dy = y - 7.5;
      return dx * dx + dy * dy <= 25 ? OPAQUE_BLACK : OPAQUE_WHITE;
    };

    const a = upscalePerkSdf(makeImage(16, 16, circle), 64, 64);
    const b = upscalePerkSdf(makeImage(16, 16, inverse), 64, 64);

    let maxDiff = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      for (let c = 0; c < 3; c += 1) {
        // invert(sdf(img)) = 255 - a[i+c]; compare to sdf(invert(img)) = b[i+c].
        const d = Math.abs(255 - (a.data[i + c] ?? 0) - (b.data[i + c] ?? 0));
        if (d > maxDiff) maxDiff = d;
      }
    }
    expect(maxDiff).toBe(0);
  });

  it('keeps anti-aliased isoluminant color boundaries byte-exact under inversion', () => {
    const source = makeImage(24, 24, (x, y) => {
      const t = Math.min(1, Math.max(0, 6.5 - Math.hypot(x - 11.2, y - 12.6)));
      return [230 - 198 * t, 40 + 76 * t, 32 + 182 * t, 255];
    });
    const inverse = { ...source, data: source.data.map((v, i) => i % 4 === 3 ? v : 255 - v) };
    const a = upscalePerkSdf(source, 91, 103);
    const b = upscalePerkSdf(inverse, 91, 103);
    expect(a.data.every((v, i) => i % 4 === 3 || v + b.data[i]! === 255)).toBe(true);
    expect(a.data).not.toEqual(upscaleMitchell(source, 91, 103).data);
  });
});

describe('upscale — perk-sdf leaves no internal pinholes in solid strokes', () => {
  it('keeps a solid white bar free of dark interior holes', () => {
    // A 3px-wide solid white vertical bar (source cols 6..8) on black.
    // Its contour closes beyond the crop and fills uniformly to the border.
    const source = makeImage(16, 16, (x) => (x >= 6 && x <= 8 ? OPAQUE_WHITE : OPAQUE_BLACK));
    const out = upscalePerkSdf(source, 64, 64);

    // The bar interior maps to output cols ~24..35; its solid core (cols 27..31)
    // must be uniformly bright with no dark pinholes.
    let minInterior = 255;
    for (let y = 0; y < 64; y += 1) {
      for (let x = 27; x <= 31; x += 1) {
        const r = out.data[(y * 64 + x) * 4] ?? 0;
        if (r < minInterior) minInterior = r;
      }
    }
    expect(minInterior).toBeGreaterThanOrEqual(235);
  });
});

describe('upscale — perk-sdf on genuinely multi-colour art', () => {
  it('keeps the full palette of an opaque multi-colour image', () => {
    const source = makeImage(16, 16, (x, y) => {
      if (x < 8 && y < 8) return [220, 40, 40, 255];
      if (x >= 8 && y < 8) return [40, 200, 60, 255];
      if (x < 8) return [40, 80, 220, 255];
      return [230, 210, 40, 255];
    });

    const sdf = upscalePerkSdf(source, 64, 64);
    const mit = upscaleMitchell(source, 64, 64);

    let maxDiff = 0;
    for (let i = 0; i < sdf.data.length; i += 4) {
      for (let c = 0; c < 3; c += 1) {
        const d = Math.abs((sdf.data[i + c] ?? 0) - (mit.data[i + c] ?? 0));
        if (d > maxDiff) maxDiff = d;
      }
    }
    expect(maxDiff).toBeLessThanOrEqual(2);
  });

  it('keeps a low-contrast background gradient under an opaque white glyph', () => {
    const source = makeImage(48, 48, (x, y) => {
      if (Math.hypot(x - 24, y - 24) < 11) return OPAQUE_WHITE;
      const glow = Math.round(28 * Math.max(0, 1 - Math.hypot(x - 24, y - 24) / 21));
      return [48 + glow, 21 + glow, 8 + glow, 255];
    });
    expect(upscalePerkSdf(source, 96, 96)).toEqual(upscaleMitchell(source, 96, 96));
  });

  it('keeps coherent translucent detail below the 0.5 contour', () => {
    const source = makeImage(32, 32, (x, y) => {
      if (Math.hypot(x - 12, y - 16) < 6) return OPAQUE_WHITE;
      if (x >= 21 && x <= 28 && y >= 10 && y <= 21) return [250, 110, 72, 85];
      return TRANSPARENT_BLACK;
    });
    expect(upscalePerkSdf(source, 64, 64)).toEqual(upscaleMitchell(source, 64, 64));
  });

  it('keeps distressed texture without turning translucent fragments into solid dots', () => {
    const source = makeImage(32, 32, (x, y) => {
      if (x >= 2 && x <= 6 && y >= 5 && y <= 16) return OPAQUE_WHITE;
      if (x >= 12 && y >= 8 && x % 4 === 0 && y % 4 === 0) return [255, 255, 255, 200];
      return TRANSPARENT_BLACK;
    });
    const out = upscalePerkSdf(source, 96, 96);
    const at = (x: number, y: number) => out.data[((y * 3 + 1) * out.width + x * 3 + 1) * 4 + 3]!;
    expect(at(4, 10)).toBe(255);
    expect(at(16, 16)).toBe(200);
    expect(at(18, 16)).toBe(0);
  });

  it('keeps opposing partial coverages distinct in a densely sampled pattern', () => {
    const source = makeImage(24, 24, (x, y) => {
      if (y >= 3 && y <= 5 && x >= 4 && x <= 19) return OPAQUE_WHITE;
      if (x < 7 || x > 16 || y < 10 || y > 19) return TRANSPARENT_BLACK;
      return [255, 255, 255, (x + y) % 2 === 0 ? 185 : 70];
    });
    const out = upscalePerkSdf(source, 120, 120);
    const at = (x: number, y: number) => out.data[((y * 5 + 2) * out.width + x * 5 + 2) * 4 + 3]!;
    expect(at(12, 4)).toBe(255);
    expect(at(12, 14)).toBeGreaterThan(160);
    expect(at(12, 15)).toBeLessThan(95);
  });
});

describe('upscale — dispatcher', () => {
  it('keeps general-purpose algorithms independent of the perk vector module', () => {
    const source = makeImage(8, 8, (x) => (x < 4 ? OPAQUE_BLACK : OPAQUE_WHITE));
    expect(upscale(source, 16, 16, 'mitchell').width).toBe(16);
    expect(upscale(source, 16, 16, 'nearest').width).toBe(16);
    expect('upscalePerkSdf' in generalUpscaleModule).toBe(false);
    expect(upscalePerkSdf(source, 16, 16).width).toBe(16);
  });

  it('reports the smooth fallback for artwork without a traceable perk palette', () => {
    const source = makeImage(8, 8, () => OPAQUE_WHITE);
    expect(upscalePerkSdfWithStatus(source, 16, 16).method).toBe('smooth');
    expect(upscalePerkSdf(source, 16, 16).width).toBe(16);
  });
});

describe('upscale — mobile-safe Anime4K WebGL2', () => {
  it('accepts half-float targets and reads the clamped output from RGBA8', () => {
    const fake = createFakeWebgl();
    useFakeWebgl(fake);
    const source = makeImage(8, 8, () => OPAQUE_WHITE);

    const out = upscaleAnime4k(source, 16, 16);

    expect(out).not.toBeNull();
    expect(out?.width).toBe(16);
    expect(fake.readPixelsCalls).toHaveLength(1);
    expect(fake.readPixelsCalls[0]?.format).toBe(fake.gl.RGBA);
    expect(fake.readPixelsCalls[0]?.type).toBe(fake.gl.UNSIGNED_BYTE);
    expect(fake.readPixelsCalls[0]?.pixels).toBeInstanceOf(Uint8Array);
    expect(out?.data[0]).toBe(128);
  });

  it('retries engine initialization after an unsupported or transient context', () => {
    const unavailable = createFakeWebgl([]);
    const available = createFakeWebgl();
    useFakeWebgl(unavailable, available);
    const source = makeImage(8, 8, () => OPAQUE_WHITE);

    expect(upscaleAnime4k(source, 16, 16)).toBeNull();
    expect(upscaleAnime4k(source, 16, 16)).not.toBeNull();
  });

  it('falls back when the RGBA16F framebuffer is incomplete', () => {
    const incomplete = createFakeWebgl(['EXT_color_buffer_half_float'], 0x8cd6);
    useFakeWebgl(incomplete);
    const source = makeImage(8, 8, () => OPAQUE_WHITE);

    expect(upscaleAnime4k(source, 16, 16)).toBeNull();
  });

  it('rebuilds the engine after its WebGL context is lost', () => {
    const first = createFakeWebgl();
    const second = createFakeWebgl();
    useFakeWebgl(first, second);
    const source = makeImage(8, 8, () => OPAQUE_WHITE);

    expect(upscaleAnime4k(source, 16, 16)).not.toBeNull();
    expect(createdCanvas?.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))).toBe(
      false,
    );
    expect(upscaleAnime4k(source, 16, 16)).not.toBeNull();
    expect(second.readPixelsCalls).toHaveLength(1);
  });
});

describe('upscale — anime4k graceful null fallback', () => {
  it('returns null when WebGL2 is unavailable (Node/jsdom)', () => {
    useFakeWebgl();
    const source = makeImage(8, 8, () => OPAQUE_WHITE);
    expect(upscaleAnime4k(source, 16, 16)).toBeNull();
  });

  it('returns null for a no-op (target equals source)', () => {
    const source = makeImage(8, 8, () => OPAQUE_WHITE);
    expect(upscaleAnime4k(source, 8, 8)).toBeNull();
  });
});
