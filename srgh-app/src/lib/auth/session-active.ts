import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'

export interface SessionState {
  vigente: boolean
  /** Minutos de inactividad efectivos del rol activo en BD; null = kiosco permanente. */
  inactividadMin: number | null
  /** Segundos restantes respecto a now() de Postgres; null si es permanente o inválida. */
  restanteSeg: number | null
}

/**
 * Consulta en Postgres el estado completo en vivo de la sesión (vigencia,
 * límite de inactividad del rol real en `sgrh_usuarios_empresa_rol` y
 * segundos restantes respecto a `now()` de Postgres). Devuelve `null` ante
 * error de transporte/BD.
 */
export const getSessionState = cache(async (): Promise<SessionState | null> => {
  try {
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('sgrh_estado_sesion')
    const row = Array.isArray(data) ? data[0] : data
    if (error || !row) {
      return null
    }
    return {
      vigente: row.vigente === true,
      inactividadMin: typeof row.inactividad_min === 'number' ? row.inactividad_min : null,
      restanteSeg: typeof row.restante_seg === 'number' ? row.restante_seg : null,
    }
  } catch {
    return null
  }
})

/**
 * Verifica en Postgres si la sesión del JWT sigue vigente (`auth.sessions`,
 * usuario no baneado, `usr_activo = true` y asignación activa en la empresa
 * del token). Fail-closed ante cualquier error o respuesta inesperada.
 *
 * `cache`: memoiza la verificación durante el request de servidor para que
 * `DashboardLayout` y `requirePermission()` compartan una sola RPC.
 */
export const isSessionActive = cache(async (): Promise<boolean> => {
  try {
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('sgrh_sesion_vigente')
    return !error && data === true
  } catch {
    return false
  }
})

/**
 * Lee los claims del JWT y, solo cuando hay sesión, confirma contra Postgres
 * que sigue vigente. Visitantes anónimos resuelven `null` sin viajar a BD.
 */
export const getActiveSessionClaims = cache(async () => {
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getClaims()

  if (error || !data?.claims) {
    return null
  }

  const active = await isSessionActive()
  if (!active) {
    return null
  }

  return data.claims
})
