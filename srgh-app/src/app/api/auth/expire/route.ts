import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { MARCA_CONTEXTO_COOKIE } from '@/lib/empresa/marca-contexto-cookie'
import { DASHBOARD_PREFS_COOKIE } from '@/modules/dashboard/lib/prefsCookie'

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
 * Cierra la sesión local del dispositivo (`scope: 'local'`) cuando el monitor
 * de inactividad llega a cero y limpia cookies de preferencias de usuario.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { ok: false, error: 'Origen no permitido.' },
      { status: 403, headers: NO_STORE_HEADERS }
    )
  }

  const supabase = await createClient()
  await supabase.auth.signOut({ scope: 'local' })

  const store = await cookies()
  store.delete(DASHBOARD_PREFS_COOKIE)
  store.delete(MARCA_CONTEXTO_COOKIE)

  return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS })
}
