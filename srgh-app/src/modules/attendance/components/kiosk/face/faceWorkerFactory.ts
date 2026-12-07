/**
 * Tells faceWorkerClient how to start the face worker (SGRH-130). Imported for
 * its side effect by FaceScan.tsx only, never by code the worker runs: see
 * setFaceWorkerFactory.
 */
import { setFaceWorkerFactory } from './faceWorkerClient'

setFaceWorkerFactory(
  () => new Worker(new URL('./face.worker.ts', import.meta.url), { type: 'module' })
)
