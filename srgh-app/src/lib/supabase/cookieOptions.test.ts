import { createServerClient } from '@supabase/ssr'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SESSION_COOKIE_MAX_AGE_SECONDS,
  sessionCookieOptions,
  withCappedSessionCookieOptions,
} from './cookieOptions'

describe('sessionCookieOptions', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('capa la vida de la cookie muy por debajo del default de la libreria', () => {
    // @supabase/ssr no fija maxAge, asi que la cookie `sb-*` termina viviendo
    // del orden de 400 dias. Lo que se afirma no es el numero exacto —ese se
    // puede ajustar— sino que SIGA siendo un tope corto: si alguien quita la
    // linea o la sube a un año, esto falla.
    const CIEN_DIAS_EN_SEGUNDOS = 60 * 60 * 24 * 100

    expect(SESSION_COOKIE_MAX_AGE_SECONDS).toBeGreaterThan(0)
    expect(SESSION_COOKIE_MAX_AGE_SECONDS).toBeLessThan(CIEN_DIAS_EN_SEGUNDOS)
    expect(sessionCookieOptions.maxAge).toBe(SESSION_COOKIE_MAX_AGE_SECONDS)
  })

  it('marca la cookie httpOnly para impedir lectura desde JavaScript', () => {
    // Sin createBrowserClient en la app, la sesion vive exclusivamente en el
    // servidor y la cookie no debe ser legible via document.cookie.
    expect(sessionCookieOptions.httpOnly).toBe(true)
  })

  it('mantiene sameSite lax y alcance de todo el sitio', () => {
    expect(sessionCookieOptions.sameSite).toBe('lax')
    expect(sessionCookieOptions.path).toBe('/')
  })

  it('activa secure solo en produccion', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.resetModules()
    const prod = await import('./cookieOptions')
    expect(prod.sessionCookieOptions.secure).toBe(true)

    vi.stubEnv('NODE_ENV', 'test')
    vi.resetModules()
    const nonProd = await import('./cookieOptions')
    expect(nonProd.sessionCookieOptions.secure).toBe(false)
  })

  it('withCappedSessionCookieOptions reimpone el tope de 7 dias y preserva maxAge: 0 al borrar', () => {
    const cuatrocientosDias = 400 * 24 * 60 * 60
    const capped = withCappedSessionCookieOptions('token-value', {
      path: '/',
      maxAge: cuatrocientosDias,
      httpOnly: false,
    })
    expect(capped.maxAge).toBe(SESSION_COOKIE_MAX_AGE_SECONDS)
    expect(capped.httpOnly).toBe(true)
    expect(capped.sameSite).toBe('lax')

    const shorter = withCappedSessionCookieOptions('token-value', { maxAge: 3600 })
    expect(shorter.maxAge).toBe(3600)

    const clearedByEmpty = withCappedSessionCookieOptions('', { maxAge: cuatrocientosDias })
    expect(clearedByEmpty.maxAge).toBe(0)
    expect(clearedByEmpty.httpOnly).toBe(true)

    const clearedByZero = withCappedSessionCookieOptions('token-value', { maxAge: 0 })
    expect(clearedByZero.maxAge).toBe(0)
  })

  it('createServerClient real entrega maxAge acotado a 7 dias y httpOnly: true al pasar por setAll', async () => {
    const cookieJar = new Map<string, string>()
    const written: Array<{ name: string; value: string; options?: Record<string, unknown> }> = []
    const fakeSession = {
      access_token:
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1MSIsImV4cCI6OTk5OTk5OTk5OX0.sig',
      refresh_token: 'refresh-tok',
      expires_in: 3600,
      expires_at: 9999999999,
      token_type: 'bearer',
      user: { id: 'u1', aud: 'authenticated', role: 'authenticated', email: 'a@b.cr' },
    }
    const fakeFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(fakeSession), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    const client = createServerClient('https://proyecto.supabase.co', 'sb_publishable_xxx', {
      cookies: {
        getAll: () => [...cookieJar.entries()].map(([name, value]) => ({ name, value })),
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            const capped = withCappedSessionCookieOptions(value, options) as Record<string, unknown>
            written.push({ name, value, options: capped })
            if (value) cookieJar.set(name, value)
            else cookieJar.delete(name)
          })
        },
      },
      cookieOptions: sessionCookieOptions,
      global: { fetch: fakeFetch as unknown as typeof fetch },
    })

    await client.auth.signInWithPassword({ email: 'a@b.cr', password: 'secret' })

    expect(written.length).toBeGreaterThan(0)
    for (const cookie of written) {
      expect(cookie.options?.httpOnly).toBe(true)
      expect(cookie.options?.sameSite).toBe('lax')
      expect(cookie.options?.maxAge).toBe(SESSION_COOKIE_MAX_AGE_SECONDS)
    }

    written.length = 0
    await client.auth.signOut({ scope: 'local' })
    expect(written.length).toBeGreaterThan(0)
    expect(written[0].options?.maxAge).toBe(0)
    expect(written[0].options?.httpOnly).toBe(true)
  })
})
