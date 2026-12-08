/**
 * Opciones de la cookie de sesion, compartidas por los clientes de Supabase
 * del servidor (`server.ts` y `proxy.ts`). Tienen que decir lo mismo en ambos;
 * si no, cada uno reescribe la cookie con atributos distintos y el ultimo en
 * correr gana.
 *
 * ── Por que existe ─────────────────────────────────────────────────────────
 * Sin esto la cookie `sb-*` se crea con el default de @supabase/ssr, del
 * orden de 400 dias. ESA es la razon por la que una sesion se siente eterna,
 * y no `jwt_expiry`: el access token dura una hora, pero el refresh token
 * vive en la cookie y se renueva solo mientras la cookie exista.
 *
 * ── HttpOnly ───────────────────────────────────────────────────────────────
 * No existe `createBrowserClient` en la aplicacion: toda lectura y escritura
 * autenticada corre en el servidor (Server Components, Server Actions y Route
 * Handlers), y los permisos llegan a la UI por props del servidor. Por eso la
 * cookie de sesion lleva `httpOnly: true` y nunca queda expuesta a JavaScript.
 */

/**
 * Siete dias. Tope maximo de la cookie del navegador como red de seguridad
 * adicional al control de inactividad por rol.
 */
export const SESSION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 7

export const sessionCookieOptions = {
  path: '/',
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
} as const

/**
 * Impone el tope `SESSION_COOKIE_MAX_AGE_SECONDS` y `httpOnly: true` en
 * `setAll` de `server.ts` y `proxy.ts`.
 *
 * `@supabase/ssr` v0.12.0 sobreescribe `maxAge` con su default de 400 dias al
 * construir `setCookieOptions`, descartando `cookieOptions.maxAge`. Re-aplicar
 * el tope aqui (preservando `maxAge: 0` al borrar cookies) garantiza que la
 * cookie de sesion nunca supere 7 dias.
 */
export function withCappedSessionCookieOptions<
  T extends { maxAge?: number } = Record<string, never>,
>(value: string, options?: T) {
  const isDeleting = value === '' || options?.maxAge === 0
  const maxAge = isDeleting
    ? 0
    : Math.min(options?.maxAge ?? SESSION_COOKIE_MAX_AGE_SECONDS, SESSION_COOKIE_MAX_AGE_SECONDS)

  return {
    ...sessionCookieOptions,
    ...options,
    httpOnly: true as const,
    maxAge,
  }
}
