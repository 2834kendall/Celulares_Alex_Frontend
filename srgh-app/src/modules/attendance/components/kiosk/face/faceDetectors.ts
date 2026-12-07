import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import { scoreRealness } from './antispoof'
import { cropFace, sampleEyeShade, type FrameImage } from './framePixels'
import { discardFaceLandmarker, getFaceLandmarker } from './faceLandmarker'
import { FACE_LIMIT } from './faceLimit'
import { abandonFaceWorker, type FaceWorker } from './faceWorkerClient'
import { getHandLandmarker } from './handLandmarker'

/**
 * The face and hand detectors as the scan uses them (SGRH-130), wherever they
 * run. In the worker, each analyzed frame is transferred as an ImageBitmap
 * and every read of it (detection, eyes, crop, liveness) happens there, on that
 * very frame. On the page, they are the same calls as always.
 */
export interface FaceDetection {
  faceLandmarks: NormalizedLandmark[][]
}

type Landmarks = { x: number; y: number }[]
type EyeShade = { right: number; left: number }

/** A face crop the page keeps: a canvas of its own and its pixels. */
export interface FaceCrop {
  canvas: HTMLCanvasElement
  pixels: ImageData
}

export interface FaceDetectors {
  /** Frames must be ImageBitmaps (sent to the worker) instead of the video. */
  inWorker: boolean
  detectFace(frame: TexImageSource, timestamp: number): Promise<FaceDetection>
  /** Hands in the frame just given to detectFace; null without the hand model. */
  detectHands:
    ((frame: TexImageSource, timestamp: number) => Promise<NormalizedLandmark[][]>) | null
  /** Eye-vs-skin brightness on the frame just analyzed. */
  eyeShade(frame: FrameImage, landmarks: Landmarks): Promise<EyeShade | null>
  /** The aligned face crop of the frame just analyzed. */
  crop(
    frame: FrameImage,
    width: number,
    height: number,
    landmarks: Landmarks
  ): Promise<FaceCrop | null>
  /** Liveness score of the face in the frame just analyzed. */
  realness(
    frame: FrameImage,
    landmarks: Landmarks,
    width: number,
    height: number
  ): Promise<number | null>
  /** Throws away a detector that failed, so the next scan starts clean. */
  discard(): Promise<void>
}

/** A page canvas holding `pixels`: what the page keeps of a crop. */
function canvasOf(pixels: ImageData): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = pixels.width
  canvas.height = pixels.height
  canvas.getContext('2d', { willReadFrequently: true })?.putImageData(pixels, 0, 0)
  return canvas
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
    eyeShade: async (frame, landmarks) => sampleEyeShade(frame, landmarks),
    crop: async (frame, width, height, landmarks) => {
      const crop = cropFace(frame, width, height, landmarks)
      return crop ? { canvas: crop.canvas as HTMLCanvasElement, pixels: crop.pixels } : null
    },
    realness: (frame, landmarks, width, height) => scoreRealness(frame, landmarks, width, height),
    discard: () => discardFaceLandmarker(FACE_LIMIT),
  }
}

export function workerDetectors(worker: FaceWorker, withHands: boolean): FaceDetectors {
  return {
    inWorker: true,
    // Transferred, not copied: every read of this frame happens in the worker
    // (the frame:* requests below), so the page never waits for the GPU.
    detectFace: (frame, timestamp) =>
      worker.call<FaceDetection>({ type: 'face:detect', frame: frame as ImageBitmap, timestamp }, [
        frame as ImageBitmap,
      ]),
    detectHands: withHands
      ? (_frame, timestamp) =>
          worker.call<NormalizedLandmark[][]>({ type: 'hand:detect', timestamp })
      : null,
    eyeShade: (_frame, landmarks) =>
      worker.call<EyeShade | null>({ type: 'frame:shade', landmarks }),
    crop: async (frame, width, height, landmarks) => {
      const pixels = await worker.call<ImageData | null>({
        type: 'frame:crop',
        landmarks,
        width,
        height,
      })
      return pixels ? { canvas: canvasOf(pixels), pixels } : null
    },
    // A liveness failure in the worker drops it, so the scan goes on with
    // the page instead of waiting for samples that never come.
    realness: (_frame, landmarks, width, height) =>
      worker
        .call<number | null>({ type: 'frame:spoof', landmarks, width, height })
        .catch((err: unknown) => {
          abandonFaceWorker()
          throw err
        }),
    // A failing worker is left for good: the next scan loads on the page.
    discard: async () => abandonFaceWorker(),
  }
}
