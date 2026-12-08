import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { UnsavedChangesProvider } from '@/components/ui/UnsavedChangesProvider'
import { useUnsavedChanges } from '@/hooks/useUnsavedChanges'
import {
  ACTIVITY_STORAGE_KEY,
  EXPIRED_STORAGE_KEY,
  SessionActivityGuard,
} from './SessionActivityGuard'

vi.mock('nextjs-nav-guard', () => ({
  NavigationGuardProvider: ({ children }: { children: React.ReactNode }) => children,
  useNavigationGuard: vi.fn(),
}))

function DirtyFormHarness({ busy = false }: { busy?: boolean }) {
  useUnsavedChanges({ label: 'el empleado', value: 'editado', dirty: true, busy })
  return <div>Formulario con cambios</div>
}

function okHeartbeatResponse(inactividadMin = 15, remainingMs = inactividadMin * 60_000) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, inactividadMin, remainingMs }),
  } as Response
}

describe('<SessionActivityGuard />', () => {
  let replaceSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-06T12:00:00Z'))
    vi.clearAllMocks()
    window.localStorage.clear()
    replaceSpy = vi.fn()
    vi.stubGlobal('location', {
      href: 'https://app.sgrh.cr/dashboard',
      origin: 'https://app.sgrh.cr',
      pathname: '/dashboard',
      replace: replaceSpy,
      assign: vi.fn(),
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okHeartbeatResponse()))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('es completamente inerte cuando inactividadMin es null (kiosco)', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
    const { container } = render(<SessionActivityGuard inactividadMin={null} />)

    expect(container).toBeEmptyDOMElement()

    fireEvent.pointerDown(window)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120 * 60_000)
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(replaceSpy).not.toHaveBeenCalled()
  })

  it('no escribe ACTIVITY_STORAGE_KEY al montar y parte desde initialRemainingMs de Postgres', async () => {
    render(<SessionActivityGuard inactividadMin={15} initialRemainingMs={3 * 60_000} />)

    // Al montar no reescribe localStorage (no desarma avisos en otras pestañas)
    expect(window.localStorage.getItem(ACTIVITY_STORAGE_KEY)).toBeNull()

    // Con 3 min restantes en BD, al pasar 1 min aparece el aviso de 2:00
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('2:00')).toBeInTheDocument()
  })

  it('envía heartbeat cada 60 s SOLO si hubo interacción real y sincroniza localStorage con throttle', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
    render(<SessionActivityGuard inactividadMin={15} />)

    // Sin interacción real durante 2 minutos: no envía heartbeat
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000)
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // Interacción real: actualiza storage y el primer tick dispara heartbeat #1
    fireEvent.pointerDown(window)
    const afterFirst = window.localStorage.getItem(ACTIVITY_STORAGE_KEY)
    expect(afterFirst).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/heartbeat',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' })
    )

    // Interacción dentro de la ventana de 5 s de throttle no reescribe storage
    const afterSync = window.localStorage.getItem(ACTIVITY_STORAGE_KEY)
    fireEvent.keyDown(window, { key: 'a' })
    expect(window.localStorage.getItem(ACTIVITY_STORAGE_KEY)).toBe(afterSync)

    // Tras 6 s un wheel físico sí actualiza localStorage (un scroll sintético no) y al cumplirse 60 s envía heartbeat #2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000)
    })
    fireEvent.scroll(window)
    expect(window.localStorage.getItem(ACTIVITY_STORAGE_KEY)).toBe(afterSync)

    fireEvent.wheel(window)
    expect(window.localStorage.getItem(ACTIVITY_STORAGE_KEY)).not.toBe(afterSync)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Sin nueva interacción, el siguiente minuto no vuelve a pulsar
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('muestra aviso en portal z-[110] 2 min antes, bloquea auto-heartbeat en aviso y «Seguir trabajando» renueva (incluso con respuesta sin JSON)', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('no json')
      },
    } as unknown as Response)

    render(<SessionActivityGuard inactividadMin={15} />)

    // Simulamos actividad pendiente que no alcanzó los 60 s y luego suspensión hasta la ventana de aviso
    fireEvent.pointerDown(window)
    vi.setSystemTime(Date.now() + 13 * 60_000)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'))
    })

    // En ventana de aviso NO dispara heartbeat automático
    expect(fetchMock).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.parentElement).toBe(document.body)
    expect(dialog.className).toContain('z-[110]')

    // Escape e interacciones pasivas no cierran el modal
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.pointerDown(window)
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()

    // «Seguir trabajando» dispara heartbeat explícito y cierra el modal
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /seguir trabajando/i }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('expira al llegar a cero manteniendo modal bloqueante, omitiendo UnsavedChangesProvider/beforeunload y navegando con location.replace', async () => {
    let resolveExpire: ((value: Response) => void) | undefined
    const fetchMock = vi.mocked(globalThis.fetch)
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveExpire = resolve
        })
    )

    render(
      <UnsavedChangesProvider>
        <DirtyFormHarness busy />
        <SessionActivityGuard inactividadMin={15} />
      </UnsavedChangesProvider>
    )

    // Al llegar a 15 min entra en estado bloqueante «Cerrando sesión…» mientras resuelve /api/auth/expire
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000)
    })
    expect(screen.getByRole('heading', { name: /cerrando sesión/i })).toBeInTheDocument()
    expect(replaceSpy).not.toHaveBeenCalled()

    await act(async () => {
      resolveExpire?.({ ok: true, status: 200 } as Response)
    })

    // beforeunload quedó desactivado y no se mostró «¿Salir sin guardar?»
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(false)
    expect(screen.queryByText(/salir sin guardar/i)).not.toBeInTheDocument()
    expect(replaceSpy).toHaveBeenCalledWith('/unauthorized?motivo=expirada')
    expect(window.localStorage.getItem(EXPIRED_STORAGE_KEY)).toBeTruthy()
  })

  it('corta /api/auth/expire por timeout y permite «Cerrar sesión» manual hacia /login', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
    fetchMock.mockImplementationOnce(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )

    render(<SessionActivityGuard inactividadMin={15} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(13 * 60_000)
    })
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /cerrar sesión/i }))
    })
    // Timeout de 4.5 s aborta la petición colgada y redirige a /login (no a Sesión expirada)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(replaceSpy).toHaveBeenCalledWith('/login')
  })

  it('sincroniza actividad (synced/unsynced), cambios de timeout y expiración entre pestañas', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
    render(<SessionActivityGuard inactividadMin={15} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(13 * 60_000)
    })
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()

    // Otra pestaña envía actividad sin sincronizar aún -> cierra aviso y marca pendiente para esta pestaña
    const now = Date.now()
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: ACTIVITY_STORAGE_KEY,
          newValue: JSON.stringify({
            deadline: now + 15 * 60_000,
            timeoutMs: 15 * 60_000,
            synced: false,
          }),
        })
      )
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    // Payload sincronizado acorta el timeout, payloads viejos o inválidos no rompen
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: ACTIVITY_STORAGE_KEY, newValue: 'not-json' })
      )
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: ACTIVITY_STORAGE_KEY,
          newValue: JSON.stringify({ deadline: 'bad' }),
        })
      )
      // Unsynced más viejo que nuestro deadline se ignora
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: ACTIVITY_STORAGE_KEY,
          newValue: JSON.stringify({
            deadline: now + 60_000,
            timeoutMs: 15 * 60_000,
            synced: false,
          }),
        })
      )
      // Synced dentro de la ventana de 2 min mantiene el deadline sin ocultar aviso
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: ACTIVITY_STORAGE_KEY,
          newValue: JSON.stringify({
            deadline: now + 90_000,
            timeoutMs: 10 * 60_000,
            synced: true,
          }),
        })
      )
      window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated', newValue: '1' }))
    })

    // Expiración desde otra pestaña redirige sin llamar /api/auth/expire y descarta duplicados
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: EXPIRED_STORAGE_KEY, newValue: String(Date.now()) })
      )
      window.dispatchEvent(
        new StorageEvent('storage', { key: EXPIRED_STORAGE_KEY, newValue: String(Date.now()) })
      )
      fireEvent.pointerDown(window)
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(replaceSpy).toHaveBeenCalledTimes(1)
    expect(replaceSpy).toHaveBeenCalledWith('/unauthorized?motivo=expirada')
  })

  it('aplica backoff exponencial ante 503/red y redirige de inmediato ante 401', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ ok: false, status: 401 } as Response)

    render(<SessionActivityGuard inactividadMin={15} />)

    fireEvent.pointerDown(window)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Backoff paso 1 (15 s): a los 10 s NO reintenta
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // A los 15 s reintenta (fallo de red -> backoff paso 2: 30 s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // A los 30 s recibe 401 -> expira de inmediato
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(replaceSpy).toHaveBeenCalledWith('/unauthorized?motivo=expirada')
  })

  it('comparte la promesa en vuelo, no expira mientras renueva, muestra error si falla y aborta limpio al desmontar', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    let resolveFirst: ((value: Response) => void) | undefined
    const fetchMock = vi.mocked(globalThis.fetch)
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)

    const { unmount } = render(
      <SessionActivityGuard inactividadMin={15} initialRemainingMs={121_000} />
    )

    // Entra en ventana de aviso (1:59) y pulsa «Seguir trabajando»
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /seguir trabajando/i }))
    })
    expect(screen.getByRole('button', { name: /renovando/i })).toBeDisabled()

    // Aunque el reloj cruce 0 s mientras el heartbeat está en vuelo, NO expira todavía
    await act(async () => {
      await vi.advanceTimersByTimeAsync(125_000)
    })
    expect(replaceSpy).not.toHaveBeenCalled()

    await act(async () => {
      resolveFirst?.(okHeartbeatResponse(15, 15 * 60_000))
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    // Vuelve a aviso y «Seguir trabajando» falla con 503 -> muestra alerta inline
    await act(async () => {
      await vi.advanceTimersByTimeAsync(13 * 60_000)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /seguir trabajando/i }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent(/no pudimos renovar/i)

    // Una petición en vuelo abortada/resuelta tras desmontar NO navega (ni al resolver ni al rechazar)
    let resolveAfterUnmount: ((value: Response) => void) | undefined
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveAfterUnmount = resolve
        })
    )
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /seguir trabajando/i }))
    })
    unmount()
    await act(async () => {
      resolveAfterUnmount?.({ ok: false, status: 401 } as Response)
    })
    expect(replaceSpy).not.toHaveBeenCalled()
  })

  it('abre el aviso de inmediato si monta dentro de los últimos 2 min e impide que una interacción tardía reinicie el reloj', async () => {
    const first = render(<SessionActivityGuard inactividadMin={15} initialRemainingMs={90_000} />)

    // Antes del primer tick, un clic o scroll no puede cancelar el aviso ni escribir storage
    fireEvent.pointerDown(window)
    fireEvent.scroll(window)
    expect(window.localStorage.getItem(ACTIVITY_STORAGE_KEY)).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('1:30')).toBeInTheDocument()
    first.unmount()

    // Si la pestaña estuvo dormida y cruzó la ventana de 2 min antes del próximo tick,
    // hacer clic al volver muestra el aviso en vez de reiniciar el contador
    render(<SessionActivityGuard inactividadMin={15} />)
    vi.setSystemTime(Date.now() + 13 * 60_000 + 30_000)
    await act(async () => {
      fireEvent.pointerDown(window)
    })
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('1:30')).toBeInTheDocument()
  })

  it('cubre 200 sin campos numéricos, 401 desde «Seguir trabajando» y desmontaje durante fetch/expire', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      } as Response)
      .mockResolvedValueOnce({ ok: false, status: 401 } as Response)

    const { unmount } = render(
      <SessionActivityGuard inactividadMin={15} initialRemainingMs={90_000} />
    )

    // Entra en aviso y renueva con 200 sin inactividadMin ni remainingMs
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /seguir trabajando/i }))
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    // Vuelve a aviso y «Seguir trabajando» recibe 401 -> expira sin mostrar stayError
    await act(async () => {
      await vi.advanceTimersByTimeAsync(13 * 60_000)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /seguir trabajando/i }))
    })
    expect(replaceSpy).toHaveBeenCalledWith('/unauthorized?motivo=expirada')
    unmount()

    // Desmontar mientras /api/auth/heartbeat rechaza y mientras /api/auth/expire está en vuelo no navega
    replaceSpy.mockClear()
    let rejectHb: ((e: Error) => void) | undefined
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((_res, rej) => {
          rejectHb = rej
        })
    )
    const first = render(<SessionActivityGuard inactividadMin={15} initialRemainingMs={90_000} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /seguir trabajando/i }))
    })
    first.unmount()
    await act(async () => {
      rejectHb?.(new Error('aborted'))
    })
    expect(replaceSpy).not.toHaveBeenCalled()

    let resolveExpire: ((v: Response) => void) | undefined
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((res) => {
          resolveExpire = res
        })
    )
    const second = render(<SessionActivityGuard inactividadMin={15} initialRemainingMs={1_000} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    second.unmount()
    await act(async () => {
      resolveExpire?.({ ok: true, status: 200 } as Response)
    })
    expect(replaceSpy).not.toHaveBeenCalled()
  })

  it('comparte promesa en vuelo si «Seguir trabajando» coincide con un pulso automático y tolera visibilitychange hidden/post-expiry', async () => {
    let resolveAuto: ((value: Response) => void) | undefined
    const fetchMock = vi.mocked(globalThis.fetch)
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveAuto = resolve
        })
    )

    render(<SessionActivityGuard inactividadMin={15} initialRemainingMs={3 * 60_000} />)

    fireEvent.pointerDown(window)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Mientras sigue en vuelo, si se fuerza visibility hidden no hace nada; al resolver sigue sano
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    fireEvent(document, new Event('visibilitychange'))

    // Simulamos entrar en aviso (quedan ~1 min) mientras el pulso sigue en vuelo y hacer clic en «Seguir trabajando»
    vi.setSystemTime(Date.now() + 13 * 60_000)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'))
    })
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /seguir trabajando/i }))
    })
    // Reutilizó la misma promesa en vuelo (no hizo un segundo fetch)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveAuto?.(okHeartbeatResponse(15, 15 * 60_000))
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    // Expiración por suspensión y re-evaluación posterior no-op
    vi.setSystemTime(Date.now() + 20 * 60_000)
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'))
    })
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'))
    })
    expect(replaceSpy).toHaveBeenCalledTimes(1)
  })
})
