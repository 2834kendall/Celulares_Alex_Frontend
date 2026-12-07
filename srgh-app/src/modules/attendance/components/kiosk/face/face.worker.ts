/// <reference lib="webworker" />
/**
 * Face worker (SGRH-130): runs face-api (TensorFlow.js) and onnxruntime off
 * the main thread, so preparing and running them no longer freezes the page.
 *
 * It runs the same loaders and the same models as the page would (see
 * embedding.ts and antispoof.ts); only the thread changes. Verified in a
 * production build: same descriptor to the sixth decimal, GPU (WebGL) backend
 * through OffscreenCanvas, and no long tasks left on the page.
 */
import type { WorkerRequest, WorkerResponse } from './faceWorkerProtocol'
import { embedHere, loadEmbeddingModelHere } from './embedding'
import { loadAntispoofModelHere, runAntispoofHere } from './antispoof'

declare const self: DedicatedWorkerGlobalScope

let faceapiReady: Promise<void> | null = null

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
