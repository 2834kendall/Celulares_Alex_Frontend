import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HASH = '0123456789abcdef'
const URL_NEW = `/models/v/${HASH}/hand_landmarker.task`
const URL_OLD = '/models/v/fedcba9876543210/hand_landmarker.task'

/** Cache API en memoria, con la parte que usa modelCache.ts. */
function fakeCaches(initial: Record<string, number[]> = {}) {
  const store = new Map<string, Uint8Array>(
    Object.entries(initial).map(([url, bytes]) => [url, Uint8Array.from(bytes)])
  )
  const cache = {
    match: vi.fn(async (url: string) => {
      const bytes = store.get(url)
      return bytes ? new Response(bytes.slice().buffer) : undefined
    }),
    put: vi.fn(async (url: string, response: Response) => {
      store.set(url, new Uint8Array(await response.arrayBuffer()))
    }),
    keys: vi.fn(async () => [...store.keys()].map((url) => ({ url: `http://localhost${url}` }))),
    delete: vi.fn(async (request: { url: string }) => {
      store.delete(new URL(request.url).pathname)
      return true
    }),
  }
  vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) })
  return { cache, store }
}

describe('loadModelBytes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', HASH)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('baja el modelo una vez y lo guarda; la siguiente apertura no toca la red', async () => {
    const { cache, store } = fakeCaches()
    const fetchMock = vi
      .fn()
      .mockImplementation(async () => new Response(new Uint8Array([7, 8, 9])))
    vi.stubGlobal('fetch', fetchMock)
    const { loadModelBytes } = await import('./modelCache')

    expect(Array.from(await loadModelBytes(URL_NEW))).toEqual([7, 8, 9])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cache.put).toHaveBeenCalledTimes(1)
    expect(store.has(URL_NEW)).toBe(true)

    expect(Array.from(await loadModelBytes(URL_NEW))).toEqual([7, 8, 9])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('al guardar una version nueva borra las anteriores', async () => {
    const { store } = fakeCaches({ [URL_OLD]: [1] })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response(new Uint8Array([2])))
    )
    const { loadModelBytes } = await import('./modelCache')
    await loadModelBytes(URL_NEW)
    expect([...store.keys()]).toEqual([URL_NEW])
  })

  it('sin Cache API (HTTP en red local) descarga normalmente', async () => {
    vi.stubGlobal('caches', undefined)
    const fetchMock = vi.fn().mockImplementation(async () => new Response(new Uint8Array([5])))
    vi.stubGlobal('fetch', fetchMock)
    const { loadModelBytes } = await import('./modelCache')
    expect(Array.from(await loadModelBytes(URL_NEW))).toEqual([5])
    expect(Array.from(await loadModelBytes(URL_NEW))).toEqual([5])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('si guardar falla (cuota llena) igual entrega el modelo', async () => {
    const { cache } = fakeCaches()
    cache.put.mockRejectedValue(new Error('QuotaExceededError'))
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response(new Uint8Array([4])))
    )
    const { loadModelBytes } = await import('./modelCache')
    expect(Array.from(await loadModelBytes(URL_NEW))).toEqual([4])
  })

  it('una respuesta con error no se guarda y falla con un mensaje claro', async () => {
    const { cache } = fakeCaches()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 404 })))
    const { loadModelBytes } = await import('./modelCache')
    await expect(loadModelBytes(URL_NEW)).rejects.toThrow(/HTTP 404/)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('sin version (/models) no borra nada al guardar', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', '')
    const { store } = fakeCaches({ [URL_OLD]: [1] })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response(new Uint8Array([3])))
    )
    const { loadModelBytes } = await import('./modelCache')
    await loadModelBytes('/models/hand_landmarker.task')
    expect(store.has(URL_OLD)).toBe(true)
  })
})
