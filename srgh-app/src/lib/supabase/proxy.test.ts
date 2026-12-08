import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createServerClient } from '@supabase/ssr'
import { updateSession } from './proxy'

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(),
}))

vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'anon-key',
  },
}))

const mockCreateServerClient = vi.mocked(createServerClient)

function setupProxyClient(options: {
  claims?: Record<string, unknown> | null
  rpcResult?: { data: unknown; error: unknown }
  rpcRejects?: Error
}) {
  const getClaims = vi.fn().mockResolvedValue({
    data: options.claims ? { claims: options.claims } : null,
  })
  const rpc = options.rpcRejects
    ? vi.fn().mockRejectedValue(options.rpcRejects)
    : vi.fn().mockResolvedValue(options.rpcResult ?? { data: true, error: null })
  let setAllHandler:
    | ((cookies: Array<{ name: string; value: string; options?: Record<string, unknown> }>) => void)
    | undefined

  const signOut = vi.fn(async () => {
    setAllHandler?.([
      {
        name: 'sb-auth-token',
        value: '',
        options: { path: '/', maxAge: 0 },
      },
    ])
    return { error: null }
  })

  mockCreateServerClient.mockImplementation((_url, _key, config) => {
    const cookiesAdapter = config.cookies as {
      setAll?: typeof setAllHandler
    }
    setAllHandler = cookiesAdapter.setAll
    return {
      auth: { getClaims, signOut },
      rpc,
    } as unknown as ReturnType<typeof createServerClient>
  })

  return { getClaims, rpc, signOut }
}

function makeRequest(pathname: string, cookies: Record<string, string> = {}) {
  const req = new NextRequest(`https://app.sgrh.cr${pathname}`)
  for (const [name, value] of Object.entries(cookies)) {
    req.cookies.set(name, value)
  }
  return req
}

