import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'
import { createClient } from '@/lib/supabase/server'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

const mockCreateClient = vi.mocked(createClient)

function makeRequest(headers: Record<string, string> = {}) {
  return new Request('https://app.sgrh.cr/api/auth/heartbeat', {
    method: 'POST',
    headers: {
      origin: 'https://app.sgrh.cr',
      host: 'app.sgrh.cr',
      ...headers,
    },
  })
}

function setupClient(options: {
  claims?: Record<string, unknown> | null
  claimsError?: unknown
  rpcData?: unknown
  rpcError?: unknown
  rpcRejects?: Error
  stateData?: unknown
}) {
  const getClaims = vi.fn().mockResolvedValue({
    data: options.claims ? { claims: options.claims } : null,
    error: options.claimsError ?? null,
  })
  const rpc = vi.fn(async (fn: string) => {
    if (fn === 'sgrh_registrar_actividad') {
      if (options.rpcRejects) throw options.rpcRejects
      return {
        data: options.rpcData !== undefined ? options.rpcData : true,
        error: options.rpcError ?? null,
      }
    }
    return {
      data: options.stateData ?? [{ vigente: true, inactividad_min: 45, restante_seg: 2700 }],
      error: null,
    }
  })
  const signOut = vi.fn().mockResolvedValue({ error: null })
  mockCreateClient.mockResolvedValue({
    auth: { getClaims, signOut },
    rpc,
  } as unknown as Awaited<ReturnType<typeof createClient>>)
  return { getClaims, rpc, signOut }
}

describe('POST /api/auth/heartbeat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rechaza peticiones de otro origen con 403', async () => {
    const res = await POST(makeRequest({ origin: 'https://evil.example' }))
    expect(res.status).toBe(403)
    expect(mockCreateClient).not.toHaveBeenCalled()
  })

  it('responde 200 con inactividadMin y remainingMs cuando sgrh_registrar_actividad devuelve true', async () => {
    const { rpc, signOut } = setupClient({
      claims: { sub: 'u1' },
      rpcData: true,
      stateData: [{ vigente: true, inactividad_min: 45, restante_seg: 2690 }],
    })

    const res = await POST(makeRequest())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      inactividadMin: 45,
      remainingMs: 2_690_000,
    })
    expect(rpc).toHaveBeenCalledWith('sgrh_registrar_actividad')
    expect(rpc).toHaveBeenCalledWith('sgrh_estado_sesion')
    expect(signOut).not.toHaveBeenCalled()
  })

  it('limpia cookies localmente y responde 401 si getClaims falla o no hay claims', async () => {
    const { rpc, signOut } = setupClient({ claims: null })

    const res = await POST(makeRequest())
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ ok: false, expired: true })
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('limpia cookies localmente y responde 401 solo si sgrh_registrar_actividad devuelve false', async () => {
    const first = setupClient({ claims: { sub: 'u1' }, rpcData: false })
    const resFalse = await POST(makeRequest())
    expect(resFalse.status).toBe(401)
    expect(first.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('responde 503 SIN llamar signOut ante error transitorio de BD o red', async () => {
    const first = setupClient({
      claims: { sub: 'u1' },
      rpcData: null,
      rpcError: { message: 'connection timeout' },
    })
    const resErr = await POST(makeRequest())
    expect(resErr.status).toBe(503)
    expect(first.signOut).not.toHaveBeenCalled()

    const second = setupClient({
      claims: { sub: 'u1' },
      rpcRejects: new Error('network down'),
    })
    const resThrow = await POST(makeRequest())
    expect(resThrow.status).toBe(503)
    expect(second.signOut).not.toHaveBeenCalled()
  })
})
