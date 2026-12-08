'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Clock, Loader2 } from 'lucide-react'
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock'
import { useDialog } from '@/hooks/useDialog'
import { useForceLeave } from '@/hooks/useUnsavedChanges'
import { Button } from '@/components/ui/Button'
import { SPINNER } from '@/components/ui/styles'

export const HEARTBEAT_INTERVAL_MS = 60_000
export const WARNING_LEAD_MS = 2 * 60_000
export const EXPIRE_TIMEOUT_MS = 4_500
export const ACTIVITY_STORAGE_KEY = 'sgrh:last-activity-at'
export const EXPIRED_STORAGE_KEY = 'sgrh:session-expired-at'

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
const STORAGE_WRITE_THROTTLE_MS = 5_000
const TICK_MS = 1_000
const BACKOFF_STEPS_MS = [15_000, 30_000, 60_000] as const
const EXPIRED_URL = '/unauthorized?motivo=expirada'
const LOGIN_URL = '/login'

interface ActivityPayload {
  deadline: number
  timeoutMs: number
  synced: boolean
}

function safeSetStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Almacenamiento bloqueado o cuota agotada: degradar sin romper el guard.
  }
}

function parseActivityPayload(raw: string): ActivityPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ActivityPayload>
    if (
      typeof parsed.deadline === 'number' &&
      Number.isFinite(parsed.deadline) &&
      typeof parsed.timeoutMs === 'number' &&
      Number.isFinite(parsed.timeoutMs) &&
      parsed.timeoutMs > 0
    ) {
      return {
        deadline: parsed.deadline,
        timeoutMs: parsed.timeoutMs,
        synced: parsed.synced === true,
      }
    }
    return null
  } catch {
    return null
  }
}

