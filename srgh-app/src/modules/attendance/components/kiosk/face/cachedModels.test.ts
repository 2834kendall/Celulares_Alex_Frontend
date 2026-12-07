import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * SGRH-130: every model file goes through the model cache, with the old URL
 * loading as the fallback and behind NEXT_PUBLIC_FACE_MODEL_CACHE=off.
 */
const HASH = '0123456789abcdef'
const BASE = `/models/v/${HASH}`

const mocks = vi.hoisted(() => ({
  decodeWeights: vi.fn(),
  loadFromWeightMap: vi.fn(),
  loadFromUri: vi.fn(),
  createSession: vi.fn(),
  env: { wasm: {} as Record<string, unknown> },
}))

vi.mock('@vladmandic/face-api', () => ({
  nets: {
    faceRecognitionNet: {
      loadFromUri: mocks.loadFromUri,
      loadFromWeightMap: mocks.loadFromWeightMap,
    },
  },
  tf: { io: { decodeWeights: mocks.decodeWeights } },
  computeFaceDescriptor: vi.fn(),
}))

vi.mock('onnxruntime-web/wasm', () => ({
  env: mocks.env,
  InferenceSession: { create: mocks.createSession },
  Tensor: class {},
}))

vi.mock('./warmUp', () => ({ warmUp: async () => {}, blankCanvas: () => ({}) }))

const MANIFEST = [
  {
    paths: ['face_recognition_model.bin'],
    weights: [{ name: 'w', shape: [3], dtype: 'float32' }],
  },
]

/** Cache API in memory, with the parts modelCache.ts uses. */
function fakeCaches() {
  const store = new Map<string, Uint8Array>()
  const cache = {
    match: vi.fn(async (url: string) => {
      const bytes = store.get(url)
      return bytes ? new Response(bytes.slice().buffer) : undefined
    }),
    put: vi.fn(async (url: string, response: Response) => {
      store.set(url, new Uint8Array(await response.arrayBuffer()))
    }),
    keys: vi.fn(async () => []),
    delete: vi.fn(async (url: string) => store.delete(url)),
  }
  vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) })
  return { cache, store }
}

function serve(files: Record<string, BodyInit | (() => Response)>) {
  const fetchMock = vi.fn(async (url: string) => {
    const file = files[url]
    if (!file) return new Response('missing', { status: 404 })
    return typeof file === 'function' ? file() : new Response(file)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  mocks.env.wasm = {}
  vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', HASH)
  vi.stubEnv('NEXT_PUBLIC_FACE_TEST_MODE', 'false')
  mocks.decodeWeights.mockReturnValue({ w: 'tensor' })
  mocks.createSession.mockResolvedValue({ inputNames: ['input'], run: vi.fn() })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('modelCache', () => {
  it('never stores an HTML page answered with 200', async () => {
    const { store } = fakeCaches()
    serve({
      [`${BASE}/x.bin`]: () =>
        new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }),
    })
    const { loadModelBytes } = await import('./modelCache')

    await loadModelBytes(`${BASE}/x.bin`)
    expect(store.size).toBe(0)
  })

  it('evictModel forgets a stored file so the next load downloads it again', async () => {
    const { store } = fakeCaches()
    const fetchMock = serve({ [`${BASE}/x.bin`]: () => new Response(new Uint8Array([1])) })
    const { loadModelBytes, evictModel } = await import('./modelCache')

    await loadModelBytes(`${BASE}/x.bin`)
    await evictModel(`${BASE}/x.bin`)
    expect(store.size).toBe(0)
    await loadModelBytes(`${BASE}/x.bin`)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('face-api weights', () => {
  it('decodes the cached manifest and .bin exactly as loadFromUri would', async () => {
    fakeCaches()
    serve({
      [`${BASE}/face-api/face_recognition_model-weights_manifest.json`]: JSON.stringify(MANIFEST),
      [`${BASE}/face-api/face_recognition_model.bin`]: () =>
        new Response(new Uint8Array([4, 5, 6])),
    })
    const { preloadEmbeddingModel } = await import('./embedding')

    await preloadEmbeddingModel()

    const [buffer, specs] = mocks.decodeWeights.mock.calls[0]
    expect(Array.from(new Uint8Array(buffer as ArrayBuffer))).toEqual([4, 5, 6])
    expect(specs).toEqual(MANIFEST[0].weights)
    expect(mocks.loadFromWeightMap).toHaveBeenCalledWith({ w: 'tensor' })
    expect(mocks.loadFromUri).not.toHaveBeenCalled()
  })

  it('falls back to loadFromUri when the cached path fails', async () => {
    fakeCaches()
    serve({})
    const { preloadEmbeddingModel } = await import('./embedding')

    await preloadEmbeddingModel()
    expect(mocks.loadFromUri).toHaveBeenCalledWith(`${BASE}/face-api`)
  })

  it('uses loadFromUri directly when the cache is switched off', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODEL_CACHE', 'off')
    const fetchMock = serve({})
    const { preloadEmbeddingModel } = await import('./embedding')

    await preloadEmbeddingModel()
    expect(mocks.loadFromUri).toHaveBeenCalledWith(`${BASE}/face-api`)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('onnxruntime', () => {
  it('gets its model as cached bytes and its runtime by URL', async () => {
    fakeCaches()
    serve({
      [`${BASE}/ort/ort-wasm-simd-threaded.wasm`]: () => new Response(new Uint8Array([9])),
      [`${BASE}/antispoof/minifasnet_v2.onnx`]: () => new Response(new Uint8Array([7, 7])),
    })
    const { preloadAntispoofModel } = await import('./antispoof')

    await preloadAntispoofModel()

    expect(mocks.env.wasm.wasmPaths).toBe(`${BASE}/ort/`)
    // Fed as bytes, Chrome would compile the runtime again on every visit.
    expect(mocks.env.wasm.wasmBinary).toBeUndefined()
    expect(Array.from(mocks.createSession.mock.calls[0][0] as Uint8Array)).toEqual([7, 7])
  })

  it('keeps the URL loading when the cache is switched off', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODEL_CACHE', 'off')
    serve({})
    const { preloadAntispoofModel } = await import('./antispoof')

    await preloadAntispoofModel()

    expect(mocks.env.wasm.wasmBinary).toBeUndefined()
    expect(mocks.createSession).toHaveBeenCalledWith(`${BASE}/antispoof/minifasnet_v2.onnx`)
  })

  it('forgets the cached files when the runtime refuses them', async () => {
    const { store } = fakeCaches()
    serve({
      [`${BASE}/ort/ort-wasm-simd-threaded.wasm`]: () => new Response(new Uint8Array([9])),
      [`${BASE}/antispoof/minifasnet_v2.onnx`]: () => new Response(new Uint8Array([7, 7])),
    })
    mocks.createSession.mockRejectedValue(new Error('bad wasm'))
    const { preloadAntispoofModel } = await import('./antispoof')

    await expect(preloadAntispoofModel()).rejects.toThrow('bad wasm')
    expect(store.size).toBe(0)
  })
})
