import { afterEach, describe, expect, it, vi } from 'vitest'
import { SESSION_COOKIE_MAX_AGE_SECONDS, sessionCookieOptions } from './cookieOptions'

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
})
