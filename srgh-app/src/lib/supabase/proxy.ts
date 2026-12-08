import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { Database } from '@/types/database.types'
import { env } from '@/lib/env'
import { sessionCookieOptions, withCappedSessionCookieOptions } from '@/lib/supabase/cookieOptions'

/**
 * Construye el patrón exacto para las cookies de sesión del proyecto Supabase
 * configurado (`sb-<projectRef>-auth-token` y sus chunks `.0`, `.1`, ...).
 * Excluye explícitamente cookies PKCE (`-code-verifier`) y cookies residuales
 * de otros proyectos Supabase (p. ej. local vs. dev).
 */
function getAuthSessionCookieRegex(): RegExp {
  const projectRef = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0]
  const escaped = `sb-${projectRef}-auth-token`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped}(?:\\.(?:0|[1-9]\\d*))?$`)
}

function hasAuthSessionCookie(request: NextRequest): boolean {
  const pattern = getAuthSessionCookieRegex()
  return request.cookies.getAll().some(({ name, value }) => Boolean(value) && pattern.test(name))
}

export async function updateSession(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Los endpoints de ciclo de vida de sesión manejan su propia validación,
  // limpieza de cookies y respuesta JSON 401/503/200 sin redirecciones HTML.
  if (pathname === '/api/auth/heartbeat' || pathname === '/api/auth/expire') {
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({
    request,
  })

  // Detectamos ANTES de getClaims() si el navegador traía cookies de sesión de
  // ESTE proyecto: cuando la sesión ya fue borrada en BD y el access token
  // venció (> 1 h), getClaims() devuelve vacío y sin esta marca no podríamos
  // distinguirlo de un visitante anónimo.
  const hadAuthCookie = hasAuthSessionCookie(request)

  const supabase = createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          const prevCookies = supabaseResponse.cookies.getAll()
          supabaseResponse = NextResponse.next({
            request,
          })
          prevCookies.forEach((cookie) => supabaseResponse.cookies.set(cookie))
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(
              name,
              value,
              withCappedSessionCookieOptions(value, options)
            )
          )
        },
      },
      cookieOptions: sessionCookieOptions,
    }
  )

  const { data: claimsData } = await supabase.auth.getClaims()
  let claims = claimsData?.claims
  let hasSession = !!claims
  let sessionExpired = false
  let transientError = false

  // Validamos solo con `sgrh_sesion_vigente()` (sin registrar actividad aquí,
  // para que prefetches o navegación pasiva no extiendan la sesión; el pulso
  // real lo envía el cliente ante interacción humana).
  if (hasSession) {
    let sessionValid = false
    try {
      const { data: active, error: activeError } = await supabase.rpc('sgrh_sesion_vigente')
      if (activeError) {
        transientError = true
      } else {
        sessionValid = active === true
      }
    } catch {
      transientError = true
    }

    if (!sessionValid) {
      // Solo invocamos signOut (que revoca la sesión en auth.sessions) cuando
      // Postgres confirmó explícitamente `active === false`. Ante fallos
      // transitorios de BD/red bloqueamos fail-closed SIN destruir la sesión
      // viva (protege tablets KIOSCO y usuarios activos ante micro-cortes).
      if (!transientError) {
        await supabase.auth.signOut({ scope: 'local' })
        sessionExpired = true
      }
      claims = undefined
      hasSession = false
    }
  } else if (hadAuthCookie) {
    // Había cookie de sesión de este proyecto pero getClaims() no pudo validar/
    // renovar la sesión (p. ej. sesión borrada en auth.sessions y JWT > 1 h).
    await supabase.auth.signOut({ scope: 'local' })
    sessionExpired = true
  }

  // El rol decide el destino, no solo el hecho de tener sesion. KIOSCO es un
  // dispositivo compartido con sesion permanente: si aterriza en /dashboard
  // el AppShell se renderiza igual (DashboardLayout solo frena a quien tiene
  // CERO permisos, y KIOSCO tiene varios), y la tablet de la sucursal termina
  // mostrando el shell administrativo a cualquiera que pase.
  const meta = (claims?.app_metadata ?? {}) as { rol?: string }
  const isKiosk = meta.rol === 'KIOSCO'

  const isPublicPath =
    pathname === '/login' ||
    pathname === '/activate-account' ||
    pathname === '/forgot-password' ||
    pathname === '/reset-password' ||
    pathname === '/auth/confirm' ||
    pathname === '/unauthorized'
  const isApiPath = pathname.startsWith('/api/')
  const isServerAction = request.headers.has('next-action')

  function withResponseCookies(response: NextResponse) {
    supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie))
    return response
  }

  /** Repite las cookies refrescadas sobre la redireccion y limpia query previa. */
  function redirectTo(targetPathname: string, query?: Record<string, string>) {
    const url = request.nextUrl.clone()
    url.pathname = targetPathname
    url.search = ''
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        url.searchParams.set(key, value)
      }
    }
    return withResponseCookies(NextResponse.redirect(url))
  }

  // Rutas /api/*: responder JSON 401/503 en lugar de 307 HTML.
  if (isApiPath && !hasSession) {
    if (transientError) {
      return withResponseCookies(
        NextResponse.json(
          { ok: false, error: 'Servicio temporalmente no disponible.' },
          { status: 503, headers: { 'Cache-Control': 'no-store' } }
        )
      )
    }
    return withResponseCookies(
      NextResponse.json(
        {
          ok: false,
          expired: sessionExpired,
          error: sessionExpired ? 'Sesión expirada.' : 'No autenticado.',
        },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      )
    )
  }

  // Server Actions (`Next-Action`):
  // - Ante fallo transitorio de BD/red respondemos 503 sin tocar cookies.
  // - Cuando la sesión expiró (`sessionExpired`) dejamos pasar con cookies
  //   limpias para evitar un 307 POST hacia /unauthorized y permitir que
  //   `logout()` limpie preferencias.
  // - Sin cookies (`!sessionExpired`, p. ej. sesión borrada) conservamos la
  //   redirección a /login: el cliente de Next la trata como fallo de acción y
  //   mantiene abierto el diálogo con aviso de reintento (ver brands.spec.ts).
  if (isServerAction && !hasSession) {
    if (transientError) {
      return new NextResponse('Servicio temporalmente no disponible.', {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      })
    }
    if (sessionExpired) {
      return supabaseResponse
    }
  }

  if (pathname === '/') {
    if (!hasSession) {
      if (transientError) {
        return new NextResponse('Servicio temporalmente no disponible.', {
          status: 503,
          headers: { 'Cache-Control': 'no-store' },
        })
      }
      return sessionExpired
        ? redirectTo('/unauthorized', { motivo: 'expirada' })
        : redirectTo('/login')
    }
    return redirectTo(isKiosk ? '/kiosco' : '/dashboard')
  }

  if (!hasSession && !isPublicPath) {
    if (transientError) {
      return new NextResponse('Servicio temporalmente no disponible.', {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      })
    }
    return sessionExpired
      ? redirectTo('/unauthorized', { motivo: 'expirada' })
      : redirectTo('/login')
  }

  // Confinamiento del kiosco: la tablet solo existe para registrar marcas.
  // Cualquier otra ruta —el /dashboard al que la mandaba el rebote de abajo,
  // pero tambien /employees o /payroll escritos a mano— vuelve a /kiosco.
  //
  // Esto NO reemplaza a requirePermission en cada accion: es la capa que
  // evita que el shell administrativo llegue a pintarse en una pantalla
  // compartida. La autorizacion real sigue viviendo en RLS y en los guards
  // de cada Server Action.
  if (isKiosk && !pathname.startsWith('/kiosco')) {
    return redirectTo('/kiosco')
  }

  // Solo /login rebota con sesión: /activate-account, /reset-password y
  // /auth/confirm son parte de los flujos que llegan por correo, que
  // establecen la sesión ANTES de definir la contraseña —rebotarlos por
  // "tener sesión" seria rebotarlos justo cuando el flujo va bien—;
  // /forgot-password es inofensivo con sesión; y /unauthorized aplica
  // justo a usuarios con sesión sin permisos.
  if (hasSession && pathname === '/login') {
    return redirectTo('/dashboard')
  }

  return supabaseResponse
}
