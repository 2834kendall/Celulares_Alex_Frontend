import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'
import { createClient } from '@/lib/supabase/server'
import { cookies } from 'next/headers'
import { MARCA_CONTEXTO_COOKIE } from '@/lib/empresa/marca-contexto-cookie'
import { DASHBOARD_PREFS_COOKIE } from '@/modules/dashboard/lib/prefsCookie'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: vi.fn() }))

const mockCreateClient = vi.mocked(createClient)
const mockCookies = vi.mocked(cookies)

function makeRequest(headers: Record<string, string> = {}) {
  return new Request('https://app.sgrh.cr/api/auth/expire', {
    method: 'POST',
    headers: {
      origin: 'https://app.sgrh.cr',
      host: 'app.sgrh.cr',
      ...headers,
    },
  })
}

describe('POST /api/auth/expire', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rechaza peticiones de otro origen con 403', async () => {
    const res = await POST(makeRequest({ origin: 'https://evil.example' }))
    expect(res.status).toBe(403)
    expect(mockCreateClient).not.toHaveBeenCalled()
  })

  it('ejecuta signOut local y limpia cookies de preferencias', async () => {
    const signOut = vi.fn().mockResolvedValue({ error: null })
    const del = vi.fn()
    mockCreateClient.mockResolvedValue({
      auth: { signOut },
    } as unknown as Awaited<ReturnType<typeof createClient>>)
    mockCookies.mockResolvedValue({ delete: del } as unknown as Awaited<ReturnType<typeof cookies>>)

    const res = await POST(makeRequest())

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(del).toHaveBeenCalledWith(DASHBOARD_PREFS_COOKIE)
    expect(del).toHaveBeenCalledWith(MARCA_CONTEXTO_COOKIE)
  })
})
