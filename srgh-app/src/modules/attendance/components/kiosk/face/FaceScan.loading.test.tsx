import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FaceScan, loadFaceModels, preloadFaceScanInBackground } from './FaceScan'

/**
 * SGRH-130: the models load one after another, with a paint between them, and
 * the scan stops waiting after a deadline instead of hanging forever.
 */
const mocks = vi.hoisted(() => ({
  order: [] as string[],
  landmarker: vi.fn(),
  antispoof: vi.fn(),
  embedding: vi.fn(),
  hands: vi.fn(),
  yieldToPaint: vi.fn(),
  reloadIfVersionGone: vi.fn(),
  worker: null as null | { call: ReturnType<typeof vi.fn> },
  abandon: vi.fn(),
}))

vi.mock('./faceLandmarker', () => ({
  getFaceLandmarker: mocks.landmarker,
  discardFaceLandmarker: vi.fn(),
}))
vi.mock('./handLandmarker', () => ({ getHandLandmarker: mocks.hands }))
vi.mock('./embedding', () => ({
  preloadEmbeddingModel: mocks.embedding,
  computeEmbedding: vi.fn(),
}))
vi.mock('./antispoof', () => ({
  preloadAntispoofModel: mocks.antispoof,
  scoreRealness: vi.fn(),
}))
vi.mock('./paint', () => ({ yieldToPaint: mocks.yieldToPaint }))
vi.mock('./versionGuard', () => ({ reloadIfVersionGone: mocks.reloadIfVersionGone }))
vi.mock('./faceWorkerFactory', () => ({}))
vi.mock('./faceWorkerClient', () => ({
  getFaceWorker: () => mocks.worker,
  abandonFaceWorker: () => {
    mocks.abandon()
    mocks.worker = null
  },
}))

const DETECTOR = { detectForVideo: vi.fn(() => ({ faceLandmarks: [['face']] })) }
const HANDS = { detectForVideo: vi.fn(() => ({ landmarks: [['hand']] })) }

function track(name: string, value?: unknown) {
  return async () => {
    mocks.order.push(name)
    return value
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.order = []
  mocks.landmarker.mockImplementation(track('landmarker', DETECTOR))
  mocks.antispoof.mockImplementation(track('antispoof'))
  mocks.embedding.mockImplementation(track('embedding'))
  mocks.hands.mockImplementation(track('hands', HANDS))
  mocks.yieldToPaint.mockImplementation(track('paint'))
  mocks.reloadIfVersionGone.mockResolvedValue(false)
  mocks.worker = null
})

describe('loadFaceModels', () => {
  it('loads the kiosk models one at a time, painting between them', async () => {
    const detectors = await loadFaceModels(false)

    expect(detectors.inWorker).toBe(false)
    expect(detectors.detectHands).toBeNull()
    await expect(detectors.detectFace('frame' as never, 5)).resolves.toEqual({
      faceLandmarks: [['face']],
    })
    expect(DETECTOR.detectForVideo).toHaveBeenCalledWith('frame', 5)
    expect(mocks.order).toEqual(['landmarker', 'paint', 'antispoof', 'paint', 'embedding'])
    expect(mocks.hands).not.toHaveBeenCalled()
  })

  it('adds the hand detector last, only for enrollment', async () => {
    const detectors = await loadFaceModels(true)

    await expect(detectors.detectHands!('frame' as never, 7)).resolves.toEqual([['hand']])
    expect(HANDS.detectForVideo).toHaveBeenCalledWith('frame', 7)
    expect(mocks.order).toEqual([
      'landmarker',
      'paint',
      'antispoof',
      'paint',
      'embedding',
      'paint',
      'hands',
    ])
  })

  it('does not start the next model until the previous one is ready', async () => {
    let finishLandmarker!: (value: unknown) => void
    mocks.landmarker.mockReturnValue(new Promise((resolve) => (finishLandmarker = resolve)))

    const loading = loadFaceModels(false)
    await Promise.resolve()
    expect(mocks.antispoof).not.toHaveBeenCalled()
    expect(mocks.embedding).not.toHaveBeenCalled()

    finishLandmarker(DETECTOR)
    await loading
    expect(mocks.antispoof).toHaveBeenCalledTimes(1)
    expect(mocks.embedding).toHaveBeenCalledTimes(1)
  })

  it('rejects when a model fails, without loading the rest', async () => {
    mocks.antispoof.mockRejectedValue(new Error('404'))

    await expect(loadFaceModels(false)).rejects.toThrow('404')
    expect(mocks.embedding).not.toHaveBeenCalled()
  })
})

