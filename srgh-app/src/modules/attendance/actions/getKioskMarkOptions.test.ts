import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getKioskMarkOptions } from './getKioskMarkOptions'
import { createClient } from '@/lib/supabase/server'
import { requireAnyPermission as requirePermission } from '@/lib/auth/require-permission'
import { createSupabaseClientMock } from '@/test/supabaseMock'
import { todayInCostaRica } from '@/modules/attendance/lib/time'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/auth/require-permission', () => ({ requireAnyPermission: vi.fn() }))
vi.mock('@/modules/attendance/lib/liveKioskAccess', () => ({
  liveKioskMetadata: vi.fn(async (_sub, meta) => meta),
}))

// Jornada y ausencias se leen con el cliente admin (la cuenta KIOSCO no puede
// leer esas tablas). El admin del test delega en el mismo cliente del test,
// salvo sgrh_ausencias, que por defecto viene vacia: nadie tiene ausencia.
let ausenciasAdmin: { data: unknown; error: unknown } = { data: [], error: null }
let clienteActual: { from: (tabla: string) => unknown } | null = null
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (tabla: string) =>
      tabla === 'sgrh_ausencias'
        ? createSupabaseClientMock({ sgrh_ausencias: ausenciasAdmin }).from(tabla)
        : clienteActual!.from(tabla),
  }),
}))

const mockCreateClient = vi.mocked(createClient)
const mockRequirePermission = vi.mocked(requirePermission)

type ClientMock = ReturnType<typeof createSupabaseClientMock>

function useClient(client: ClientMock) {
  mockCreateClient.mockResolvedValue(client as unknown as Awaited<ReturnType<typeof createClient>>)
  clienteActual = client
  return client
}

const TURNO = {
  data: [
    {
      prg_historial_laboral_id: 1,
      prg_empleado_id: 10,
      prg_sucursal_id: 100,
      prg_es_dia_libre: false,
      prg_es_feriado: false,
      prg_hora_entrada_custom: null,
      sgrh_cat_horarios: { hor_hora_entrada: '08:00:00' },
    },
  ],
  error: null,
}

function marca(mar_id: number, mar_tipo: string, hora: string) {
  return { mar_id, mar_tipo, mar_fecha_hora: `${todayInCostaRica()} ${hora}` }
}