function formatRemaining(seconds: number): string {
  const safe = Math.max(0, seconds)
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

interface WarningModalProps {
  secondsLeft: number
  extending: boolean
  closing: boolean
  errorMessage: string | null
  onStay: () => void
  onSignOut: () => void
}

function SessionWarningModal({
  secondsLeft,
  extending,
  closing,
  errorMessage,
  onStay,
  onSignOut,
}: WarningModalProps) {
  useBodyScrollLock()
  const titleId = useId()
  const messageId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  // Escape no cierra el aviso: exige acción explícita («Seguir trabajando» o «Cerrar sesión»).
  useDialog(panelRef, () => {})

  return (
    <div
      className="animate-fade-in fixed inset-0 z-[110] flex items-start justify-center overflow-y-auto bg-slate-950/50 px-4 py-4 backdrop-blur-[2px] print:hidden sm:items-center sm:py-5"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={messageId}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="animate-fade-in w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl ring-1 ring-slate-900/5 outline-none sm:p-7"
      >
        <div className="flex items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-amber-50 text-amber-600">
            <Clock className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 id={titleId} className="text-base font-bold text-slate-900 sm:text-lg">
              {closing ? 'Cerrando sesión…' : 'Tu sesión está por vencer'}
            </h3>
            <p id={messageId} className="mt-2 text-sm leading-6 text-slate-600">
              {closing ? (
                'Estamos cerrando tu sesión de forma segura. En un momento te redirigimos.'
              ) : (
                <>
                  Por inactividad, tu sesión se cerrará automáticamente en{' '}
                  <span className="font-semibold tabular-nums text-slate-900">
                    {formatRemaining(secondsLeft)}
                  </span>
                  . Elegí «Seguir trabajando» para mantenerla activa.
                </>
              )}
            </p>
            {errorMessage && !closing && (
              <p role="alert" className="mt-2 text-xs font-medium text-rose-700">
                {errorMessage}
              </p>
            )}
          </div>
        </div>

        {!closing && (
          <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
            <Button variant="secondary" size="lg" onClick={onSignOut} disabled={extending}>
              Cerrar sesión
            </Button>
            <Button variant="primary" size="lg" onClick={onStay} disabled={extending} autoFocus>
              {extending ? (
                <>
                  <Loader2 aria-hidden="true" className={SPINNER} /> Renovando
                </>
              ) : (
                'Seguir trabajando'
              )}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

interface SessionActivityGuardProps {
  /** Minutos de inactividad del rol. `null` = sin límite (inerte, p. ej. kiosco). */
  inactividadMin: number | null
  /** Milisegundos restantes calculados por Postgres al cargar el shell. */
  initialRemainingMs?: number | null
}

/**
 * Monitor de inactividad en el cliente:
 * - Inerte cuando `inactividadMin === null`.
 * - Parte del tiempo restante real calculado por Postgres (`initialRemainingMs`)
 *   y nunca reescribe `localStorage` al montar sin interacción humana.
 * - Escucha interacción física real (`pointerdown`, `keydown`, `wheel`, `touchstart`)
 *   sin reaccionar a `scroll` sintético/restauración del navegador, sincroniza pestañas
 *   vía `localStorage` y pulsa `POST /api/auth/heartbeat` cada 60 s SOLO ante actividad
 *   real (con backoff ante 5xx/red y sin pulsar en automático dentro de la ventana de
 *   aviso de 2 min).
 * - Renderiza el aviso en un portal `z-[110]` con focus trap (`useDialog`).
 * - Al vencer, mantiene el modal bloqueante durante `POST /api/auth/expire`
 *   (timeout acotado), desactiva `UnsavedChangesProvider`/`beforeunload` con
 *   `useForceLeave()` y navega con `window.location.replace(...)`.
 */
export function SessionActivityGuard({
  inactividadMin,
  initialRemainingMs = null,
}: SessionActivityGuardProps) {
  const forceLeave = useForceLeave()
  const [warningSecondsLeft, setWarningSecondsLeft] = useState<number | null>(null)
  const [extending, setExtending] = useState(false)
  const [closing, setClosing] = useState(false)
  const [stayError, setStayError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const timeoutMsRef = useRef<number>(0)
  const deadlineRef = useRef<number>(0)
  const lastStorageWriteRef = useRef<number>(0)
  const nextHeartbeatAllowedAtRef = useRef<number>(0)
  const backoffIndexRef = useRef<number>(0)
  const hasPendingActivityRef = useRef(false)
  const warningOpenRef = useRef(false)
  const inFlightHeartbeatRef = useRef<Promise<boolean> | null>(null)
  const heartbeatAbortRef = useRef<AbortController | null>(null)
  const expiringRef = useRef(false)

  const expireSession = useCallback(
    async (notifyServer: boolean, destination: string = EXPIRED_URL) => {
      if (expiringRef.current || !mountedRef.current) return
      expiringRef.current = true
      warningOpenRef.current = true
      setStayError(null)
      setClosing(true)
      setWarningSecondsLeft(0)

      if (notifyServer) {
        if (destination === EXPIRED_URL) {
          safeSetStorage(EXPIRED_STORAGE_KEY, String(Date.now()))
        }
        const controller = new AbortController()
        const timer = window.setTimeout(() => controller.abort(), EXPIRE_TIMEOUT_MS)
        try {
          await fetch('/api/auth/expire', {
            method: 'POST',
            credentials: 'same-origin',
            signal: controller.signal,
          })
        } catch {
          // Si falla la red o el timeout, igualmente cerramos la vista local.
        } finally {
          window.clearTimeout(timer)
        }
      }

      if (!mountedRef.current) return
      forceLeave(() => {
        window.location.replace(destination)
      })
    },
    [forceLeave]
  )

  const sendHeartbeat = useCallback((): Promise<boolean> => {
    if (inFlightHeartbeatRef.current) return inFlightHeartbeatRef.current

    const controller = new AbortController()
    heartbeatAbortRef.current = controller

    const run = (async (): Promise<boolean> => {
      try {
        const response = await fetch('/api/auth/heartbeat', {
          method: 'POST',
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (!mountedRef.current) return false

        if (response.status === 401) {
          safeSetStorage(EXPIRED_STORAGE_KEY, String(Date.now()))
          await expireSession(false, EXPIRED_URL)
          return false
        }

        if (response.ok) {
          const now = Date.now()
          let serverTimeoutMs = timeoutMsRef.current
          let serverRemainingMs: number | null = null
          try {
            const body = (await response.json()) as {
              inactividadMin?: number | null
              remainingMs?: number | null
            }
            if (typeof body.inactividadMin === 'number' && body.inactividadMin > 0) {
              serverTimeoutMs = body.inactividadMin * 60_000
            }
            if (typeof body.remainingMs === 'number' && body.remainingMs >= 0) {
              serverRemainingMs = body.remainingMs
            }
          } catch {
            // Respuesta 200 sin cuerpo JSON: usar el timeout local vigente.
          }

          timeoutMsRef.current = serverTimeoutMs
          const nextDeadline =
            serverRemainingMs !== null ? now + serverRemainingMs : now + serverTimeoutMs
          deadlineRef.current = nextDeadline
          backoffIndexRef.current = 0
          nextHeartbeatAllowedAtRef.current = now + HEARTBEAT_INTERVAL_MS
          hasPendingActivityRef.current = false
          lastStorageWriteRef.current = now
          safeSetStorage(
            ACTIVITY_STORAGE_KEY,
            JSON.stringify({
              deadline: nextDeadline,
              timeoutMs: serverTimeoutMs,
              synced: true,
            } satisfies ActivityPayload)
          )
          return true
        }

        // Error transitorio (503 / 5xx): backoff exponencial para no saturar /api/auth/heartbeat.
        const step =
          BACKOFF_STEPS_MS[Math.min(backoffIndexRef.current, BACKOFF_STEPS_MS.length - 1)]
        backoffIndexRef.current += 1
        nextHeartbeatAllowedAtRef.current = Date.now() + step
        return false
      } catch {
        if (!mountedRef.current) return false
        const step =
          BACKOFF_STEPS_MS[Math.min(backoffIndexRef.current, BACKOFF_STEPS_MS.length - 1)]
        backoffIndexRef.current += 1
        nextHeartbeatAllowedAtRef.current = Date.now() + step
        return false
      } finally {
        inFlightHeartbeatRef.current = null
        heartbeatAbortRef.current = null
      }
    })()

    inFlightHeartbeatRef.current = run
    return run
  }, [expireSession])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      heartbeatAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (inactividadMin === null) return

    const initialTimeoutMs = inactividadMin * 60_000
    const initialNow = Date.now()
    const startingRemainingMs =
      initialRemainingMs !== null
        ? Math.min(initialRemainingMs, initialTimeoutMs)
        : initialTimeoutMs

    timeoutMsRef.current = initialTimeoutMs
    deadlineRef.current = initialNow + startingRemainingMs
    lastStorageWriteRef.current = 0
    nextHeartbeatAllowedAtRef.current = initialNow + HEARTBEAT_INTERVAL_MS
    backoffIndexRef.current = 0
    hasPendingActivityRef.current = false
    warningOpenRef.current = startingRemainingMs <= WARNING_LEAD_MS
    expiringRef.current = false

    const evaluate = () => {
      if (expiringRef.current || !mountedRef.current) return
      const now = Date.now()
      const remainingMs = deadlineRef.current - now

      if (remainingMs <= 0) {
        if (inFlightHeartbeatRef.current) return
        void expireSession(true, EXPIRED_URL)
        return
      }

      if (remainingMs <= WARNING_LEAD_MS) {
        warningOpenRef.current = true
        hasPendingActivityRef.current = false
        setWarningSecondsLeft(Math.ceil(remainingMs / 1_000))
        return
      }

      if (
        hasPendingActivityRef.current &&
        now >= nextHeartbeatAllowedAtRef.current &&
        !inFlightHeartbeatRef.current
      ) {
        void sendHeartbeat()
      }
    }

    const onActivity = () => {
      if (expiringRef.current || warningOpenRef.current) return
      const now = Date.now()
      if (deadlineRef.current - now <= WARNING_LEAD_MS) {
        evaluate()
        return
      }
      const nextDeadline = now + timeoutMsRef.current
      deadlineRef.current = nextDeadline
      hasPendingActivityRef.current = true

      if (now - lastStorageWriteRef.current >= STORAGE_WRITE_THROTTLE_MS) {
        lastStorageWriteRef.current = now
        safeSetStorage(
          ACTIVITY_STORAGE_KEY,
          JSON.stringify({
            deadline: nextDeadline,
            timeoutMs: timeoutMsRef.current,
            synced: false,
          } satisfies ActivityPayload)
        )
      }
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key === EXPIRED_STORAGE_KEY && event.newValue) {
        void expireSession(false, EXPIRED_URL)
        return
      }
      if (event.key === ACTIVITY_STORAGE_KEY && event.newValue) {
        const payload = parseActivityPayload(event.newValue)
        if (!payload) return
        timeoutMsRef.current = payload.timeoutMs
        if (payload.synced) {
          deadlineRef.current = payload.deadline
        } else if (payload.deadline > deadlineRef.current) {
          deadlineRef.current = payload.deadline
          hasPendingActivityRef.current = true
        }
        if (deadlineRef.current - Date.now() > WARNING_LEAD_MS) {
          warningOpenRef.current = false
          setWarningSecondsLeft(null)
          setStayError(null)
        }
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        evaluate()
      }
    }

    for (const eventName of ACTIVITY_EVENTS) {
      window.addEventListener(eventName, onActivity, { passive: true, capture: true })
    }
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', onVisibilityChange)

    const initialCheck = window.setTimeout(evaluate, 0)
    const timer = window.setInterval(evaluate, TICK_MS)

    return () => {
      window.clearTimeout(initialCheck)
      window.clearInterval(timer)
      for (const eventName of ACTIVITY_EVENTS) {
        window.removeEventListener(eventName, onActivity, { capture: true })
      }
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [inactividadMin, initialRemainingMs, expireSession, sendHeartbeat])

  async function handleStaySignedIn() {
    setExtending(true)
    setStayError(null)
    const ok = await sendHeartbeat()
    if (!mountedRef.current) return
    if (ok) {
      warningOpenRef.current = false
      setWarningSecondsLeft(null)
    } else if (!expiringRef.current) {
      setStayError('No pudimos renovar la sesión. Revisá tu conexión e intentá de nuevo.')
    }
    setExtending(false)
  }

  if (inactividadMin === null || warningSecondsLeft === null) {
    return null
  }

  return createPortal(
    <SessionWarningModal
      secondsLeft={warningSecondsLeft}
      extending={extending}
      closing={closing}
      errorMessage={stayError}
      onStay={() => void handleStaySignedIn()}
      onSignOut={() => void expireSession(true, LOGIN_URL)}
    />,
    document.body
  )
}
