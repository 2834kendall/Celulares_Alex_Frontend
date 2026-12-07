import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { KioskScreen } from './KioskScreen'
import { registerKioskMark } from '@/modules/attendance/actions/registerKioskMark'
import { verifyFace } from '@/modules/attendance/actions/verifyFace'
import { getKioskMarkOptions } from '@/modules/attendance/actions/getKioskMarkOptions'
import { getCurrentCoordinates } from '@/modules/attendance/components/kiosk/geolocation'
import { getOrCreateDeviceId } from '@/modules/attendance/components/kiosk/deviceId'
import {
  getQueuedMarks,
  removeQueuedMark,
} from '@/modules/attendance/components/kiosk/offlineQueue'
import {
  preloadFaceScan,
  type FaceScanProps,
} from '@/modules/attendance/components/kiosk/face/FaceScan'
import { playConfirmationCue } from './confirmationCue'

vi.mock('@/modules/attendance/actions/registerKioskMark', () => ({
  registerKioskMark: vi.fn(),
}))
vi.mock('@/modules/attendance/actions/verifyFace', () => ({
  verifyFace: vi.fn(),
}))
vi.mock('@/modules/attendance/actions/getKioskMarkOptions', () => ({
  getKioskMarkOptions: vi.fn(),
}))
vi.mock('@/modules/attendance/components/kiosk/geolocation', () => ({
  getCurrentCoordinates: vi.fn(),
}))
vi.mock('@/modules/attendance/components/kiosk/deviceId', () => ({
  getOrCreateDeviceId: vi.fn(() => 'device-123'),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }))
vi.mock('./confirmationCue', () => ({
  prepareConfirmationCue: vi.fn(),
  playConfirmationCue: vi.fn(),
}))

// FaceScan arrastra MediaPipe y face-api.js (camara y modelo reales): se
// sustituye por un stub que expone sus callbacks para dispararlos a mano.
let faceScanProps: FaceScanProps | null = null
vi.mock('@/modules/attendance/components/kiosk/face/FaceScan', () => ({
  preloadFaceScan: vi.fn(),
  FaceScan: (props: FaceScanProps) => {
    faceScanProps = props
    return <div data-testid="face-scan" />
  },
}))

const mockRegisterKioskMark = vi.mocked(registerKioskMark)
const mockVerifyFace = vi.mocked(verifyFace)
const mockGetKioskMarkOptions = vi.mocked(getKioskMarkOptions)
const mockGetCurrentCoordinates = vi.mocked(getCurrentCoordinates)
const mockGetOrCreateDeviceId = vi.mocked(getOrCreateDeviceId)

const FACE_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i)))
const PAYLOAD = { iv: 'aXY=', data: 'ZGF0YQ==' }
const TICKET = '10.999.firma'

const employees = [
  { employeeId: 10, fullName: 'Ana Perez' },
  { employeeId: 20, fullName: 'Bruno Mora' },
]

const MATCH = {
  ok: true as const,
  status: 'MATCH' as const,
  employeeId: 10,
  fullName: 'Ana Perez',
  confianza: 'alta' as const,
  ticket: TICKET,
}

function setOnline(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { value, configurable: true })
}

async function emitEmbedding() {
  expect(faceScanProps).not.toBeNull()
  await act(async () => {
    await faceScanProps!.onEmbedding(PAYLOAD, { scanMs: 900, fps: 12.4 })
  })
}

/** Renderiza y deja a Ana reconocida por la camara. */
async function renderRecognized() {
  mockVerifyFace.mockResolvedValue(MATCH)
  render(<KioskScreen employees={employees} />)
  await emitEmbedding()
}

