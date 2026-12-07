import type { FilesetResolver } from '@mediapipe/tasks-vision'
import { evictModel, loadModelBytes, MODEL_CACHE_ENABLED } from './modelCache'
import { FACE_MODELS_BASE } from './modelPaths'

/**
 * MediaPipe's WASM runtime for the face and hand detectors (SGRH-130).
 *
 * The binary (11 MB) is above what the browser's HTTP cache keeps per file,
 * so it was downloaded again on every visit, and twice in enrollment (once per
 * detector). FilesetResolver still picks the build this device can run (SIMD
 * or not); its bytes then come from the model cache and reach MediaPipe as an
 * object URL, which its loader uses as is for the `.wasm` file.
 *
 * The URL is only needed while a detector is being created: `release` frees
 * it right after. If anything about the cached path fails, the plain URL
 * fileset is returned, exactly as before.
 */
type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>

export const VISION_WASM_PATH = `${FACE_MODELS_BASE}/mediapipe-wasm`

export interface VisionFileset {
  fileset: WasmFileset
  /** Frees the object URL. Call once the detector exists (or failed). */
  release: () => void
  /** Forgets the cached binary so the next attempt downloads it again. */
  evict: () => Promise<void>
}

export async function createVisionFileset(): Promise<VisionFileset> {
  const { FilesetResolver } = await import('@mediapipe/tasks-vision')
  const fileset = await FilesetResolver.forVisionTasks(VISION_WASM_PATH)
  const plain: VisionFileset = { fileset, release: () => {}, evict: async () => {} }
  if (!MODEL_CACHE_ENABLED || typeof URL.createObjectURL !== 'function') return plain

  const binaryPath = fileset.wasmBinaryPath
  try {
    const bytes = await loadModelBytes(binaryPath)
    const objectUrl = URL.createObjectURL(
      new Blob([bytes as BlobPart], { type: 'application/wasm' })
    )
    return {
      fileset: { ...fileset, wasmBinaryPath: objectUrl },
      release: () => URL.revokeObjectURL(objectUrl),
      evict: () => evictModel(binaryPath),
    }
  } catch {
    return plain
  }
}
