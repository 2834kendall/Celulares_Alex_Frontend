import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import { discardFaceLandmarker, getFaceLandmarker } from './faceLandmarker'
import { FACE_LIMIT } from './faceLimit'
import { abandonFaceWorker, type FaceWorker } from './faceWorkerClient'
import { getHandLandmarker } from './handLandmarker'

/**
 * The face and hand detectors as the scan uses them (SGRH-130), wherever they
 * run. In the worker, each analyzed frame travels as an ImageBitmap and the
 * page keeps its own copy, so crops and checks use the very frame that was
 * analyzed. On the page, they are the same MediaPipe calls as always.
 */
export interface FaceDetection {
  faceLandmarks: NormalizedLandmark[][]
}

export interface FaceDetectors {
  /** Frames must be ImageBitmaps (sent to the worker) instead of the video. */
  inWorker: boolean
  detectFace(frame: TexImageSource, timestamp: number): Promise<FaceDetection>
  /** Hands in the frame just given to detectFace; null without the hand model. */
  detectHands:
    ((frame: TexImageSource, timestamp: number) => Promise<NormalizedLandmark[][]>) | null
  /** Throws away a detector that failed, so the next scan starts clean. */
  discard(): Promise<void>
}

type FaceLandmarker = Awaited<ReturnType<typeof getFaceLandmarker>>
type HandLandmarker = Awaited<ReturnType<typeof getHandLandmarker>>

export function pageDetectors(face: FaceLandmarker, hand: HandLandmarker | null): FaceDetectors {
  return {
    inWorker: false,
    detectFace: async (frame, timestamp) => face.detectForVideo(frame, timestamp),
    detectHands: hand
      ? async (frame, timestamp) => hand.detectForVideo(frame, timestamp).landmarks ?? []
      : null,
    discard: () => discardFaceLandmarker(FACE_LIMIT),
  }
}

export function workerDetectors(worker: FaceWorker, withHands: boolean): FaceDetectors {
  return {
    inWorker: true,
    // Not transferred: the page still needs its frame for the crops.
    detectFace: (frame, timestamp) =>
      worker.call<FaceDetection>({ type: 'face:detect', frame: frame as ImageBitmap, timestamp }),
    detectHands: withHands
      ? (_frame, timestamp) =>
          worker.call<NormalizedLandmark[][]>({ type: 'hand:detect', timestamp })
      : null,
    // A failing worker is left for good: the next scan loads on the page.
    discard: async () => abandonFaceWorker(),
  }
}
