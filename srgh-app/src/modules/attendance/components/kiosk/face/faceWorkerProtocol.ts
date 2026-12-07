/** Messages between the page and the face worker (SGRH-130). */

export type WorkerRequest =
  | { type: 'face:load' }
  | { type: 'hand:load' }
  /**
   * One video frame for the face detector. The worker keeps it until the next
   * one, so `hand:detect` looks at exactly the same frame.
   */
  | { type: 'face:detect'; frame: ImageBitmap; timestamp: number }
  | { type: 'hand:detect'; timestamp: number }
  | { type: 'embed:load' }
  | { type: 'spoof:load' }
  /** RGBA pixels of the face crop, as getImageData returns them. */
  | { type: 'embed'; width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> }
  /** The preprocessed MiniFASNet input (see antispoof.ts `preprocess`). */
  | { type: 'spoof'; tensor: Float32Array }

export type WorkerResponse =
  { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string }
