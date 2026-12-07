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

/** A versioned MediaPipe runtime, served and cached through fetch. */
function stubVersionedRuntime() {
  resolveFiles.mockImplementation(async (base: string) => ({
    wasmLoaderPath: `${base}/vision_wasm_internal.js`,
    wasmBinaryPath: `${base}/vision_wasm_internal.wasm`,
  }))
  const fetchMock = vi.fn().mockImplementation(async () => new Response(new Uint8Array([1, 2, 3])))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('caches', undefined)
  // jsdom has no object URLs.
  Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:runtime'),
    revokeObjectURL: vi.fn(),
  })
  return fetchMock
}

describe('ruta base de los modelos faciales', () => {
  beforeEach(() => {
    vi.resetModules()
    createFace.mockReset().mockResolvedValue({ detectForVideo: vi.fn(), close: vi.fn() })
    createHand.mockReset().mockResolvedValue({ detectForVideo: vi.fn(), close: vi.fn() })
    resolveFiles.mockReset().mockResolvedValue({})
  })

  afterEach(() => {
    Reflect.deleteProperty(URL, 'createObjectURL')
    Reflect.deleteProperty(URL, 'revokeObjectURL')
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
    const fetchMock = stubVersionedRuntime()
    const { getFaceLandmarker } = await import('./faceLandmarker')
    await getFaceLandmarker()
    expect(resolveFiles).toHaveBeenCalledWith(`/models/v/${HASH}/mediapipe-wasm`)
    // SGRH-130: el modelo pasa por modelCache y llega como bytes; el runtime
    // se carga por su URL versionada, para que Chrome guarde lo compilado.
    expect(fetchMock).toHaveBeenCalledWith(`/models/v/${HASH}/face_landmarker.task`)
    expect(fetchMock).not.toHaveBeenCalledWith(
      `/models/v/${HASH}/mediapipe-wasm/vision_wasm_internal.wasm`
    )
    const [fileset, options] = createFace.mock.calls[0]
    expect(fileset.wasmBinaryPath).toBe(
      `/models/v/${HASH}/mediapipe-wasm/vision_wasm_internal.wasm`
    )
    expect(fileset.wasmLoaderPath).toBe(`/models/v/${HASH}/mediapipe-wasm/vision_wasm_internal.js`)
    expect(Array.from(options.baseOptions.modelAssetBuffer)).toEqual([1, 2, 3])
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('con la cache apagada, el Face Landmarker usa las rutas de siempre', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', HASH)
    vi.stubEnv('NEXT_PUBLIC_FACE_MODEL_CACHE', 'off')
    const fetchMock = stubVersionedRuntime()
    const { getFaceLandmarker } = await import('./faceLandmarker')
    await getFaceLandmarker()
    expect(fetchMock).not.toHaveBeenCalled()
    const [fileset, options] = createFace.mock.calls[0]
    expect(fileset.wasmBinaryPath).toBe(
      `/models/v/${HASH}/mediapipe-wasm/vision_wasm_internal.wasm`
    )
    expect(options.baseOptions.modelAssetPath).toBe(`/models/v/${HASH}/face_landmarker.task`)
  })

  it('el Hand Landmarker (registro) comparte la misma version', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', HASH)
    const fetchMock = stubVersionedRuntime()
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