describe('<KioskScreen />', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_FACE_VECTOR_KEY', FACE_KEY)
    faceScanProps = null
    setOnline(true)
    mockGetCurrentCoordinates.mockResolvedValue(null)
    mockGetOrCreateDeviceId.mockReturnValue('device-123')
    // Por defecto la persona todavia no marco nada hoy: solo le toca entrar.
    mockGetKioskMarkOptions.mockResolvedValue({ ok: true, allowed: ['entrada'] })
    for (const m of await getQueuedMarks()) {
      await removeQueuedMark(m.id)
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  describe('antes de reconocer', () => {
    it('preloads the kiosk models on mount', async () => {
      render(<KioskScreen employees={employees} />)
      await waitFor(() => expect(preloadFaceScan).toHaveBeenCalledWith(false))
    })

    it('muestra la camara y ningun boton de marca ni selector de nombre', () => {
      render(<KioskScreen employees={employees} />)

      expect(screen.getByTestId('face-scan')).toBeInTheDocument()
      expect(screen.getByText('Mirá a la cámara')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Entrada' })).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    })

    it('sin turnos hoy no enciende la camara', () => {
      render(<KioskScreen employees={[]} />)

      expect(screen.getByText('Hoy no hay turnos en esta sucursal')).toBeInTheDocument()
      expect(screen.queryByTestId('face-scan')).not.toBeInTheDocument()
    })

    it('sin la llave de Face ID no se puede marcar', () => {
      vi.stubEnv('NEXT_PUBLIC_FACE_VECTOR_KEY', '')
      render(<KioskScreen employees={employees} />)

      expect(screen.getByText('Face ID no está configurado')).toBeInTheDocument()
      expect(screen.queryByTestId('face-scan')).not.toBeInTheDocument()
    })

    it('offline no ofrece otra forma de marcar: pide avisar al encargado', async () => {
      setOnline(false)
      render(<KioskScreen employees={employees} />)

      expect(await screen.findByText('Sin conexión')).toBeInTheDocument()
      expect(screen.getByText(/avisá al encargado/)).toBeInTheDocument()
      expect(screen.queryByTestId('face-scan')).not.toBeInTheDocument()
    })
  })

  describe('con el rostro reconocido', () => {
    it('saluda por nombre y ofrece solo las marcas que corresponden', async () => {
      await renderRecognized()

      expect(mockVerifyFace).toHaveBeenCalledWith({
        vector: PAYLOAD,
        dispositivoId: 'device-123',
        metricas: { escaneoMs: 900, fps: 12.4 },
      })
      expect(screen.getByText('Ana Perez')).toBeInTheDocument()
      expect(mockGetKioskMarkOptions).toHaveBeenCalledWith(10)
      expect(await screen.findByRole('button', { name: 'Entrada' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Salida' })).not.toBeInTheDocument()
    })

    it('con el almuerzo abierto solo ofrece su fin', async () => {
      mockGetKioskMarkOptions.mockResolvedValue({ ok: true, allowed: ['fin_almuerzo'] })
      await renderRecognized()

      expect(await screen.findByRole('button', { name: 'Fin de almuerzo' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Inicio de receso' })).not.toBeInTheDocument()
    })

    it('despues de la salida no ofrece ninguna marca', async () => {
      mockGetKioskMarkOptions.mockResolvedValue({ ok: true, allowed: [] })
      await renderRecognized()

      expect(await screen.findByText('Ya registraste tu salida de hoy.')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Entrada' })).not.toBeInTheDocument()
    })

    it('a quien sigue trabajando sin nada que marcar le dice cuando sale, no que ya salio', async () => {
      mockGetKioskMarkOptions.mockResolvedValue({ ok: true, allowed: [], exitOpensAt: '20:45' })
      await renderRecognized()

      expect(await screen.findByText(/Tu salida se habilita a las/)).toBeInTheDocument()
      expect(screen.queryByText('Ya registraste tu salida de hoy.')).not.toBeInTheDocument()
    })

    it('muestra el motivo si el servidor no deja marcar, sin botones', async () => {
      mockGetKioskMarkOptions.mockResolvedValue({
        ok: false,
        error: 'No tenés turno asignado en esta sucursal hoy.',
      })
      await renderRecognized()

      expect(
        await screen.findByText('No tenés turno asignado en esta sucursal hoy.')
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Entrada' })).not.toBeInTheDocument()
    })

    it('reconocer un rostro solo ofrece la entrada; no registra una marca automaticamente', async () => {
      await renderRecognized()
      expect(await screen.findByRole('button', { name: 'Entrada' })).toBeEnabled()
      expect(mockRegisterKioskMark).not.toHaveBeenCalled()
      expect(await getQueuedMarks()).toHaveLength(0)
      expect(screen.queryByText(/^Entrada registrada/)).not.toBeInTheDocument()
    })

    it('un doble toque mientras se guarda envia una sola marca', async () => {
      let finish!: (value: { ok: true }) => void
      mockRegisterKioskMark.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          })
      )
      await renderRecognized()
      const user = userEvent.setup()
      await user.dblClick(await screen.findByRole('button', { name: 'Entrada' }))
      expect(mockRegisterKioskMark).toHaveBeenCalledTimes(1)
      await act(async () => finish({ ok: true }))
      expect(await screen.findByText(/^Entrada registrada/)).toBeInTheDocument()
      expect(mockRegisterKioskMark).toHaveBeenCalledTimes(1)
    })

    it('marca con el ticket facial, las coordenadas y el dispositivo', async () => {
      mockGetCurrentCoordinates.mockResolvedValue({ latitud: 9.9333, longitud: -84.0833 })
      mockRegisterKioskMark.mockResolvedValue({ ok: true })
      const user = userEvent.setup()
      await renderRecognized()

      await user.click(await screen.findByRole('button', { name: 'Entrada' }))

      await waitFor(() =>
        expect(mockRegisterKioskMark).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: 10,
            tipo: 'entrada',
            latitud: 9.9333,
            longitud: -84.0833,
            dispositivoId: 'device-123',
            ticketFacial: TICKET,
            operationId: expect.any(String),
            fechaHora: expect.any(String),
          })
        )
      )
      expect(await screen.findByText(/^Entrada registrada/)).toBeInTheDocument()
    })

    it('shows the employee and the actual event time in the configured clock format', async () => {
      vi.setSystemTime(new Date('2026-11-25T14:02:00Z'))
      mockVerifyFace.mockResolvedValue(MATCH)
      let finish!: (value: { ok: true }) => void
      mockRegisterKioskMark.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          })
      )
      render(<KioskScreen employees={employees} formatoHora="12h" />)
      await emitEmbedding()
      await userEvent.click(await screen.findByRole('button', { name: 'Entrada' }))
      expect(playConfirmationCue).not.toHaveBeenCalled()
      vi.setSystemTime(new Date('2026-11-25T14:03:00Z'))
      await act(async () => finish({ ok: true }))

      expect(await screen.findByText('Entrada registrada · 8:02 a. m.')).toBeInTheDocument()
      expect(screen.getByText('Ana Perez')).toBeInTheDocument()
      expect(mockRegisterKioskMark).toHaveBeenCalledWith(
        expect.objectContaining({ fechaHora: '2026-11-25 08:02:00' })
      )
      expect(playConfirmationCue).toHaveBeenCalledOnce()
    })

    it('permite marcar aunque el GPS no haya respondido', async () => {
      mockGetCurrentCoordinates.mockReturnValue(new Promise(() => {}))
      mockRegisterKioskMark.mockResolvedValue({ ok: true })
      await renderRecognized()
      await userEvent.click(await screen.findByRole('button', { name: 'Entrada' }))
      expect(await screen.findByText(/^Entrada registrada/)).toBeInTheDocument()
      expect(mockRegisterKioskMark).toHaveBeenCalledWith(
        expect.objectContaining({ latitud: null, longitud: null })
      )
    })

    it('tras el exito vuelve a la camara a los 3 segundos', async () => {
      mockRegisterKioskMark.mockResolvedValue({ ok: true })
      const user = userEvent.setup()
      await renderRecognized()

      await user.click(await screen.findByRole('button', { name: 'Entrada' }))
      expect(await screen.findByText(/^Entrada registrada/)).toBeInTheDocument()

      await waitFor(() => expect(screen.getByTestId('face-scan')).toBeInTheDocument(), {
        timeout: 4000,
      })
      expect(screen.queryByText(/^Entrada registrada/)).not.toBeInTheDocument()
    })

    it('si el servidor rechaza la marca, vuelve a preguntar que corresponde', async () => {
      mockRegisterKioskMark.mockResolvedValue({
        ok: false,
        error: 'No corresponde marcar entrada ahora.',
        definitivo: true,
      })
      const user = userEvent.setup()
      await renderRecognized()

      await user.click(await screen.findByRole('button', { name: 'Entrada' }))

      await waitFor(() => expect(mockGetKioskMarkOptions).toHaveBeenCalledTimes(2))
      expect(screen.queryByText(/^Entrada registrada/)).not.toBeInTheDocument()
    })

    it('"No soy yo" descarta la identidad y vuelve a la camara', async () => {
      const user = userEvent.setup()
      await renderRecognized()

      await user.click(await screen.findByRole('button', { name: /No soy yo/ }))

      expect(screen.getByTestId('face-scan')).toBeInTheDocument()
      expect(screen.queryByText('Ana Perez')).not.toBeInTheDocument()
    })

    it('si se corta la red despues de reconocer, la marca se encola con su ticket', async () => {
      vi.setSystemTime(new Date('2026-11-25T14:02:00Z'))
      const user = userEvent.setup()
      await renderRecognized()
      await screen.findByRole('button', { name: 'Entrada' })

      setOnline(false)
      act(() => {
        window.dispatchEvent(new Event('offline'))
      })

      await user.click(screen.getByRole('button', { name: 'Entrada' }))

      expect(await screen.findByText('Entrada guardada · 08:02')).toBeInTheDocument()
      expect(playConfirmationCue).toHaveBeenCalledOnce()
      expect(mockRegisterKioskMark).not.toHaveBeenCalled()
      const queued = await getQueuedMarks()
      expect(queued).toHaveLength(1)
      expect(queued[0].fechaHora).toBe('2026-11-25 08:02:00')
      expect(queued[0]).toMatchObject({ employeeId: 10, tipo: 'entrada', ticketFacial: TICKET })
    })
  })

  describe('cuando Face ID no alcanza', () => {
    it('una solicitud interrumpida no se confunde con un error de camara y permite volver a reconocer', async () => {
      mockVerifyFace.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(MATCH)
      render(<KioskScreen employees={employees} />)
      await emitEmbedding()

      expect(screen.getByText('No pudimos verificarte')).toBeInTheDocument()
      expect(screen.getByText(/No se pudo completar la verificación/)).toBeInTheDocument()
      expect(screen.queryByText('La cámara no está disponible')).not.toBeInTheDocument()
      expect(mockGetKioskMarkOptions).not.toHaveBeenCalled()
      expect(mockRegisterKioskMark).not.toHaveBeenCalled()
      await userEvent.click(screen.getByRole('button', { name: 'Intentar de nuevo' }))
      expect(screen.getByTestId('face-scan')).toBeInTheDocument()
      await emitEmbedding()
      expect(await screen.findByRole('button', { name: 'Entrada' })).toBeEnabled()
      expect(mockRegisterKioskMark).not.toHaveBeenCalled()
    })

    it('mientras la verificacion esta pendiente no muestra marcas ni registra asistencia', async () => {
      let finish!: (value: typeof MATCH) => void
      mockVerifyFace.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          })
      )
      render(<KioskScreen employees={employees} />)
      let pending!: Promise<void>
      act(() => {
        pending = faceScanProps!.onEmbedding(PAYLOAD) as Promise<void>
      })
      expect(screen.getByText('Verificando tu rostro…')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Entrada' })).not.toBeInTheDocument()
      expect(mockRegisterKioskMark).not.toHaveBeenCalled()
      await act(async () => {
        finish(MATCH)
        await pending
      })
      expect(await screen.findByRole('button', { name: 'Entrada' })).toBeEnabled()
      expect(mockRegisterKioskMark).not.toHaveBeenCalled()
    })

    it('DENIED: no reconocido, pide avisar al encargado, sin forma de marcar', async () => {
      mockVerifyFace.mockResolvedValue({ ok: true, status: 'DENIED' })
      render(<KioskScreen employees={employees} />)
      await emitEmbedding()

      expect(screen.getByText('No te reconocimos')).toBeInTheDocument()
      expect(screen.getByText(/avisá al encargado/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Entrada' })).not.toBeInTheDocument()
    })

    it('zona de duda: ofrece reintentar, y reintentar vuelve a la camara', async () => {
      mockVerifyFace.mockResolvedValue({ ok: true, status: 'REQUIRE_PIN' })
      const user = userEvent.setup()
      render(<KioskScreen employees={employees} />)
      await emitEmbedding()

      expect(screen.getByText('No pudimos confirmar tu identidad')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /Intentar de nuevo/ }))
      expect(screen.getByTestId('face-scan')).toBeInTheDocument()
    })

    it('una foto frente a la cámara se rechaza sin consultar al servidor', () => {
      render(<KioskScreen employees={employees} />)

      act(() => {
        faceScanProps!.onSpoof!()
      })

      expect(screen.getByText('Necesitamos a la persona')).toBeInTheDocument()
      expect(mockVerifyFace).not.toHaveBeenCalled()
    })

    it('camara no disponible: explica el motivo y pide avisar al encargado', () => {
      render(<KioskScreen employees={employees} />)

      act(() => {
        faceScanProps!.onUnavailable('No se pudo acceder a la cámara.', 'camara')
      })

      expect(screen.getByText('La cámara no está disponible')).toBeInTheDocument()
      expect(screen.getByText(/No se pudo acceder a la cámara\./)).toBeInTheDocument()
    })

    it('escaneo sin completar: no culpa a la camara y dice que ajustar', () => {
      render(<KioskScreen employees={employees} />)

      act(() => {
        faceScanProps!.onUnavailable(
          'No pudimos completar la captura. Si usás lentes de sol, quitátelos e intentá de nuevo.',
          'captura'
        )
      })

      expect(screen.getByText('No pudimos escanear tu rostro')).toBeInTheDocument()
      expect(screen.getByText(/quitátelos e intentá de nuevo/)).toBeInTheDocument()
      expect(screen.queryByText('La cámara no está disponible')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Intentar de nuevo' })).toBeInTheDocument()
    })

    it('modelos que tardan: no culpa a la camara, queda en pantalla y ofrece recargar', () => {
      vi.useFakeTimers()
      try {
        render(<KioskScreen employees={employees} />)

        act(() => {
          faceScanProps!.onUnavailable(
            'El reconocimiento facial está tardando en cargar. Esperá un momento e intentá de nuevo.',
            'modelos'
          )
        })

        expect(screen.getByText('Todavía estamos preparando el kiosco')).toBeInTheDocument()
        expect(screen.queryByText('La cámara no está disponible')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Intentar de nuevo' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Recargar la página' })).toBeInTheDocument()

        // Las demas fallas vuelven solas al inicio; esta espera a que alguien actue.
        act(() => {
          vi.advanceTimersByTime(60_000)
        })
        expect(screen.getByText('Todavía estamos preparando el kiosco')).toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('error del servidor al verificar: pide avisar al encargado', async () => {
      mockVerifyFace.mockResolvedValue({ ok: false, error: 'Servicio no disponible.' })
      render(<KioskScreen employees={employees} />)
      await emitEmbedding()

      expect(screen.getByText('No pudimos verificarte')).toBeInTheDocument()
      expect(screen.getByText(/Servicio no disponible\./)).toBeInTheDocument()
    })
  })
})