describe('loadFaceModels with the face worker', () => {
  it('loads every model in the worker and detects there', async () => {
    const call = vi.fn(async (request: { type: string }) => {
      mocks.order.push(request.type)
      return request.type === 'face:detect' ? { faceLandmarks: [['remote']] } : null
    })
    mocks.worker = { call }

    const detectors = await loadFaceModels(true)

    expect(detectors.inWorker).toBe(true)
    expect(mocks.order).toEqual(['face:load', 'antispoof', 'embedding', 'hand:load'])
    // Nothing loads on the page.
    expect(mocks.landmarker).not.toHaveBeenCalled()
    expect(mocks.hands).not.toHaveBeenCalled()

    const frame = { bitmap: true }
    await expect(detectors.detectFace(frame as never, 9)).resolves.toEqual({
      faceLandmarks: [['remote']],
    })
    // The frame is transferred: the page does not read it again.
    expect(call).toHaveBeenLastCalledWith({ type: 'face:detect', frame, timestamp: 9 }, [frame])
    await detectors.detectHands!(frame as never, 9)
    expect(call).toHaveBeenLastCalledWith({ type: 'hand:detect', timestamp: 9 })
  })

  it('falls back to the page when the worker cannot load the detector', async () => {
    mocks.worker = { call: vi.fn().mockRejectedValue(new Error('no WebGL in worker')) }

    const detectors = await loadFaceModels(false)

    expect(mocks.abandon).toHaveBeenCalled()
    expect(detectors.inWorker).toBe(false)
    expect(mocks.landmarker).toHaveBeenCalled()
  })

  it('falls back to the page when a preload had to leave the worker', async () => {
    mocks.worker = { call: vi.fn().mockResolvedValue(null) }
    mocks.antispoof.mockImplementation(async () => {
      mocks.worker = null
    })

    const detectors = await loadFaceModels(false)

    expect(detectors.inWorker).toBe(false)
    expect(mocks.landmarker).toHaveBeenCalled()
  })
})

describe('preloadFaceScanInBackground', () => {
  it('does nothing without a worker, so the page never freezes early', async () => {
    expect(preloadFaceScanInBackground(true)).toBe(false)
    await Promise.resolve()
    expect(mocks.landmarker).not.toHaveBeenCalled()
  })

  it('starts loading in the worker when there is one', async () => {
    const call = vi.fn().mockResolvedValue(null)
    mocks.worker = { call }
    expect(preloadFaceScanInBackground(true)).toBe(true)
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith({ type: 'face:load' }))
  })
})

describe('FaceScan models deadline', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('NEXT_PUBLIC_FACE_VECTOR_KEY', 'configured')
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }),
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('reports a models failure, not a camera one, when loading takes too long', async () => {
    mocks.landmarker.mockReturnValue(new Promise(() => {}))
    const onUnavailable = vi.fn()
    render(<FaceScan onEmbedding={vi.fn()} onUnavailable={onUnavailable} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(44_000)
    })
    expect(onUnavailable).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(onUnavailable).toHaveBeenCalledTimes(1)
    expect(onUnavailable).toHaveBeenCalledWith(
      expect.stringMatching(/tardando en cargar/),
      'modelos'
    )
    // A slow load is not a missing model version: no automatic reload.
    expect(mocks.reloadIfVersionGone).not.toHaveBeenCalled()
  })

  it('plays the video only once the models are ready', async () => {
    let finish!: (value: unknown) => void
    mocks.landmarker.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const play = vi.mocked(HTMLMediaElement.prototype.play)
    render(<FaceScan onEmbedding={vi.fn()} onUnavailable={vi.fn()} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(play).not.toHaveBeenCalled()

    finish(DETECTOR)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('keeps reporting a load error as before', async () => {
    mocks.landmarker.mockRejectedValue(new Error('WebGL blocked'))
    const onUnavailable = vi.fn()
    render(<FaceScan onEmbedding={vi.fn()} onUnavailable={onUnavailable} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(mocks.reloadIfVersionGone).toHaveBeenCalledTimes(1)
    expect(onUnavailable).toHaveBeenCalledWith(
      'No se pudieron cargar los modelos de reconocimiento.',
      'camara'
    )
  })
})
