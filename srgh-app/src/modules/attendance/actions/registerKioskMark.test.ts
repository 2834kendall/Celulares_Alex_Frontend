import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerKioskMark } from './registerKioskMark'
import { createClient } from '@/lib/supabase/server'
import { requireAnyPermission as requirePermission } from '@/lib/auth/require-permission'
import { revalidatePath } from 'next/cache'
import { createSupabaseClientMock } from '@/test/supabaseMock'
import { signFaceTicket } from '@/modules/attendance/lib/face/faceTicket'
import type { KioskMarkInput } from '@/modules/attendance/types'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/auth/require-permission', () => ({ requireAnyPermission: vi.fn() }))
vi.mock('@/modules/attendance/lib/liveKioskAccess', () => ({
  liveKioskMetadata: vi.fn(async (_sub, meta) => meta),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

// Jornada y ausencias se leen con el cliente admin (la cuenta KIOSCO no puede
// leer esas tablas). El admin del test delega en el mismo cliente del test,
// salvo sgrh_ausencias, que por defecto viene vacia: nadie tiene ausencia.
let ausenciasAdmin: { data: unknown; error: unknown } = { data: [], error: null }
let clienteActual: { from: (tabla: string) => unknown } | null = null
const atomicWrite = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    rpc: atomicWrite,
    from: (tabla: string) =>
      tabla === 'sgrh_ausencias'
        ? createSupabaseClientMock({ sgrh_ausencias: ausenciasAdmin }).from(tabla)
        : clienteActual!.from(tabla),
  }),
}))

const mockCreateClient = vi.mocked(createClient)
const mockRequirePermission = vi.mocked(requirePermission)

type ClientMock = ReturnType<typeof createSupabaseClientMock>

const TICKET_SECRET = 'secreto-tickets-test'

/**
 * Turno del dia que habilita a marcar. Sin una fila asi, registerKioskMark
 * rechaza: tener contrato activo ya no alcanza.
 */
const ASSIGNMENT = {
  prg_historial_laboral_id: 1,
  prg_empleado_id: 10,
  prg_sucursal_id: 100,
  prg_es_dia_libre: false,
  prg_es_feriado: false,
  prg_hora_entrada_custom: null,
  sgrh_cat_horarios: { hor_hora_entrada: '08:00:00' },
}

/** Marca con un ticket de Face ID recien emitido para el empleado 10. */
async function validInput(overrides: Partial<KioskMarkInput> = {}): Promise<KioskMarkInput> {
  return {
    employeeId: 10,
    tipo: 'entrada',
    latitud: null,
    longitud: null,
    dispositivoId: null,
    ticketFacial: await signFaceTicket(10, TICKET_SECRET),
    ...overrides,
  }
}

/** Turno, contrato y jornada vacia: todo lo que una entrada valida atraviesa. */
function clientConTurno(overrides: Record<string, unknown> = {}) {
  return createSupabaseClientMock({
    sgrh_programacion_semanal: { data: [ASSIGNMENT], error: null },
    sgrh_historial_laboral: { data: { lab_id: 1 }, error: null },
    // 1ra llamada: la jornada del dia (vacia); 2da: el insert.
    sgrh_marcas_asistencia: [
      { data: [], error: null },
      { data: null, error: null },
    ],
    ...overrides,
  })
}

function useClient(client: ClientMock) {
  mockCreateClient.mockResolvedValue(client as unknown as Awaited<ReturnType<typeof createClient>>)
  clienteActual = client
  return client
}

/** El builder del INSERT: la ultima llamada sobre la tabla de marcas. */
function insertedMark(client: ClientMock) {
  void client
  return atomicWrite.mock.calls[0]?.[1]?.p_marca
}

