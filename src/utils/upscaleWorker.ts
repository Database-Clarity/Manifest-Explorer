import { resampleCpu, type CpuUpscaleMethod, type CpuUpscaleMode, type RgbaImage } from './upscale';

export interface UpscaleWorkerRequest {
  source: RgbaImage;
  width: number;
  height: number;
  mode: CpuUpscaleMode;
}

export type UpscaleWorkerResponse =
  | { method: CpuUpscaleMethod; blob: Blob }
  | { method: CpuUpscaleMethod; image: RgbaImage }
  | { error: string };

const worker = self as unknown as DedicatedWorkerGlobalScope;

async function encodePng(image: RgbaImage): Promise<Blob | null> {
  if (typeof OffscreenCanvas === 'undefined') return null;
  try {
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    if (!context || typeof canvas.convertToBlob !== 'function') return null;
    context.putImageData(
      new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height),
      0, 0,
    );
    return await canvas.convertToBlob({ type: 'image/png' });
  } catch {
    return null;
  }
}

worker.onmessage = async (event: MessageEvent<UpscaleWorkerRequest>) => {
  const { source, width, height, mode } = event.data;
  try {
    const { image, method } = await resampleCpu(source, width, height, mode);
    const blob = await encodePng(image);
    if (blob) {
      worker.postMessage({ method, blob } satisfies UpscaleWorkerResponse);
    } else {
      worker.postMessage({ method, image } satisfies UpscaleWorkerResponse, [
        image.data.buffer as ArrayBuffer,
      ]);
    }
  } catch (error) {
    worker.postMessage({
      error: error instanceof Error ? error.message : String(error),
    } satisfies UpscaleWorkerResponse);
  }
};
