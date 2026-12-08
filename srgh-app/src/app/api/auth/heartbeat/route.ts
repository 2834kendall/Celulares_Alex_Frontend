import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' }

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  const host = request.headers.get('host')
  if (!origin || !host) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/**
 * Registra actividad interactiva real del usuario en Postgres
 * (`sgrh_registrar_actividad()`). Si la sesión ya venció por inactividad o fue
 * revocada, limpia cookies localmente (`scope: 'local'`) y responde 401.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { ok: false, error: 'Origen no permitido.' },
      { status: 403, headers: NO_STORE_HEADERS }
    )
  }

  const supabase = await createClient()
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims()

  if (claimsError || !claimsData?.claims) {
    await supabase.auth.signOut({ scope: 'local' })
    return NextResponse.json(
      { ok: false, expired: true },
      { status: 401, headers: NO_STORE_HEADERS }
    )
  }

  let active: boolean | null = null
  let rpcError: unknown = null
  try {
    const res = await supabase.rpc('sgrh_registrar_actividad')
    active = res.data
    rpcError = res.error
  } catch (err) {
    rpcError = err
  }

  // Ante errores transitorios de BD/red, NO revocamos la sesión viva:
  // respondemos 503 para que el cliente reintente con backoff.
  if (rpcError) {
    return NextResponse.json(
      { ok: false, error: 'Servicio temporalmente no disponible.' },
      { status: 503, headers: NO_STORE_HEADERS }
    )
  }

  if (active !== true) {
    await supabase.auth.signOut({ scope: 'local' })
    return NextResponse.json(
      { ok: false, expired: true },
      { status: 401, headers: NO_STORE_HEADERS }
    )
  }

  // Devolvemos timeout y tiempo restante reales desde Postgres para que las
  // pestañas se mantengan sincronizadas si cambia `rol_inactividad_min` o el rol.
  let inactividadMin: number | null = null
  let remainingMs: number | null = null
  try {
    const { data: stateData } = await supabase.rpc('sgrh_estado_sesion')
    const row = Array.isArray(stateData) ? stateData[0] : stateData
    if (row) {
      inactividadMin = typeof row.inactividad_min === 'number' ? row.inactividad_min : null
      remainingMs = typeof row.restante_seg === 'number' ? row.restante_seg * 1_000 : null
    }
  } catch {
    // El pulso ya quedó confirmado; las métricas de sincronización son best-effort.
  }

  return NextResponse.json({ ok: true, inactividadMin, remainingMs }, { headers: NO_STORE_HEADERS })
}
