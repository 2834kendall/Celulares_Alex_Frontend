import { getActiveSessionClaims } from '@/lib/auth/session-active'
import { AccessDenied } from '@/modules/auth/components/AccessDenied'
import { accessExit } from '@/modules/auth/lib/accessExit'

export default async function UnauthorizedPage({
  searchParams,
}: {
  searchParams: Promise<{ motivo?: string | string[] }>
}) {
  // Solo para elegir la salida (ver accessExit): si la sesión expiró o fue
  // revocada, ofrece "Iniciar sesión" en lugar de "Cerrar sesión".
  const [claims, params] = await Promise.all([getActiveSessionClaims(), searchParams])
  const exit = accessExit(claims)
  const motivo = Array.isArray(params.motivo) ? params.motivo[0] : params.motivo
  const expired = exit === 'login' && motivo === 'expirada'

  return <AccessDenied exit={exit} expired={expired} />
}
