import { FACE_EMBEDDING_DIM, FACE_INPUT_SIZE } from '@/modules/attendance/lib/face/model'
import { inWorkerOr } from './faceWorkerClient'
import { evictModel, loadModelBytes, MODEL_CACHE_ENABLED } from './modelCache'
import { FACE_MODELS_BASE } from './modelPaths'
import { computeTestEmbedding } from './testEmbedding'
import { blankCanvas, warmUp } from './warmUp'

/**
 * Embedding facial con la red de reconocimiento de face-api.js (fork
 * mantenido @vladmandic/face-api) via TensorFlow.js. La imagen recortada del
 * rostro NUNCA sale de esta funcion: entra como un canvas y sale como un
 * arreglo de 128 numeros. El unico dato que viaja al servidor es ese vector,
 * y ademas cifrado (faceCrypto).
 *
 * Procedencia de los pesos (verificada antes de usarlos, no son de un repo
 * cualquiera): entrenados por davisking (creador de dlib) bajo Boost
 * Software License 1.0 — uso comercial permitido —, empaquetados para el
 * navegador por face-api.js (MIT, con confirmacion explicita del mantenedor
 * de que el uso comercial esta permitido). @vladmandic/face-api es el fork
 * activamente mantenido (el original quedo abandonado en 2020).
 *
 * Modo de prueba (NEXT_PUBLIC_FACE_TEST_MODE=true): salta el modelo real y
 * usa computeTestEmbedding (testEmbedding.ts) — un calculo determinista de
 * luminancia, NO reconocimiento facial real. Sirve de respaldo si faltan los
 * archivos de pesos (public/models/face-api/). Jamas debe activarse en
 * produccion.
 */

const MODEL_URL = `${FACE_MODELS_BASE}/face-api`
const MANIFEST_URL = `${MODEL_URL}/face_recognition_model-weights_manifest.json`

type Faceapi = typeof import('@vladmandic/face-api')

interface WeightsGroup {
  paths: string[]
  weights: Parameters<Faceapi['tf']['io']['decodeWeights']>[1]
}

/**
 * Loads the recognition weights from the model cache (SGRH-130). Same files
 * and same decoding as `loadFromUri` (which fetches the manifest and the .bin
 * and runs them through tf.io.decodeWeights); only the bytes come from the
 * cache, so the 6.4 MB file is downloaded once per version.
 */
async function loadWeightsFromCache(faceapi: Faceapi): Promise<void> {
  const manifest = JSON.parse(
    new TextDecoder().decode(await loadModelBytes(MANIFEST_URL))
  ) as WeightsGroup[]
  const urls = manifest.flatMap((group) => group.paths.map((path) => `${MODEL_URL}/${path}`))
  const parts = await Promise.all(urls.map((url) => loadModelBytes(url)))

  const weights = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    weights.set(part, offset)
    offset += part.byteLength
  }

  try {
    const map = faceapi.tf.io.decodeWeights(
      weights.buffer,
      manifest.flatMap((group) => group.weights)
    )
    faceapi.nets.faceRecognitionNet.loadFromWeightMap(map)
  } catch (err) {
    await Promise.all([MANIFEST_URL, ...urls].map((url) => evictModel(url)))
    throw err
  }
}
const TEST_MODE = process.env.NEXT_PUBLIC_FACE_TEST_MODE === 'true'

let modelLoadPromise: Promise<void> | null = null
let faceapiPromise: Promise<typeof import('@vladmandic/face-api')> | null = null

/**
 * face-api entra por import dinamico, no estatico: arrastra TensorFlow.js,
 * que al evaluarse toca APIs que solo existen en el navegador, y el arbol del
 * kiosco tambien se evalua en el servidor al renderizar. Con el import arriba,
 * /kiosco reventaba en el SSR ("this.util.TextEncoder is not a constructor")
 * antes de montar nada.
 */