describe('updateSession (proxy)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('usuario anónimo no consulta sgrh_sesion_vigente y respeta rutas públicas/privadas', async () => {
    const { rpc, signOut } = setupProxyClient({ claims: null })

    const resLogin = await updateSession(makeRequest('/login'))
    expect(resLogin.status).toBe(200)

    const resProtected = await updateSession(makeRequest('/dashboard'))
    expect(resProtected.status).toBe(307)
    expect(new URL(resProtected.headers.get('location')!).pathname).toBe('/login')

    const resRoot = await updateSession(makeRequest('/'))
    expect(new URL(resRoot.headers.get('location')!).pathname).toBe('/login')

    expect(rpc).not.toHaveBeenCalled()
    expect(signOut).not.toHaveBeenCalled()
  })

  it('usuario con sesión vigente mantiene redirecciones de / y /login, y kiosco se confina a /kiosco', async () => {
    setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN', empresa_id: 1 } },
      rpcResult: { data: true, error: null },
    })

    const resRoot = await updateSession(makeRequest('/'))
    expect(new URL(resRoot.headers.get('location')!).pathname).toBe('/dashboard')

    const resLogin = await updateSession(makeRequest('/login'))
    expect(new URL(resLogin.headers.get('location')!).pathname).toBe('/dashboard')

    const resDash = await updateSession(makeRequest('/dashboard'))
    expect(resDash.status).toBe(200)

    setupProxyClient({
      claims: { sub: 'k1', app_metadata: { rol: 'KIOSCO', empresa_id: 1 } },
      rpcResult: { data: true, error: null },
    })

    const resKioskRoot = await updateSession(makeRequest('/'))
    expect(new URL(resKioskRoot.headers.get('location')!).pathname).toBe('/kiosco')

    const resKioskEscape = await updateSession(makeRequest('/employees'))
    expect(new URL(resKioskEscape.headers.get('location')!).pathname).toBe('/kiosco')

    const resKioskOk = await updateSession(makeRequest('/kiosco'))
    expect(resKioskOk.status).toBe(200)
  })

  it('JWT no expirado con sgrh_sesion_vigente = false limpia cookies localmente y redirige a /unauthorized?motivo=expirada', async () => {
    const { rpc, signOut } = setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN', empresa_id: 1 } },
      rpcResult: { data: false, error: null },
    })

    const res = await updateSession(
      makeRequest('/employees?tab=usuarios', { 'sb-proj-auth-token': 'stale-jwt-cookie' })
    )

    expect(rpc).toHaveBeenCalledWith('sgrh_sesion_vigente')
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(res.status).toBe(307)
    const loc = new URL(res.headers.get('location')!)
    expect(loc.pathname).toBe('/unauthorized')
    expect(loc.search).toBe('?motivo=expirada')
    expect(res.cookies.get('sb-auth-token')?.value).toBe('')
  })

  it('cookie sb-<ref>-auth-token* de este proyecto con getClaims() vacío limpia cookies y manda a /unauthorized?motivo=expirada; ignora PKCE y otros proyectos', async () => {
    const { rpc, signOut } = setupProxyClient({
      claims: null,
    })

    // Cookie de sesión chunked del proyecto (`https://example.supabase.co` -> `sb-example-auth-token`)
    const resDash = await updateSession(
      makeRequest('/dashboard', { 'sb-example-auth-token.0': 'expired-jwt-chunk' })
    )
    expect(rpc).not.toHaveBeenCalled()
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(resDash.status).toBe(307)
    const loc = new URL(resDash.headers.get('location')!)
    expect(loc.pathname).toBe('/unauthorized')
    expect(loc.search).toBe('?motivo=expirada')

    const resRoot = await updateSession(
      makeRequest('/', { 'sb-example-auth-token': 'expired-jwt' })
    )
    const rootLoc = new URL(resRoot.headers.get('location')!)
    expect(rootLoc.pathname).toBe('/unauthorized')
    expect(rootLoc.search).toBe('?motivo=expirada')

    // Cookie PKCE (`-code-verifier`) o de otro proyecto NO disparan «Sesión expirada»
    vi.clearAllMocks()
    const pkceClient = setupProxyClient({ claims: null })
    const resPkce = await updateSession(
      makeRequest('/dashboard', {
        'sb-example-auth-token-code-verifier': 'pkce-val',
        'sb-otro-auth-token': 'other-proj',
      })
    )
    expect(pkceClient.signOut).not.toHaveBeenCalled()
    expect(new URL(resPkce.headers.get('location')!).pathname).toBe('/login')
  })

  it('deja pasar /api/auth/heartbeat y /api/auth/expire sin redirigir ni duplicar RPC', async () => {
    const { getClaims, rpc, signOut } = setupProxyClient({ claims: null })

    const resHeartbeat = await updateSession(makeRequest('/api/auth/heartbeat'))
    const resExpire = await updateSession(makeRequest('/api/auth/expire'))

    expect(resHeartbeat.status).toBe(200)
    expect(resExpire.status).toBe(200)
    expect(getClaims).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(signOut).not.toHaveBeenCalled()
  })

  it('rutas /api/* reciben 401/503 JSON y Server Actions (Next-Action) no reciben 307 al vencer', async () => {
    const expiredApi = setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN' } },
      rpcResult: { data: false, error: null },
    })
    const resApi = await updateSession(makeRequest('/api/dashboard/prefs'))
    expect(expiredApi.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(resApi.status).toBe(401)
    expect(await resApi.json()).toEqual({
      ok: false,
      expired: true,
      error: 'Sesión expirada.',
    })

    const expiredAction = setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN' } },
      rpcResult: { data: false, error: null },
    })
    const actionReq = new NextRequest('https://app.sgrh.cr/dashboard', {
      method: 'POST',
      headers: { 'next-action': 'action-id-123' },
    })
    actionReq.cookies.set('sb-example-auth-token', 'stale')
    const resAction = await updateSession(actionReq)
    expect(expiredAction.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(resAction.status).toBe(200)
    expect(resAction.headers.get('location')).toBeNull()

    // Server Action sin cookies (!sessionExpired) conserva el 307 a /login
    // para que el diálogo en pantalla muestre error sin navegar fuera (brands.spec.ts).
    setupProxyClient({ claims: null })
    const cookielessAction = new NextRequest('https://app.sgrh.cr/settings/profile', {
      method: 'POST',
      headers: { 'next-action': 'action-id-456' },
    })
    const resCookieless = await updateSession(cookielessAction)
    expect(resCookieless.status).toBe(307)
    expect(new URL(resCookieless.headers.get('location')!).pathname).toBe('/login')

    // Server Action ante fallo transitorio de BD responde 503 sin revocar sesión
    const transientAction = setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN' } },
      rpcResult: { data: null, error: { message: 'timeout' } },
    })
    const resTransient = await updateSession(
      new NextRequest('https://app.sgrh.cr/settings/profile', {
        method: 'POST',
        headers: { 'next-action': 'action-id-789' },
      })
    )
    expect(transientAction.signOut).not.toHaveBeenCalled()
    expect(resTransient.status).toBe(503)
  })

  it('si sgrh_sesion_vigente devuelve error o rechaza, bloquea fail-closed con 503 SIN revocar la sesión viva', async () => {
    const first = setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN' } },
      rpcResult: { data: null, error: { message: 'db error' } },
    })
    const resError = await updateSession(makeRequest('/dashboard'))
    expect(first.signOut).not.toHaveBeenCalled()
    expect(resError.status).toBe(503)

    const second = setupProxyClient({
      claims: { sub: 'k1', app_metadata: { rol: 'KIOSCO' } },
      rpcRejects: new Error('network down'),
    })
    const resReject = await updateSession(makeRequest('/kiosco'))
    expect(second.signOut).not.toHaveBeenCalled()
    expect(resReject.status).toBe(503)

    const third = setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN' } },
      rpcResult: { data: null, error: { message: 'timeout' } },
    })
    const resApiErr = await updateSession(makeRequest('/api/dashboard/prefs'))
    expect(third.signOut).not.toHaveBeenCalled()
    expect(resApiErr.status).toBe(503)
  })

  it('usuario con JWT revocado entrando a /login limpia cookies y NO rebota a /dashboard (previene bucle)', async () => {
    const { signOut } = setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN', empresa_id: 1 } },
      rpcResult: { data: false, error: null },
    })

    const res = await updateSession(makeRequest('/login', { 'sb-auth-token': 'stale-jwt-cookie' }))

    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(res.status).toBe(200)
    expect(res.headers.get('location')).toBeNull()
    expect(res.cookies.get('sb-auth-token')?.value).toBe('')
    expect(res.headers.get('x-middleware-request-cookie') ?? '').not.toContain('stale-jwt-cookie')
  })

  it('JWT revocado en ruta pública (/reset-password) limpia x-middleware-request-cookie para el SSR de este request', async () => {
    const { signOut } = setupProxyClient({
      claims: { sub: 'u1', app_metadata: { rol: 'ADMIN', empresa_id: 1 } },
      rpcResult: { data: false, error: null },
    })

    const res = await updateSession(
      makeRequest('/reset-password', { 'sb-auth-token': 'stale-jwt-cookie' })
    )

    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(res.status).toBe(200)
    expect(res.cookies.get('sb-auth-token')?.value).toBe('')
    expect(res.headers.get('x-middleware-request-cookie') ?? '').not.toContain('stale-jwt-cookie')
  })

  it('cuenta KIOSCO con sesión revocada limpia cookies y redirige a /unauthorized?motivo=expirada', async () => {
    const { signOut } = setupProxyClient({
      claims: { sub: 'k1', app_metadata: { rol: 'KIOSCO', empresa_id: 1 } },
      rpcResult: { data: false, error: null },
    })

    const res = await updateSession(
      makeRequest('/kiosco', { 'sb-auth-token': 'stale-kiosk-cookie' })
    )

    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(res.status).toBe(307)
    const loc = new URL(res.headers.get('location')!)
    expect(loc.pathname).toBe('/unauthorized')
    expect(loc.search).toBe('?motivo=expirada')
    expect(res.cookies.get('sb-auth-token')?.value).toBe('')
  })
})
