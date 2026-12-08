import Link from 'next/link'
import { ArrowLeft, Clock, LogIn, ShieldX } from 'lucide-react'
import { AUTH_SUBMIT, SubmitSheen } from '@/modules/auth/components/AuthShell'
import { LogoutButton } from '@/modules/auth/components/LogoutButton'
import { PublicStateScreen } from '@/modules/auth/components/PublicStateScreen'
import type { AccessExit } from '@/modules/auth/lib/accessExit'

/* Salida secundaria: mismo tamaño que AUTH_SUBMIT, sin relleno. */
const AUTH_SECONDARY =
  'flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 py-3 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-60 auth-short:py-2.5'

const DESCRIPTION: Record<AccessExit, string> = {
  home: 'Tu usuario no tiene permiso para ver esta sección. Si lo necesitás, pedíselo a un administrador.',
  logout:
    'Tu usuario todavía no tiene permisos asignados en el sistema. Pedile a un administrador que te los asigne.',
  login: 'Tu sesión no está activa. Iniciá sesión para continuar.',
}

const EXPIRED_DESCRIPTION =
  'Tu sesión se cerró por inactividad o fue finalizada. Iniciá sesión de nuevo para continuar.'

/**
 * Pantalla de "acceso no autorizado" (o sesión expirada), con el guardia de
 * las escenas de estado. Lo que ofrece depende de quién llega (ver accessExit).
 */
export function AccessDenied({ exit, expired = false }: { exit: AccessExit; expired?: boolean }) {
  return (
    <PublicStateScreen
      kind="forbidden"
      badge={expired ? <Clock className="h-6 w-6" /> : <ShieldX className="h-6 w-6" />}
      title={expired ? 'Sesión expirada' : 'Acceso no autorizado'}
      description={expired ? EXPIRED_DESCRIPTION : DESCRIPTION[exit]}
    >
      {exit === 'home' && (
        <>
          <Link href="/dashboard" className={AUTH_SUBMIT}>
            <SubmitSheen />
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Volver al inicio
          </Link>
          <LogoutButton label="Cerrar sesión" className={AUTH_SECONDARY} />
        </>
      )}
      {exit === 'logout' && (
        <LogoutButton label="Volver al inicio de sesión" className={AUTH_SUBMIT} />
      )}
      {exit === 'login' && (
        <Link href="/login" className={AUTH_SUBMIT}>
          <SubmitSheen />
          <LogIn className="h-4 w-4" aria-hidden="true" />
          Iniciar sesión
        </Link>
      )}
    </PublicStateScreen>
  )
}
