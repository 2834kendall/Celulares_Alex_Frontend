import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HASH = '0123456789abcdef'

const { createFace, createHand, resolveFiles, loadFromUri } = vi.hoisted(() => ({
  createFace: vi.fn(),
  createHand: vi.fn(),
  resolveFiles: vi.fn(),
  loadFromUri: vi.fn(),
}))

vi.mock('@mediapipe/tasks-vision', () => ({
  FaceLandmarker: { createFromOptions: createFace },
  HandLandmarker: { createFromOptions: createHand },
  FilesetResolver: { forVisionTasks: resolveFiles },
}))

vi.mock('@vladmandic/face-api', () => ({
  nets: { faceRecognitionNet: { loadFromUri, isLoaded: false } },
  setBackend: vi.fn(),
  ready: Promise.resolve(),
}))

describe('ruta base de los modelos faciales', () => {
  beforeEach(() => {
    vi.resetModules()
    createFace.mockReset().mockResolvedValue({ detectForVideo: vi.fn(), close: vi.fn() })
    createHand.mockReset().mockResolvedValue({ detectForVideo: vi.fn(), close: vi.fn() })
    resolveFiles.mockReset().mockResolvedValue({})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('cae a /models cuando no hay version', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', '')
    const { FACE_MODELS_BASE } = await import('./modelPaths')
    expect(FACE_MODELS_BASE).toBe('/models')
  })

  it('usa /models/v/<hash> cuando el build fijo una version', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', HASH)
    const { FACE_MODELS_BASE } = await import('./modelPaths')
    expect(FACE_MODELS_BASE).toBe(`/models/v/${HASH}`)
  })

  it('el Face Landmarker pide su runtime y su modelo a la version', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', HASH)
    const { getFaceLandmarker } = await import('./faceLandmarker')
    await getFaceLandmarker()
    expect(resolveFiles).toHaveBeenCalledWith(`/models/v/${HASH}/mediapipe-wasm`)
    expect(createFace.mock.calls[0][1].baseOptions.modelAssetPath).toBe(
      `/models/v/${HASH}/face_landmarker.task`
    )
  })

  it('el Hand Landmarker (registro) comparte la misma version', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', HASH)
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])))
    vi.stubGlobal('fetch', fetchMock)
    const { getHandLandmarker } = await import('./handLandmarker')
    await getHandLandmarker()
    expect(resolveFiles).toHaveBeenCalledWith(`/models/v/${HASH}/mediapipe-wasm`)
    // El modelo (7,8 MB) pasa por modelCache: se pide a la ruta versionada y
    // MediaPipe lo recibe como bytes, no como URL.
    expect(fetchMock).toHaveBeenCalledWith(`/models/v/${HASH}/hand_landmarker.task`)
    const base = createHand.mock.calls[0][1].baseOptions
    expect(Array.from(base.modelAssetBuffer)).toEqual([1, 2, 3])
    expect(base.modelAssetPath).toBeUndefined()
  })

  it('sin version, los cargadores conservan las rutas de siempre', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', '')
    const { getFaceLandmarker } = await import('./faceLandmarker')
    await getFaceLandmarker()
    expect(resolveFiles).toHaveBeenCalledWith('/models/mediapipe-wasm')
    expect(createFace.mock.calls[0][1].baseOptions.modelAssetPath).toBe(
      '/models/face_landmarker.task'
    )
  })
})