describe('getKioskMarkOptions (server action)', () => {
  it('rechaza una cuenta bloqueada antes de leer marcas', async () => {
    mockRequirePermission.mockResolvedValue({
      app_metadata: { empresa_id: 1, kiosk_error: 'Kiosco bloqueado' },
    } as unknown as Awaited<ReturnType<typeof requirePermission>>)
    expect(await getKioskMarkOptions(10)).toEqual({ ok: false, error: 'Kiosco bloqueado' })
    expect(mockCreateClient).not.toHaveBeenCalled()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    ausenciasAdmin = { data: [], error: null }
    mockRequirePermission.mockResolvedValue({
      app_metadata: { usr_id: 7, empresa_id: 1, sucursal_ids: [100] },
    } as unknown as Awaited<ReturnType<typeof requirePermission>>)
  })

  it('rechaza un colaborador invalido sin consultar nada', async () => {
    expect(await getKioskMarkOptions(0)).toEqual({ ok: false, error: 'Colaborador inválido.' })
    expect(mockRequirePermission).not.toHaveBeenCalled()
  })

  it('sin marcas hoy solo ofrece la entrada', async () => {
    useClient(
      createSupabaseClientMock({
        sgrh_programacion_semanal: TURNO,
        sgrh_marcas_asistencia: { data: [], error: null },
      })
    )

    expect(await getKioskMarkOptions(10)).toEqual({ ok: true, allowed: ['entrada'] })
  })

  it('con el almuerzo abierto solo ofrece su fin', async () => {
    useClient(
      createSupabaseClientMock({
        sgrh_programacion_semanal: TURNO,
        sgrh_marcas_asistencia: {
          data: [marca(1, 'entrada', '08:00:00'), marca(2, 'inicio_almuerzo', '12:00:00')],
          error: null,
        },
      })
    )

    expect(await getKioskMarkOptions(10)).toEqual({ ok: true, allowed: ['fin_almuerzo'] })
  })

  it('sin turno hoy en esta sucursal no ofrece nada', async () => {
    useClient(createSupabaseClientMock({ sgrh_programacion_semanal: { data: [], error: null } }))

    expect(await getKioskMarkOptions(10)).toEqual({
      ok: false,
      error: 'No tenés turno asignado en esta sucursal hoy.',
    })
  })

  it('falla si el kiosco no tiene sucursal', async () => {
    mockRequirePermission.mockResolvedValue({
      app_metadata: { empresa_id: 1 },
    } as unknown as Awaited<ReturnType<typeof requirePermission>>)
    useClient(createSupabaseClientMock({}))

    expect(await getKioskMarkOptions(10)).toEqual({
      ok: false,
      error: 'Este kiosco no tiene una sucursal asignada.',
    })
  })

  it('devuelve error si no se pueden leer las marcas', async () => {
    useClient(
      createSupabaseClientMock({
        sgrh_programacion_semanal: TURNO,
        sgrh_marcas_asistencia: { data: null, error: { message: 'boom' } },
      })
    )

    expect(await getKioskMarkOptions(10)).toEqual({
      ok: false,
      error: 'No se pudieron cargar las marcas del día.',
    })
  })

  it('con una ausencia aprobada hoy no ofrece marcas y dice por que', async () => {
    ausenciasAdmin = {
      data: [
        {
          sgrh_cat_tipos_ausencia: {
            tau_nombre: 'Incapacidad por Enfermedad',
            tau_es_intradia: false,
          },
        },
      ],
      error: null,
    }
    useClient(
      createSupabaseClientMock({
        sgrh_programacion_semanal: TURNO,
        sgrh_marcas_asistencia: { data: [], error: null },
      })
    )

    const result = await getKioskMarkOptions(10)

    expect(result.ok).toBe(false)
    expect(!result.ok && result.error).toContain('Incapacidad por Enfermedad')
  })

  it('la lactancia (intradia) no impide marcar', async () => {
    ausenciasAdmin = {
      data: [
        { sgrh_cat_tipos_ausencia: { tau_nombre: 'Permiso de Lactancia', tau_es_intradia: true } },
      ],
      error: null,
    }
    useClient(
      createSupabaseClientMock({
        sgrh_programacion_semanal: TURNO,
        sgrh_marcas_asistencia: { data: [], error: null },
      })
    )

    expect(await getKioskMarkOptions(10)).toEqual({ ok: true, allowed: ['entrada'] })
  })

  it('ofrece empezar el almuerzo aunque no sea la hora del horario', async () => {
    vi.useFakeTimers()
    // 09:00 en Costa Rica, con almuerzo programado a las 12:00.
    vi.setSystemTime(new Date(`${todayInCostaRica()}T15:00:00Z`))
    useClient(
      createSupabaseClientMock({
        sgrh_programacion_semanal: {
          data: [
            {
              ...TURNO.data[0],
              sgrh_cat_horarios: {
                hor_hora_entrada: '08:00:00',
                hor_hora_inicio_almuerzo: '12:00:00',
                hor_hora_fin_almuerzo: '13:00:00',
              },
            },
          ],
          error: null,
        },
        sgrh_marcas_asistencia: { data: [marca(1, 'entrada', '08:00:00')], error: null },
      })
    )

    // Sin receso en el horario tampoco se ofrece el receso.
    expect(await getKioskMarkOptions(10)).toEqual({
      ok: true,
      allowed: ['inicio_almuerzo', 'salida'],
    })

    vi.useRealTimers()
  })

  describe('un dia de dos tramos (SGRH-110)', () => {
    // 08-12 en la sucursal 100 y 13-17 en la 200, horas propias.
    const TRAMO_1 = {
      ...TURNO.data[0],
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

    afterEach(() => {
      vi.useRealTimers()
    })

    function aLas(
      utc: string,
      marcas: [number, string, string][],
      tramos: unknown[] = [TRAMO_1, TRAMO_2]
    ) {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(`2026-08-14T${utc}:00Z`))
      const client = createSupabaseClientMock({
        sgrh_programacion_semanal: { data: tramos, error: null },
        sgrh_marcas_asistencia: { data: marcas.map((m) => marca(...m)), error: null },
      })
      mockCreateClient.mockResolvedValue(
        client as unknown as Awaited<ReturnType<typeof createClient>>
      )
      clienteActual = client
    }

    it('cerrado el primer tramo ofrece la entrada del segundo', async () => {
      aLas('18:55', [
        [1, 'entrada', '08:00:00'],
        [2, 'salida', '12:00:00'],
      ]) // 12:55 en Costa Rica

      expect(await getKioskMarkOptions(10)).toEqual({ ok: true, allowed: ['entrada'] })
    })

    it('la salida del segundo tramo se abre cerca de su hora, no de la del primero', async () => {
      const marcas: [number, string, string][] = [
        [1, 'entrada', '08:00:00'],
        [2, 'salida', '12:00:00'],
        [3, 'entrada', '13:00:00'],
      ]
      aLas('20:00', marcas) // 14:00 en Costa Rica
      const temprano = await getKioskMarkOptions(10)
      expect(temprano.ok && temprano.allowed).not.toContain('salida')

      aLas('22:50', marcas) // 16:50 en Costa Rica
      const aTiempo = await getKioskMarkOptions(10)
      expect(aTiempo.ok && aTiempo.allowed).toContain('salida')
    })

    it('con la salida del ultimo tramo no ofrece nada mas', async () => {
      aLas('23:30', [
        [1, 'entrada', '08:00:00'],
        [2, 'salida', '12:00:00'],
        [3, 'entrada', '13:00:00'],
        [4, 'salida', '17:00:00'],
      ]) // 17:30 en Costa Rica

      // Dia cerrado: sin hora de salida pendiente.
      expect(await getKioskMarkOptions(10)).toEqual({ ok: true, allowed: [] })
    })

    // El almuerzo es uno por dia: la jornada del segundo tramo empieza vacia,
    // pero el almuerzo del primero ya cuenta.
    const CON_ALMUERZO = {
      ...TRAMO_1,
      prg_hora_inicio_almuerzo_custom: '10:00:00',
      prg_hora_fin_almuerzo_custom: '10:30:00',
    }

    it('no vuelve a ofrecer el almuerzo en el segundo tramo si ya almorzo', async () => {
      aLas(
        '20:00',
        [
          [1, 'entrada', '08:00:00'],
          [2, 'inicio_almuerzo', '10:00:00'],
          [3, 'fin_almuerzo', '10:30:00'],
          [4, 'salida', '12:00:00'],
          [5, 'entrada', '13:00:00'],
        ],
        [CON_ALMUERZO, TRAMO_2]
      ) // 14:00 en Costa Rica

      const opciones = await getKioskMarkOptions(10)
      expect(opciones.ok && opciones.allowed).not.toContain('inicio_almuerzo')
    })

    it('un almuerzo abierto que quedo en el primer tramo no habilita otro', async () => {
      aLas(
        '20:00',
        [
          [1, 'entrada', '08:00:00'],
          [2, 'inicio_almuerzo', '10:00:00'],
          [3, 'salida', '12:00:00'],
          [4, 'entrada', '13:00:00'],
        ],
        [CON_ALMUERZO, TRAMO_2]
      ) // 14:00 en Costa Rica

      const opciones = await getKioskMarkOptions(10)
      expect(opciones.ok && opciones.allowed).not.toContain('inicio_almuerzo')
    })

    it('un dia de un solo tramo con el almuerzo ya hecho no ofrece otro', async () => {
      aLas(
        '20:00',
        [
          [1, 'entrada', '08:00:00'],
          [2, 'inicio_almuerzo', '10:00:00'],
          [3, 'fin_almuerzo', '10:30:00'],
        ],
        [{ ...CON_ALMUERZO, prg_hora_salida_custom: '17:00:00' }]
      ) // 14:00 en Costa Rica

      const opciones = await getKioskMarkOptions(10)
      expect(opciones.ok && opciones.allowed).not.toContain('inicio_almuerzo')
      expect(opciones.ok && opciones.allowed).not.toContain('fin_almuerzo')
    })

    it('con el almuerzo abierto en el mismo tramo ofrece cerrarlo', async () => {
      aLas(
        '20:00',
        [
          [1, 'entrada', '08:00:00'],
          [2, 'salida', '12:00:00'],
          [3, 'entrada', '13:00:00'],
          [4, 'inicio_almuerzo', '13:45:00'],
        ],
        [CON_ALMUERZO, TRAMO_2]
      ) // 14:00 en Costa Rica

      expect(await getKioskMarkOptions(10)).toEqual({ ok: true, allowed: ['fin_almuerzo'] })
    })

    it('sin nada que marcar en el segundo tramo, avisa a que hora se habilita la salida', async () => {
      aLas(
        '20:00',
        [
          [1, 'entrada', '08:00:00'],
          [2, 'inicio_receso', '09:00:00'],
          [3, 'fin_receso', '09:10:00'],
          [4, 'inicio_almuerzo', '10:00:00'],
          [5, 'fin_almuerzo', '10:30:00'],
          [6, 'salida', '12:00:00'],
          [7, 'entrada', '13:00:00'],
        ],
        [CON_ALMUERZO, TRAMO_2]
      ) // 14:00 en Costa Rica; el segundo tramo sale a las 17:00

      expect(await getKioskMarkOptions(10)).toEqual({
        ok: true,
        allowed: [],
        exitOpensAt: '16:45',
      })
    })

    it('si no almorzo en el primer tramo, lo ofrece en el segundo', async () => {
      aLas(
        '20:00',
        [
          [1, 'entrada', '08:00:00'],
          [2, 'salida', '12:00:00'],
          [3, 'entrada', '13:00:00'],
        ],
        [CON_ALMUERZO, TRAMO_2]
      ) // 14:00 en Costa Rica

      const opciones = await getKioskMarkOptions(10)
      expect(opciones.ok && opciones.allowed).toContain('inicio_almuerzo')
    })
  })
})
