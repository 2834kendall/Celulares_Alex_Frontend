/** Messages between the page and the face worker (SGRH-130). */

export type WorkerRequest =
  | { type: 'embed:load' }
  | { type: 'spoof:load' }
  /** RGBA pixels of the face crop, as getImageData returns them. */
  | { type: 'embed'; width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> }
  /** The preprocessed MiniFASNet input (see antispoof.ts `preprocess`). */
  | { type: 'spoof'; tensor: Float32Array }

export type WorkerResponse =
  { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string }
