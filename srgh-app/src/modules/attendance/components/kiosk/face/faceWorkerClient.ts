/**
 * Main-thread side of the face worker (SGRH-130).
 *
 * Preparing face-api (TensorFlow.js) and onnxruntime blocked the page for
 * seconds on weak devices, because their first inference compiles GPU and
 * WASM code on the thread that also paints the screen. In a worker that work
 * still happens, but the page keeps responding.
 *
 * The worker is an optimization, never a requirement: without Worker or
 * OffscreenCanvas, with NEXT_PUBLIC_FACE_WORKER=off, or as soon as the worker
 * fails in any way, `getFaceWorker` returns null and callers run the same
 * models on the main thread, exactly as before.
 */
import type { WorkerRequest, WorkerResponse } from './faceWorkerProtocol'

/** A run that takes longer than this is treated as a worker failure. */
const RUN_TIMEOUT_MS = 10_000

type Pending = {
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
  timer?: ReturnType<typeof setTimeout>
}

export interface FaceWorker {
  call<T>(request: WorkerRequest, transfer?: Transferable[]): Promise<T>
}

let instance: FaceWorker | null | undefined
let broken = false
let createWorker: (() => Worker) | null = null
/** Stops the running worker and rejects what it still owes. */
let shutDown: ((reason: unknown) => void) | null = null

/**
 * Registered by faceWorkerFactory.ts, which only the page imports. Keeping
 * the `new Worker(new URL(...))` out of this module matters: the worker itself
 * imports this module (through embedding.ts and antispoof.ts), and a worker
 * bundle that references its own entry sent the production build into a loop.
 */
export function setFaceWorkerFactory(factory: () => Worker): void {
  createWorker = factory
}

function supported(): boolean {
  return (
    process.env.NEXT_PUBLIC_FACE_WORKER !== 'off' &&
    typeof window !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap === 'function'
  )
}

/** Marks the worker as unusable: every later call runs on the main thread. */
export function abandonFaceWorker(): void {
  broken = true
  // Frees the worker's models and GPU memory; the page loads its own.
  shutDown?.(new Error('Face worker abandoned'))
}

export function getFaceWorker(): FaceWorker | null {
  if (broken || !createWorker || !supported()) return null
  if (instance !== undefined) return instance

  let worker: Worker
  try {
    worker = createWorker()
  } catch {
    broken = true
    instance = null
    return null
  }

  const pending = new Map<number, Pending>()
  let nextId = 1

  const failAll = (reason: unknown) => {
    broken = true
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(reason)
    }
    pending.clear()
    worker.terminate()
    shutDown = null
  }
  shutDown = failAll

  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const { id } = event.data
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    clearTimeout(entry.timer)
    if (event.data.ok) entry.resolve(event.data.value)
    else entry.reject(new Error(event.data.error))
  }
  worker.onerror = (event) => {
    event.preventDefault?.()
    failAll(new Error(`Face worker error: ${event.message}`))
  }
  worker.onmessageerror = () => failAll(new Error('Face worker message error'))

  instance = {
    call<T>(request: WorkerRequest, transfer: Transferable[] = []) {
      if (broken) return Promise.reject(new Error('Face worker abandoned'))
      const id = nextId++
      return new Promise<T>((resolve, reject) => {
        const entry: Pending = { resolve: resolve as (value: unknown) => void, reject }
        // Loading has its own deadline in FaceScan; every run gets one here.
        if (!request.type.endsWith(':load')) {
          entry.timer = setTimeout(() => {
            pending.delete(id)
            failAll(new Error(`Face worker ${request.type} timed out`))
            reject(new Error(`Face worker ${request.type} timed out`))
          }, RUN_TIMEOUT_MS)
        }
        pending.set(id, entry)
        worker.postMessage({ ...request, id }, transfer)
      })
    },
  }
  return instance
}

/**
 * Runs `remote` in the worker when there is one, and `local` otherwise. If the
 * worker fails, it is abandoned and this call (and every later one) runs
 * `local`, so a worker problem never costs a scan.
 */
export async function inWorkerOr<T>(
  remote: (worker: FaceWorker) => Promise<T>,
  local: () => Promise<T>
): Promise<T> {
  const worker = getFaceWorker()
  if (!worker) return local()
  try {
    return await remote(worker)
  } catch {
    abandonFaceWorker()
    return local()
  }
}

/** Test hook: forget the current worker and its failure state. */
export function resetFaceWorkerForTests(): void {
  instance = undefined
  broken = false
  shutDown = null
}
