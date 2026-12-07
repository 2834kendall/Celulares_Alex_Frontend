/// <reference lib="webworker" />
/**
 * Face worker (SGRH-130): runs MediaPipe (face and hand detectors), face-api
 * (TensorFlow.js) and onnxruntime off the main thread, so preparing and
 * running them no longer freezes the page.
 *
 * It runs the same loaders and the same models as the page would (see
 * embedding.ts and antispoof.ts); only the thread changes. Verified in a
 * production build: same descriptor to the sixth decimal, GPU (WebGL) backend
 * through OffscreenCanvas, and no long tasks left on the page.
 */
import type { WorkerRequest, WorkerResponse } from './faceWorkerProtocol'
import { embedHere, loadEmbeddingModelHere } from './embedding'
import { antispoofInput, loadAntispoofModelHere, runAntispoofHere } from './antispoof'
import { cropFace, sampleEyeShade } from './framePixels'
import { getFaceLandmarker } from './faceLandmarker'
import { getHandLandmarker } from './handLandmarker'
import { FACE_LIMIT } from './faceLimit'

declare const self: DedicatedWorkerGlobalScope

let faceapiReady: Promise<void> | null = null

/** The frame the face detector saw last; the hand check runs on the same one. */
let lastFrame: ImageBitmap | null = null

function currentFrame(): ImageBitmap {
  if (!lastFrame) throw new Error('No hay cuadro para analizar.')
  return lastFrame
}

function keepFrame(frame: ImageBitmap) {
  lastFrame?.close()
  lastFrame = frame
}

/**
 * face-api looks for window and document to decide where it runs, and finds
 * neither in a worker. It is given the worker's own canvas, image data and
 * fetch instead; it never needs images or video here, only canvases.
 */
function prepareFaceapi(): Promise<void> {
  faceapiReady ??= import('@vladmandic/face-api').then((faceapi) => {
    class NoElement {}
    faceapi.env.setEnv({
      Canvas: OffscreenCanvas,
      CanvasRenderingContext2D: OffscreenCanvasRenderingContext2D,
      Image: NoElement,
      ImageData,
      Video: NoElement,
      createCanvasElement: () => new OffscreenCanvas(1, 1),
      createImageElement: () => new NoElement(),
      createVideoElement: () => new NoElement(),
      fetch: (url: string, init?: RequestInit) => fetch(url, init),
      readFile: () => Promise.reject(new Error('No file system in the face worker.')),
    } as unknown as Parameters<typeof faceapi.env.setEnv>[0])
  })
  return faceapiReady
}

async function handle(request: WorkerRequest): Promise<unknown> {
  switch (request.type) {
    case 'face:load':
      await getFaceLandmarker(FACE_LIMIT)
      return null
    case 'hand:load':
      await getHandLandmarker()
      return null
    case 'face:detect': {
      // The page sends one frame at a time; the previous one is released here,
      // or right away if this detection fails.
      try {
        const detector = await getFaceLandmarker(FACE_LIMIT)
        keepFrame(request.frame)
        // Only the landmarks travel back: the rest of the result is unused.
        return {
          faceLandmarks: detector.detectForVideo(request.frame, request.timestamp).faceLandmarks,
        }
      } catch (err) {
        if (lastFrame === request.frame) lastFrame = null
        request.frame.close()
        throw err
      }
    }
    case 'frame:shade':
      return sampleEyeShade(currentFrame(), request.landmarks)
    case 'frame:crop':
      // Only the pixels travel back; the page builds its own canvas.
      return (
        cropFace(currentFrame(), request.width, request.height, request.landmarks)?.pixels ?? null
      )
    case 'frame:spoof': {
      // Read before the first await: a later frame may arrive meanwhile.
      const input = antispoofInput(currentFrame(), request.landmarks, request.width, request.height)
      return input ? runAntispoofHere(input) : null
    }
    case 'hand:detect': {
      if (!lastFrame) throw new Error('No hay cuadro para revisar las manos.')
      const detector = await getHandLandmarker()
      return detector.detectForVideo(lastFrame, request.timestamp).landmarks ?? []
    }
    case 'embed:load':
      await prepareFaceapi()
      return loadEmbeddingModelHere()
    case 'embed': {
      await prepareFaceapi()
      const canvas = new OffscreenCanvas(request.width, request.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('OffscreenCanvas sin contexto 2d.')
      ctx.putImageData(new ImageData(request.pixels, request.width, request.height), 0, 0)
      return embedHere(canvas)
    }
    case 'spoof:load':
      return loadAntispoofModelHere()
    case 'spoof':
      return runAntispoofHere(request.tensor)
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest & { id: number }>) => {
  const { id } = event.data
  handle(event.data).then(
    (value) => self.postMessage({ id, ok: true, value } satisfies WorkerResponse),
    (err: unknown) =>
      self.postMessage({
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      } satisfies WorkerResponse)
  )
}
