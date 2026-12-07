import type { FaceLandmarker } from '@mediapipe/tasks-vision'
import { evictModel, loadModelBytes, MODEL_CACHE_ENABLED } from './modelCache'
import { FACE_MODELS_BASE } from './modelPaths'
import { createVisionFileset } from './visionFileset'
import { blankCanvas, warmUp } from './warmUp'

/**
 * Carga perezosa y unica del Face Landmarker de MediaPipe. Los assets se
 * sirven desde /public (copiados por scripts/setup-face-assets.mjs): el
 * kiosco no depende de ningun CDN en runtime — si la tablet pierde internet
 * despues del primer load, el modelo ya esta en cache del navegador.
 *
 * runningMode VIDEO: los landmarks alimentan el recorte del rostro, los
 * controles de calidad (quality.ts) y el clasificador anti-spoofing
 * (antispoof.ts).
 */

const MODEL_PATH = `${FACE_MODELS_BASE}/face_landmarker.task`

/**
 * El kiosco y el registro comparten la instancia de dos rostros para que
 * precargar el modelo no duplique el trabajo ni el uso de memoria.
 */
const landmarkerPromises = new Map<number, Promise<FaceLandmarker>>()
let infoLogsSilenced = false

/**
 * El runtime WASM de MediaPipe manda TODA su salida por console.error, incluido
 * lo meramente informativo ("INFO: Created TensorFlow Lite XNNPACK delegate for
 * CPU", que es el log normal de arranque del motor). El overlay de desarrollo
 * de Next.js convierte cualquier console.error en un dialogo a pantalla
 * completa, asi que ese aviso benigno interrumpia el kiosco en cada carga y se
 * leia como una falla del reconocimiento facial.
 *
 * Se descartan SOLO las lineas que empiezan con "INFO:". Cualquier otra cosa
 * —errores reales de MediaPipe incluidos— sigue llegando a la consola intacta.
 */
function silenceMediapipeInfoLogs() {
  if (infoLogsSilenced || typeof window === 'undefined') return
  infoLogsSilenced = true

  const original = console.error
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('INFO:')) return
    original(...args)
  }
}

export function getFaceLandmarker(maxFaces = 1): Promise<FaceLandmarker> {
  let landmarkerPromise = landmarkerPromises.get(maxFaces)
  if (!landmarkerPromise) {
    silenceMediapipeInfoLogs()
    landmarkerPromise = (async () => {
      // MediaPipe entra por import dinamico, no estatico: al evaluarse toca
      // APIs que solo existen en el navegador, y el arbol del kiosco tambien
      // se evalua en el servidor al renderizar. Con el import arriba, /kiosco
      // reventaba en el SSR antes de montar nada.
      const { FaceLandmarker } = await import('@mediapipe/tasks-vision')
      // SGRH-130: runtime and model come from the model cache when it is on,
      // so they are downloaded once per version instead of on every visit.
      const vision = await createVisionFileset()
      const model = MODEL_CACHE_ENABLED ? await loadModelBytes(MODEL_PATH).catch(() => null) : null
      const create = (delegate: 'GPU' | 'CPU') =>
        FaceLandmarker.createFromOptions(vision.fileset, {
          // A copy per attempt: the CPU retry must not get a buffer the first
          // attempt already consumed.
          baseOptions: model
            ? { modelAssetBuffer: model.slice(), delegate }
            : { modelAssetPath: MODEL_PATH, delegate },
          // In the face worker there is no document: MediaPipe draws on its
          // own OffscreenCanvas to use the GPU there (SGRH-130).
          ...(typeof document === 'undefined' && { canvas: new OffscreenCanvas(1, 1) }),
          runningMode: 'VIDEO',
          numFaces: maxFaces,
          outputFaceBlendshapes: false,
        })
      let detector: FaceLandmarker
      try {
        try {
          detector = await create('GPU')
        } catch {
          // Some devices block hardware acceleration. Keep the same model and
          // capture policy, using MediaPipe's WASM CPU delegate instead.
          detector = await create('CPU')
        }
      } catch (err) {
        // Stored bytes the runtime refused must not fail every later visit.
        await Promise.all([vision.evict(), model ? evictModel(MODEL_PATH) : null])
        throw err
      } finally {
        vision.release()
      }
      // Ver warmUp.ts: el primer detectForVideo compila y bloquea segundos.
      // Timestamp 1: el loop despues usa performance.now(), siempre mayor.
      await warmUp(() => detector.detectForVideo(blankCanvas(), 1))
      return detector
    })().catch((err) => {
      // Si fallo la carga (assets ausentes, WebGL bloqueado), el siguiente
      // intento debe poder reintentar en vez de heredar la promesa rota.
      if (landmarkerPromises.get(maxFaces) === landmarkerPromise) {
        landmarkerPromises.delete(maxFaces)
      }
      throw err
    })
    landmarkerPromises.set(maxFaces, landmarkerPromise)
  }
  return landmarkerPromise
}

export async function discardFaceLandmarker(maxFaces: number): Promise<void> {
  const pending = landmarkerPromises.get(maxFaces)
  landmarkerPromises.delete(maxFaces)
  try {
    const detector = await pending
    detector?.close()
  } catch {
    // El siguiente intento debe poder cargar otro detector aunque falle el cierre.
  }
}
