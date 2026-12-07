import { FACE_INPUT_SIZE } from '@/modules/attendance/lib/face/model'
import { eyeTiltAngle, faceCropBox } from './landmarks'
import { eyeShade } from './quality'

/**
 * The pixel work of a scan step (SGRH-130): the eye check, the face crop and
 * the liveness input. The page and the face worker run these very functions
 * on the very same frame, so moving the work to the worker cannot change a
 * number: only the kind of canvas differs (a page canvas or an
 * OffscreenCanvas), and both are read back in software
 * (willReadFrequently).
 *
 * Reading pixels from a video frame waits for the GPU. On a weak PC, with the
 * GPU busy running the models, that wait froze the page for up to two
 * seconds; in the worker it only delays the worker.
 */

export type FrameImage = CanvasImageSource & { width?: number; height?: number }
type AnyCanvas = HTMLCanvasElement | OffscreenCanvas
type AnyContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** A canvas where this code runs: the page has a document, the worker does not. */
export function createCanvas(width: number, height: number): AnyCanvas {
  if (typeof document === 'undefined') return new OffscreenCanvas(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function readableContext(canvas: AnyCanvas): AnyContext | null {
  return canvas.getContext('2d', { willReadFrequently: true }) as AnyContext | null
}

/** Size of the reduced copy the eye check reads. */
export const SHADE_SIZE = { w: 160, h: 120 }

let shadeCanvas: AnyCanvas | null = null

/** Brillo de ojos vs piel sobre una copia chica del cuadro. */
export function sampleEyeShade(
  frame: FrameImage,
  landmarks: { x: number; y: number }[]
): { right: number; left: number } | null {
  shadeCanvas ??= createCanvas(SHADE_SIZE.w, SHADE_SIZE.h)
  const ctx = readableContext(shadeCanvas)
  if (!ctx) return null
  try {
    ctx.drawImage(frame, 0, 0, SHADE_SIZE.w, SHADE_SIZE.h)
    return eyeShade(ctx.getImageData(0, 0, SHADE_SIZE.w, SHADE_SIZE.h), landmarks)
  } catch {
    return null
  }
}

/**
 * Recorte alineado del rostro, listo para el modelo de embeddings: los ojos se
 * nivelan antes de recortar, porque face-api.js espera un chip alineado (igual
 * que dlib), no un bounding-box crudo — ver eyeTiltAngle en landmarks.ts.
 * Returns its pixels too: the page keeps the crop as a canvas of its own.
 */
export function cropFace(
  frame: FrameImage,
  frameWidth: number,
  frameHeight: number,
  landmarks: { x: number; y: number }[]
): { canvas: AnyCanvas; pixels: ImageData } | null {
  const box = faceCropBox(landmarks, frameWidth, frameHeight)
  const angle = eyeTiltAngle(landmarks, frameWidth, frameHeight)
  if (!box || angle === null) return null

  const canvas = createCanvas(FACE_INPUT_SIZE, FACE_INPUT_SIZE)
  const ctx = readableContext(canvas)
  if (!ctx) return null

  const centerX = box.x + box.size / 2
  const centerY = box.y + box.size / 2
  ctx.save()
  ctx.translate(FACE_INPUT_SIZE / 2, FACE_INPUT_SIZE / 2)
  ctx.rotate(-angle)
  ctx.drawImage(
    frame,
    centerX - box.size / 2,
    centerY - box.size / 2,
    box.size,
    box.size,
    -FACE_INPUT_SIZE / 2,
    -FACE_INPUT_SIZE / 2,
    FACE_INPUT_SIZE,
    FACE_INPUT_SIZE
  )
  ctx.restore()
  return { canvas, pixels: ctx.getImageData(0, 0, FACE_INPUT_SIZE, FACE_INPUT_SIZE) }
}