describe('registerKioskMark (server action)', () => {
  it('archiva para revisión el rechazo de un kiosco bloqueado sin escribir marcas', async () => {
    mockRequirePermission.mockResolvedValue({
      app_metadata: { empresa_id: 1, kiosk_error: 'Kiosco bloqueado', kiosk_denied: true },
    } as unknown as Awaited<ReturnType<typeof requirePermission>>)
    expect(await registerKioskMark(await validInput())).toEqual({
      ok: false,
      error: 'Kiosco bloqueado',
      definitivo: true,
    })
    expect(atomicWrite).not.toHaveBeenCalled()
  })
  it('mantiene reintentable una falla temporal al validar acceso', async () => {
    mockRequirePermission.mockResolvedValue({
      app_metadata: { empresa_id: 1, kiosk_error: 'Servicio no disponible', kiosk_denied: false },
    } as unknown as Awaited<ReturnType<typeof requirePermission>>)
    expect(await registerKioskMark(await validInput())).toEqual({
      ok: false,
      error: 'Servicio no disponible',
      definitivo: false,
    })
    expect(atomicWrite).not.toHaveBeenCalled()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    atomicWrite.mockResolvedValue({ data: 'inserted', error: null })
    ausenciasAdmin = { data: [], error: null }
    vi.stubEnv('FACE_TICKET_SECRET', TICKET_SECRET)
    mockRequirePermission.mockResolvedValue({
      app_metadata: { usr_id: 999, empresa_id: 1, sucursal_ids: [100] },
    } as unknown as Awaited<ReturnType<typeof requirePermission>>)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('rechaza datos invalidos sin llamar a requirePermission', async () => {
    const result = await registerKioskMark({
      ...(await validInput()),
      tipo: 'ALMUERZO' as never,
    })

    expect(result).toEqual({ ok: false, error: 'Datos de marca inválidos.', definitivo: true })
    expect(mockRequirePermission).not.toHaveBeenCalled()
  })

  describe('solo Face ID', () => {
    it('registra la marca como FACIAL con un ticket valido del mismo empleado', async () => {
      const client = useClient(clientConTurno())

      const result = await registerKioskMark(await validInput())

      expect(result).toEqual({ ok: true })
      expect(insertedMark(client)).toEqual(
        expect.objectContaining({
          mar_historial_laboral_id: 1,
          mar_sucursal_id: 100,
          mar_tipo: 'entrada',
          mar_metodo_verificacion: 'FACIAL',
          mar_registrado_por_id: 999,
          mar_observacion: null,
        })
      )
      expect(revalidatePath).toHaveBeenCalledWith('/attendance')
    })

    it('rechaza sin ticket: ya no hay PIN ni marca sin rostro', async () => {
      const result = await registerKioskMark({ ...(await validInput()), ticketFacial: '' })

      expect(result).toEqual({ ok: false, error: 'Datos de marca inválidos.', definitivo: true })
    })

    it('rechaza un ticket de OTRO empleado', async () => {
      const client = useClient(clientConTurno())

      const result = await registerKioskMark(
        await validInput({ ticketFacial: await signFaceTicket(99, TICKET_SECRET) })
      )

      expect(result).toEqual({
        ok: false,
        error: 'No se pudo verificar tu rostro. Avisá al encargado para que registre tu marca.',
        definitivo: true,
      })
      expect(client.from).not.toHaveBeenCalledWith('sgrh_marcas_asistencia')
    })

    it('rechaza un ticket vencido', async () => {
      useClient(clientConTurno())

      const vencido = await signFaceTicket(10, TICKET_SECRET, Date.now() - 10 * 60 * 1000)
      const result = await registerKioskMark(await validInput({ ticketFacial: vencido }))

      expect(result.ok).toBe(false)
    })

    it('rechaza un ticket falsificado', async () => {
      useClient(clientConTurno())

      const result = await registerKioskMark(
        await validInput({ ticketFacial: '10.99999999999999.firma-falsa' })
      )

      expect(result.ok).toBe(false)
    })

    it('sin el secreto configurado no marca, y no lo trata como definitivo', async () => {
      vi.stubEnv('FACE_TICKET_SECRET', '')
      useClient(clientConTurno())

      const result = await registerKioskMark(await validInput())

      expect(result).toEqual({
        ok: false,
        error: 'El reconocimiento facial no está configurado en el servidor.',
      })
    })
  })

  describe('turno del dia', () => {
    it('rechaza de forma definitiva a quien no tiene turno hoy en esta sucursal', async () => {
      const client = useClient(
        createSupabaseClientMock({ sgrh_programacion_semanal: { data: [], error: null } })
      )

      const result = await registerKioskMark(await validInput())

      expect(result).toEqual({
        ok: false,
        error: 'No tenés turno asignado en esta sucursal para esta fecha.',
        definitivo: true,
      })
      expect(client.from).not.toHaveBeenCalledWith('sgrh_marcas_asistencia')
    })

    it('un dia libre no habilita a marcar aunque tenga fila de programacion', async () => {
      const client = useClient(
        createSupabaseClientMock({
          sgrh_programacion_semanal: {
            data: [{ ...ASSIGNMENT, prg_es_dia_libre: true }],
            error: null,
          },
        })
      )

      const result = await registerKioskMark(await validInput())

      expect(result.ok).toBe(false)
      expect(client.from).not.toHaveBeenCalledWith('sgrh_marcas_asistencia')
    })

    it('guarda la marca en la sucursal DEL DIA cuando hay traslado', async () => {
      const client = useClient(
        clientConTurno({
          sgrh_programacion_semanal: {
            data: [{ ...ASSIGNMENT, prg_sucursal_id: 200 }],
            error: null,
          },
        })
      )

      expect(await registerKioskMark(await validInput())).toEqual({ ok: true })
      expect(insertedMark(client)).toEqual(expect.objectContaining({ mar_sucursal_id: 200 }))
    })

    it('falla si el empleado no tiene un contrato activo', async () => {
      useClient(clientConTurno({ sgrh_historial_laboral: { data: null, error: null } }))

      expect(await registerKioskMark(await validInput())).toEqual({
        ok: false,
        error: 'El empleado no tiene un contrato activo.',
        definitivo: true,
      })
    })
  })

  it('rechaza de forma definitiva una salida sin haber entrado', async () => {
    // El kiosco ya esconde ese boton, pero la accion es invocable directo y la
    // cola offline manda marcas que no se pudieron validar al hacerlas.
    const client = useClient(clientConTurno())

    const result = await registerKioskMark(await validInput({ tipo: 'salida' }))

    expect(result).toEqual({
      ok: false,
      error: 'No corresponde marcar salida ahora. Podés marcar: entrada.',
      definitivo: true,
    })
    expect(insertedMark(client)).toBeUndefined()
  })

  it('calcula la distancia a la sucursal cuando vienen coordenadas', async () => {
    const client = useClient(
      clientConTurno({
        sgrh_sucursales: { data: { suc_latitud: 9.9333, suc_longitud: -84.0833 }, error: null },
      })
    )

    const result = await registerKioskMark(
      await validInput({ latitud: 9.9333, longitud: -84.0833 })
    )

    expect(result).toEqual({ ok: true })
    expect(insertedMark(client)).toEqual(
      expect.objectContaining({ mar_distancia_geocerca_metros: 0 })
    )
  })

  describe('hora del evento (cola offline)', () => {
    it('acepta un ticket valido a la hora del evento aunque ya haya vencido al sincronizar', async () => {
      // La tablet reconocio a Ana a las 08:00 y marco sin red; esto se
      // sincroniza a las 14:00, con el ticket vencido hace horas.
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T14:00:00Z')) // 08:00 en Costa Rica
      const ticket = await signFaceTicket(10, TICKET_SECRET)
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z')) // 14:00 en Costa Rica

      const client = useClient(clientConTurno())

      const result = await registerKioskMark(
        await validInput({ ticketFacial: ticket, fechaHora: '2026-08-14 08:00:30' })
      )

      expect(result).toEqual({ ok: true })
      expect(insertedMark(client).mar_fecha_hora).toBe('2026-08-14 08:00:30')
      expect(insertedMark(client).mar_observacion).toContain('cola offline')
    })

    it('rechaza si la hora del evento no calza con cuando se verifico el rostro', async () => {
      // Ticket emitido a las 08:00: no sirve para una marca "de las 11:00".
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T14:00:00Z'))
      const ticket = await signFaceTicket(10, TICKET_SECRET)
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z'))

      useClient(clientConTurno())

      const result = await registerKioskMark(
        await validInput({ ticketFacial: ticket, fechaHora: '2026-08-14 11:00:00' })
      )

      expect(result.ok).toBe(false)
    })

    it('rechaza una hora del evento en el futuro', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z')) // 14:00 en Costa Rica
      useClient(clientConTurno())

      const result = await registerKioskMark(await validInput({ fechaHora: '2026-08-14 15:00:00' }))

      expect(result.ok).toBe(false)
    })

    it('sin hora propia usa el reloj del servidor', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z')) // 14:00 en Costa Rica
      const client = useClient(clientConTurno())

      const result = await registerKioskMark(await validInput())

      expect(result).toEqual({ ok: true })
      expect(insertedMark(client).mar_fecha_hora).toBe('2026-08-14 14:00:00')
      expect(insertedMark(client).mar_observacion).toBeNull()
    })

    it('valida la programacion del dia del EVENTO, no la de hoy', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T14:00:00Z'))
      const ticket = await signFaceTicket(10, TICKET_SECRET)
      vi.setSystemTime(new Date('2026-08-15T20:00:00Z'))

      const client = useClient(clientConTurno())

      await registerKioskMark(
        await validInput({ ticketFacial: ticket, fechaHora: '2026-08-14 08:00:30' })
      )

      const programacionCall = client.from.mock.results.find(
        (_r, i) => client.from.mock.calls[i][0] === 'sgrh_programacion_semanal'
      )!.value
      expect(programacionCall.eq).toHaveBeenCalledWith('prg_fecha', '2026-08-14')
    })

    it('rechaza una hora con formato invalido', async () => {
      const result = await registerKioskMark(await validInput({ fechaHora: '14/08/2026 8:00' }))

      expect(result).toEqual({ ok: false, error: 'Datos de marca inválidos.', definitivo: true })
    })
  })

  it('devuelve error generico si supabase falla al insertar', async () => {
    atomicWrite.mockResolvedValue({ data: null, error: { message: 'boom' } })
    useClient(
      clientConTurno({
        sgrh_marcas_asistencia: [
          { data: [], error: null },
          { data: null, error: { message: 'boom' } },
        ],
      })
    )

    expect(await registerKioskMark(await validInput())).toEqual({
      ok: false,
      error: 'No se pudo registrar la marca.',
    })
  })

  it('reconoce un reintento guardado antes de rechazar la secuencia repetida', async () => {
    const fechaHora = '2026-11-05 08:00:00'
    const client = useClient(
      clientConTurno({
        sgrh_marcas_asistencia: {
          data: { mar_tipo: 'entrada', mar_fecha_hora: fechaHora },
          error: null,
        },
      })
    )
    expect(
      await registerKioskMark(
        await validInput({
          operationId: '00000000-0000-4000-8000-000000000001',
          fechaHora,
          ticketFacial: await signFaceTicket(
            10,
            TICKET_SECRET,
            new Date('2026-11-05T14:00:00Z').getTime()
          ),
        })
      )
    ).toEqual({ ok: true })
    expect(atomicWrite).not.toHaveBeenCalled()
    const query = client.from.mock.results[0].value
    expect(query.eq).toHaveBeenCalledWith('sgrh_historial_laboral.lab_empleado_id', 10)
    expect(query.eq).toHaveBeenCalledWith('sgrh_historial_laboral.lab_empresa_id', 1)
    expect(query.in).toHaveBeenCalledWith('mar_sucursal_id', [100])
  })

  it('un cambio concurrente de jornada se puede reintentar, no se descarta', async () => {
    useClient(clientConTurno())
    atomicWrite.mockResolvedValue({ data: 'stale', error: null })
    expect(await registerKioskMark(await validInput())).toEqual({
      ok: false,
      error: 'Tus marcas cambiaron mientras se guardaba. Intentá de nuevo.',
    })
  })

  it('no descarta la marca si la consulta de programacion falla temporalmente', async () => {
    useClient(
      clientConTurno({ sgrh_programacion_semanal: { data: null, error: { message: 'offline' } } })
    )
    const result = await registerKioskMark(await validInput())
    expect(result.ok).toBe(false)
    expect(result).not.toHaveProperty('definitivo', true)
    expect(atomicWrite).not.toHaveBeenCalled()
  })

  it('un resultado duplicado de la escritura atomica se considera exito', async () => {
    useClient(clientConTurno())
    atomicWrite.mockResolvedValue({ data: 'duplicate', error: null })
    expect(await registerKioskMark(await validInput())).toEqual({ ok: true })
  })

  describe('ausencias aprobadas', () => {
    it('rechaza de forma definitiva a quien tiene una ausencia aprobada ese dia', async () => {
      ausenciasAdmin = {
        data: [{ sgrh_cat_tipos_ausencia: { tau_nombre: 'Vacaciones', tau_es_intradia: false } }],
        error: null,
      }
      const client = useClient(clientConTurno())

      const result = await registerKioskMark(await validInput())

      expect(result).toEqual({
        ok: false,
        error: expect.stringContaining('Vacaciones'),
        definitivo: true,
      })
      expect(client.from).not.toHaveBeenCalledWith('sgrh_marcas_asistencia')
    })

    it('si no se pudo revisar la ausencia, no marca pero reintenta (no es definitivo)', async () => {
      ausenciasAdmin = { data: null, error: { message: 'boom' } }
      useClient(clientConTurno())

      expect(await registerKioskMark(await validInput())).toEqual({
        ok: false,
        error: 'No se pudo revisar si tenés una ausencia registrada hoy.',
      })
    })
  })

  describe('la hora del almuerzo del horario', () => {
    const CON_ALMUERZO = {
      ...ASSIGNMENT,
      sgrh_cat_horarios: {
        hor_hora_entrada: '08:00:00',
        hor_hora_inicio_almuerzo: '12:00:00',
        hor_hora_fin_almuerzo: '13:00:00',
      },
    }

    function mockConAlmuerzo(marcas: unknown[]) {
      return clientConTurno({
        sgrh_programacion_semanal: { data: [CON_ALMUERZO], error: null },
        sgrh_marcas_asistencia: [
          { data: marcas, error: null },
          { data: null, error: null },
        ],
      })
    }

    const ENTRADA = {
      mar_id: 1,
      mar_tipo: 'entrada',
      mar_fecha_hora: '2026-08-14 08:00:00',
    }

    it('acepta empezarlo a cualquier hora, lejos de la del horario', async () => {
      // SGRH-95: el almuerzo ya no tiene ventana.
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T16:00:00Z')) // 10:00 en Costa Rica
      const client = useClient(mockConAlmuerzo([ENTRADA]))

      expect(await registerKioskMark(await validInput({ tipo: 'inicio_almuerzo' }))).toEqual({
        ok: true,
      })
      expect(insertedMark(client)).toEqual(expect.objectContaining({ mar_tipo: 'inicio_almuerzo' }))
    })

    it('cerrar el almuerzo nunca se bloquea por la hora', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T21:00:00Z')) // 15:00 en Costa Rica
      const client = useClient(
        mockConAlmuerzo([
          ENTRADA,
          { mar_id: 2, mar_tipo: 'inicio_almuerzo', mar_fecha_hora: '2026-08-14 12:00:00' },
        ])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'fin_almuerzo' }))).toEqual({
        ok: true,
      })
      expect(insertedMark(client)).toEqual(expect.objectContaining({ mar_tipo: 'fin_almuerzo' }))
    })
  })

  describe('un dia de dos tramos (SGRH-110)', () => {
    // 08-12 en la sucursal 100 y 13-17 en la 200, horas propias.
    const TRAMO_1 = {
      ...ASSIGNMENT,
      prg_hora_entrada_custom: '08:00:00',
      prg_hora_salida_custom: '12:00:00',
      sgrh_cat_horarios: null,
    }
    const TRAMO_2 = {
      ...TRAMO_1,
      prg_sucursal_id: 200,
      prg_hora_entrada_custom: '13:00:00',
      prg_hora_salida_custom: '17:00:00',
    }
    const marca = (mar_id: number, mar_tipo: string, hora: string) => ({
      mar_id,
      mar_tipo,
      mar_fecha_hora: `2026-08-14 ${hora}:00`,
    })

    function mockDosTramos(marcas: unknown[]) {
      return clientConTurno({
        sgrh_programacion_semanal: { data: [TRAMO_1, TRAMO_2], error: null },
        sgrh_marcas_asistencia: [
          { data: marcas, error: null },
          { data: null, error: null },
        ],
      })
    }

    it('despues de la salida del primer tramo acepta la entrada del segundo', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T18:55:00Z')) // 12:55 en Costa Rica
      const client = useClient(
        mockDosTramos([marca(1, 'entrada', '08:00'), marca(2, 'salida', '12:00')])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'entrada' }))).toEqual({ ok: true })
      expect(insertedMark(client)).toEqual(expect.objectContaining({ mar_tipo: 'entrada' }))
    })

    // SGRH-120: el receso es uno por dia, en la sucursal que la persona quiera
    // de las que tiene turno, aunque el tramo de ESE kiosco no lo traiga.
    const CON_RECESO = { ...TRAMO_1, prg_hora_inicio_break_custom: '10:00:00' }

    function mockRecesoEnElPrimero(marcas: unknown[]) {
      return clientConTurno({
        sgrh_programacion_semanal: { data: [CON_RECESO, TRAMO_2], error: null },
        sgrh_marcas_asistencia: [
          { data: marcas, error: null },
          { data: null, error: null },
        ],
      })
    }

    it('deja tomar el receso del dia en el segundo tramo, aunque ese tramo no lo traiga', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z')) // 14:00 en Costa Rica
      const client = useClient(
        mockRecesoEnElPrimero([
          marca(1, 'entrada', '08:00'),
          marca(2, 'salida', '12:00'),
          marca(3, 'entrada', '13:00'),
        ])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'inicio_receso' }))).toEqual({
        ok: true,
      })
      expect(insertedMark(client)).toEqual(expect.objectContaining({ mar_tipo: 'inicio_receso' }))
    })

    it('no deja tomar un segundo receso si ya lo tomo en el primer tramo', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z')) // 14:00 en Costa Rica
      const client = useClient(
        mockRecesoEnElPrimero([
          marca(1, 'entrada', '08:00'),
          marca(2, 'inicio_receso', '10:00'),
          marca(3, 'fin_receso', '10:10'),
          marca(4, 'salida', '12:00'),
          marca(5, 'entrada', '13:00'),
        ])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'inicio_receso' }))).toEqual({
        ok: false,
        error: 'Ya tomaste tu receso de hoy. El receso es uno por día.',
        definitivo: true,
      })
      expect(insertedMark(client)).toBeUndefined()
    })

    // Igual con el almuerzo: uno por dia aunque la jornada sea partida.
    const CON_ALMUERZO = {
      ...TRAMO_1,
      prg_hora_inicio_almuerzo_custom: '10:00:00',
      prg_hora_fin_almuerzo_custom: '10:30:00',
    }

    function mockAlmuerzoEnElPrimero(marcas: unknown[]) {
      return clientConTurno({
        sgrh_programacion_semanal: { data: [CON_ALMUERZO, TRAMO_2], error: null },
        sgrh_marcas_asistencia: [
          { data: marcas, error: null },
          { data: null, error: null },
        ],
      })
    }

    it('no deja tomar un segundo almuerzo si ya almorzo en el primer tramo', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z')) // 14:00 en Costa Rica
      const client = useClient(
        mockAlmuerzoEnElPrimero([
          marca(1, 'entrada', '08:00'),
          marca(2, 'inicio_almuerzo', '10:00'),
          marca(3, 'fin_almuerzo', '10:30'),
          marca(4, 'salida', '12:00'),
          marca(5, 'entrada', '13:00'),
        ])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'inicio_almuerzo' }))).toEqual({
        ok: false,
        error: 'Ya tomaste tu almuerzo de hoy. El almuerzo es uno por día.',
        definitivo: true,
      })
      expect(insertedMark(client)).toBeUndefined()
    })

    it('si no almorzo en el primer tramo, deja almorzar en el segundo', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z')) // 14:00 en Costa Rica
      const client = useClient(
        mockAlmuerzoEnElPrimero([
          marca(1, 'entrada', '08:00'),
          marca(2, 'salida', '12:00'),
          marca(3, 'entrada', '13:00'),
        ])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'inicio_almuerzo' }))).toEqual({
        ok: true,
      })
      expect(insertedMark(client)).toEqual(expect.objectContaining({ mar_tipo: 'inicio_almuerzo' }))
    })

    it('entre tramos no deja marcar otra salida', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T23:00:00Z')) // 17:00 en Costa Rica
      const client = useClient(
        mockDosTramos([marca(1, 'entrada', '08:00'), marca(2, 'salida', '12:00')])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'salida' }))).toEqual({
        ok: false,
        error: 'No corresponde marcar salida ahora. Podés marcar: entrada.',
        definitivo: true,
      })
      expect(insertedMark(client)).toBeUndefined()
    })

    it('la ventana de salida del segundo tramo es la de su hora de salida', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T20:00:00Z')) // 14:00 en Costa Rica
      const client = useClient(
        mockDosTramos([
          marca(1, 'entrada', '08:00'),
          marca(2, 'salida', '12:00'),
          marca(3, 'entrada', '13:00'),
        ])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'salida' }))).toEqual({
        ok: false,
        error: 'Tu salida es a las 17:00. Si necesitás salir antes, avisá al encargado.',
        definitivo: true,
      })
      expect(insertedMark(client)).toBeUndefined()
    })

    it('con la salida del ultimo tramo el dia queda cerrado', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T23:30:00Z')) // 17:30 en Costa Rica
      const client = useClient(
        mockDosTramos([
          marca(1, 'entrada', '08:00'),
          marca(2, 'salida', '12:00'),
          marca(3, 'entrada', '13:00'),
          marca(4, 'salida', '17:00'),
        ])
      )

      expect(await registerKioskMark(await validInput({ tipo: 'entrada' }))).toEqual({
        ok: false,
        error: 'Ya registraste tu salida de hoy.',
        definitivo: true,
      })
      expect(insertedMark(client)).toBeUndefined()
    })

    it('un dia de un solo tramo sigue cerrandose con la salida', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T18:55:00Z')) // 12:55 en Costa Rica
      const client = useClient(
        clientConTurno({
          sgrh_programacion_semanal: { data: [TRAMO_1], error: null },
          sgrh_marcas_asistencia: [
            { data: [marca(1, 'entrada', '08:00'), marca(2, 'salida', '12:00')], error: null },
            { data: null, error: null },
          ],
        })
      )

      expect(await registerKioskMark(await validInput({ tipo: 'entrada' }))).toEqual({
        ok: false,
        error: 'Ya registraste tu salida de hoy.',
        definitivo: true,
      })
      expect(insertedMark(client)).toBeUndefined()
    })

    it('no marca si no se pudo leer la programacion del dia', async () => {
      const client = useClient(
        clientConTurno({
          // 1ra lectura: el turno; 2da: los bloques del dia.
          sgrh_programacion_semanal: [
            { data: [TRAMO_1, TRAMO_2], error: null },
            { data: null, error: { message: 'offline' } },
          ],
        })
      )

      expect(await registerKioskMark(await validInput({ tipo: 'entrada' }))).toEqual({
        ok: false,
        error: 'No se pudo validar la secuencia de marcas.',
      })
      expect(insertedMark(client)).toBeUndefined()
    })
  })

  describe('la hora de salida del horario', () => {
    const CON_SALIDA = {
      ...ASSIGNMENT,
      sgrh_cat_horarios: { hor_hora_entrada: '08:00:00', hor_hora_salida: '17:00:00' },
    }

    function mockConSalida() {
      return clientConTurno({
        sgrh_programacion_semanal: { data: [CON_SALIDA], error: null },
        sgrh_marcas_asistencia: [
          {
            data: [{ mar_id: 1, mar_tipo: 'entrada', mar_fecha_hora: '2026-08-14 08:00:00' }],
            error: null,
          },
          { data: null, error: null },
        ],
      })
    }

    it('rechaza una salida marcada por error mucho antes de su hora', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T16:00:00Z')) // 10:00 en Costa Rica
      const client = useClient(mockConSalida())

      const result = await registerKioskMark(await validInput({ tipo: 'salida' }))

      expect(result).toEqual({
        ok: false,
        error: 'Tu salida es a las 17:00. Si necesitás salir antes, avisá al encargado.',
        definitivo: true,
      })
      expect(insertedMark(client)).toBeUndefined()
    })

    it('acepta la salida desde quince minutos antes', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-14T22:50:00Z')) // 16:50 en Costa Rica
      const client = useClient(mockConSalida())

      expect(await registerKioskMark(await validInput({ tipo: 'salida' }))).toEqual({ ok: true })
      expect(insertedMark(client)).toEqual(expect.objectContaining({ mar_tipo: 'salida' }))
    })

    it('quedarse de mas no impide cerrar la jornada', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-15T01:30:00Z')) // 19:30 en Costa Rica
      const client = useClient(mockConSalida())

      expect(await registerKioskMark(await validInput({ tipo: 'salida' }))).toEqual({ ok: true })
      expect(insertedMark(client)).toEqual(expect.objectContaining({ mar_tipo: 'salida' }))
    })
  })

  it('rechaza el receso cuando el horario del dia no lo contempla', async () => {
    const client = useClient(clientConTurno())

    const result = await registerKioskMark(await validInput({ tipo: 'inicio_receso' }))

    expect(result).toEqual({
      ok: false,
      error: 'Tu horario no tiene receso asignado. Avisá al encargado si necesitás uno.',
      definitivo: true,
    })
    expect(insertedMark(client)).toBeUndefined()
  })
})
