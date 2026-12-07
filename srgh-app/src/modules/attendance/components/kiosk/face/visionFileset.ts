import type { FilesetResolver } from '@mediapipe/tasks-vision'
import { evictModel, MODEL_CACHE_ENABLED } from './modelCache'
import { FACE_MODELS_BASE } from './modelPaths'

/**
 * MediaPipe's WASM runtime for the face and hand detectors (SGRH-130).
 *
 * The runtime loads from its versioned URL, not from the model cache: fed as
 * bytes, Chrome could not keep its compiled code between visits and compiled
 * the 11 MB binary again every time, which cost weak devices many seconds.
 * The URL is immutable and served compressed (about 2 MB), so the browser's
 * HTTP cache keeps it. Only the models go through the model cache.
 *
 * `release` and `evict` stay for the callers; there is nothing to free.
 */
type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>

export const VISION_WASM_PATH = `${FACE_MODELS_BASE}/mediapipe-wasm`

export interface VisionFileset {
  fileset: WasmFileset
  release: () => void
  evict: () => Promise<void>
}

export async function createVisionFileset(): Promise<VisionFileset> {
  const { FilesetResolver } = await import('@mediapipe/tasks-vision')
  const fileset = await FilesetResolver.forVisionTasks(VISION_WASM_PATH)
  // A copy stored by an earlier build of this change is no longer read.
  if (MODEL_CACHE_ENABLED) void evictModel(fileset.wasmBinaryPath)
  return { fileset, release: () => {}, evict: async () => {} }
}
