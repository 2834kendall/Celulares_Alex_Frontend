import type { HandLandmarker } from '@mediapipe/tasks-vision'
import { loadModelBytes } from './modelCache'
import { FACE_MODELS_BASE } from './modelPaths'
import { createVisionFileset } from './visionFileset'
import { blankCanvas, warmUp } from './warmUp'

/**
 * Carga perezosa y unica del Hand Landmarker de MediaPipe (SGRH-117). Solo lo
 * usa el REGISTRO del rostro: detecta una mano sobre la cara, que el Face
 * Landmarker no ve (ajusta los puntos del rostro igual) y la prueba de vida
 * tampoco (una mano es piel real). Sin esto, una captura con la cara tapada
 * quedaba guardada como el rostro de la persona.
 *
 * Mismo runtime WASM que faceLandmarker.ts; el modelo se sirve desde /public y
 * scripts/setup-face-assets.mjs lo verifica por SHA-256.
 */

const MODEL_PATH = `${FACE_MODELS_BASE}/hand_landmarker.task`

let handPromise: Promise<HandLandmarker> | null = null

export function getHandLandmarker(): Promise<HandLandmarker> {
  if (!handPromise) {
    handPromise = (async () => {
      // Import dinamico por la misma razon que en faceLandmarker.ts: MediaPipe
      // toca APIs del navegador al evaluarse y rompe el SSR.
      const { HandLandmarker } = await import('@mediapipe/tasks-vision')
      // Same runtime as the face detector, from the model cache (SGRH-130).
      const vision = await createVisionFileset()
      // 7,8 MB: por encima del tope de la caché HTTP de varios navegadores, asi
      // que se guarda aparte (ver modelCache.ts).
      const model = await loadModelBytes(MODEL_PATH)
      const create = (delegate: 'GPU' | 'CPU') =>
        HandLandmarker.createFromOptions(vision.fileset, {
          // Copia por intento: el reintento en CPU no debe recibir un buffer que
          // el primero ya haya consumido.
          baseOptions: { modelAssetBuffer: model.slice(), delegate },
          // In the face worker there is no document: MediaPipe draws on its
          // own OffscreenCanvas to use the GPU there (SGRH-130).
          ...(typeof document === 'undefined' && { canvas: new OffscreenCanvas(1, 1) }),
          runningMode: 'VIDEO',
          numHands: 2,
        })
      let detector: HandLandmarker
      try {
        try {
          detector = await create('GPU')
        } catch {
          detector = await create('CPU')
        }
      } catch (err) {
        await vision.evict()
        throw err
      } finally {
        vision.release()
      }
      // Ver warmUp.ts: el primer detectForVideo compila y bloquea segundos.
      await warmUp(() => detector.detectForVideo(blankCanvas(), 1))
      return detector
    })().catch((err) => {
      handPromise = null
      throw err
    })
  }
  return handPromise
}
