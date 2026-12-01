import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HASH = '0123456789abcdef'

describe('reloadIfVersionGone', () => {
  const reload = vi.fn()

  beforeEach(() => {
    vi.resetModules()
    reload.mockReset()
    sessionStorage.clear()
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', HASH)
    vi.stubGlobal('location', { ...window.location, reload })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  function stubFetch(status: number | Error) {
    const fetchMock = vi.fn().mockImplementation(async () => {
      if (status instanceof Error) throw status
      return new Response(null, { status })
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('recarga cuando el servidor dice que la version ya no existe (404)', async () => {
    const fetchMock = stubFetch(404)
    const { reloadIfVersionGone } = await import('./versionGuard')
    expect(await reloadIfVersionGone()).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(`/models/v/${HASH}/manifest.json`, {
      method: 'HEAD',
      cache: 'no-store',
    })
  })

  it('recarga una sola vez por version: no entra en bucle', async () => {
    stubFetch(404)
    const { reloadIfVersionGone } = await import('./versionGuard')
    expect(await reloadIfVersionGone()).toBe(true)
    expect(await reloadIfVersionGone()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('no recarga sin red: el kiosco trabaja sin conexion', async () => {
    stubFetch(new TypeError('Failed to fetch'))
    const { reloadIfVersionGone } = await import('./versionGuard')
    expect(await reloadIfVersionGone()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it.each([200, 403, 500, 503])(
    'no recarga con un %i (no prueba que la version se fue)',
    async (status) => {
      stubFetch(status)
      const { reloadIfVersionGone } = await import('./versionGuard')
      expect(await reloadIfVersionGone()).toBe(false)
      expect(reload).not.toHaveBeenCalled()
    }
  )

  it('sin version (/models) no consulta ni recarga', async () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_MODELS_HASH', '')
    const fetchMock = stubFetch(404)
    const { reloadIfVersionGone } = await import('./versionGuard')
    expect(await reloadIfVersionGone()).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })
})
