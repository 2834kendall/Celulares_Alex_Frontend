import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FaceScan, loadFaceModels } from './FaceScan'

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

const DETECTOR = { detectForVideo: vi.fn() }
const HANDS = { detectForVideo: vi.fn() }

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
})

describe('loadFaceModels', () => {
  it('loads the kiosk models one at a time, painting between them', async () => {
    const models = await loadFaceModels(false)

    expect(models).toEqual([DETECTOR, null])
    expect(mocks.order).toEqual(['landmarker', 'paint', 'antispoof', 'paint', 'embedding'])
    expect(mocks.hands).not.toHaveBeenCalled()
  })

  it('adds the hand detector last, only for enrollment', async () => {
    const models = await loadFaceModels(true)

    expect(models).toEqual([DETECTOR, HANDS])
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