function getFaceapi(): Promise<typeof import('@vladmandic/face-api')> {
  if (!faceapiPromise) {
    faceapiPromise = import('@vladmandic/face-api').catch((err) => {
      faceapiPromise = null
      throw err
    })
  }
  return faceapiPromise
}

/** Loads and warms the recognition model in this thread (page or worker). */
export function loadEmbeddingModelHere(): Promise<void> {
  if (!modelLoadPromise) {
    modelLoadPromise = getFaceapi()
      .then(async (faceapi) => {
        if (MODEL_CACHE_ENABLED) {
          // Any trouble with the cached path falls back to the usual loading.
          await loadWeightsFromCache(faceapi).catch(() =>
            faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
          )
        } else {
          await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        }
        // Ver warmUp.ts: la primera pasada de TensorFlow.js compila sus
        // shaders; sin esto, "Procesando…" tardaba segundos al terminar.
        await warmUp(() => faceapi.computeFaceDescriptor(blankCanvas(FACE_INPUT_SIZE)))
      })
      .catch((err) => {
        modelLoadPromise = null
        throw err
      })
  }
  return modelLoadPromise
}

/**
 * Precarga el modelo (para pagar el costo al abrir el kiosco, no al marcar).
 * En el worker cuando hay uno, para que la pagina no se trabe (SGRH-130).
 */
export function preloadEmbeddingModel(): Promise<unknown> {
  if (TEST_MODE) return Promise.resolve()
  return inWorkerOr(
    (worker) => worker.call({ type: 'embed:load' }),
    () => loadEmbeddingModelHere()
  )
}

/** The raw descriptor of a face crop, computed in this thread. */
export async function embedHere(
  faceCanvas: HTMLCanvasElement | OffscreenCanvas
): Promise<number[]> {
  const faceapi = await getFaceapi()
  await loadEmbeddingModelHere()
  const raw = await faceapi.computeFaceDescriptor(faceCanvas as HTMLCanvasElement)
  const descriptor = Array.isArray(raw) ? raw[0] : raw
  return descriptor ? Array.from(descriptor as Float32Array) : []
}

/**
 * Calcula el embedding del recorte facial (canvas cuadrado ya escalado por
 * el llamador). face-api.js reescala internamente a los 150x150 que espera
 * su red — no hace falta preprocesar el tensor a mano.
 */
export async function computeEmbedding(faceCanvas: HTMLCanvasElement): Promise<number[]> {
  if (TEST_MODE) {
    const ctx = faceCanvas.getContext('2d')
    if (!ctx) throw new Error('Canvas sin contexto 2d.')
    const { data } = ctx.getImageData(0, 0, FACE_INPUT_SIZE, FACE_INPUT_SIZE)
    return computeTestEmbedding(data)
  }

  // SGRH-130: the worker gets the crop's pixels, puts them on an
  // OffscreenCanvas and runs the same model, so the vector is the same.
  const descriptor = await inWorkerOr(
    (worker) => {
      const ctx = faceCanvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('Canvas sin contexto 2d.')
      const { data } = ctx.getImageData(0, 0, faceCanvas.width, faceCanvas.height)
      return worker.call<number[]>(
        { type: 'embed', width: faceCanvas.width, height: faceCanvas.height, pixels: data },
        [data.buffer]
      )
    },
    () => embedHere(faceCanvas)
  )

  if (!descriptor || descriptor.length !== FACE_EMBEDDING_DIM) {
    throw new Error(
      `El modelo devolvió ${descriptor?.length ?? 0} dimensiones, esperaba ${FACE_EMBEDDING_DIM}.`
    )
  }

  // El descriptor viaja CRUDO, sin normalizar: la comparacion del servidor
  // es distancia euclidea (la metrica con la que dlib entreno esta red, con
  // su umbral canonico 0.6) y normalizar destruiria la magnitud que esa
  // metrica necesita — ver faceMath.ts.
  return descriptor
}
