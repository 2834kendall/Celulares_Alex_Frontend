import { cache } from 'react'
import type { createClient } from '@/lib/supabase/server'
import { getUsuarioSucursalScope } from '@/lib/empresa/get-usuario-sucursales'
import {
  classifyTardiness,
  type DayForInfraction,
  type TardinessType,
} from '@/modules/attendance/lib/infractions'
import { loadTardinessTypes } from '@/modules/attendance/lib/tardinessTypes'
import {
  dateOfDay,
  diffMinutes,
  nowInCostaRica,
  shiftISODate,
  timeOfDay,
  todayInCostaRica,
} from '@/modules/attendance/lib/time'
import { marcaTipoSchema } from '@/modules/attendance/types'
import { groupIntoDayJourney, type RawMark } from '@/modules/attendance/lib/marks'
import { secondBlockStart } from '@/modules/attendance/lib/secondBlock'
import { absencePaidFraction } from '@/modules/attendance/lib/absencePaidFraction'

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>

interface EmployeeJoin {
  emp_nombre: string
  emp_apellido_1: string
  emp_apellido_2: string | null
}

interface HistorialRow {
  lab_id: number
  lab_empleado_id: number
  lab_sucursal_id: number
  sgrh_empleados: EmployeeJoin | null
}

interface AssignmentJoin {
  hor_hora_entrada: string
  hor_hora_entrada_2: string | null
  hor_hora_salida_2: string | null
}

interface AssignmentRow {
  prg_historial_laboral_id: number
  prg_sucursal_id: number
  prg_fecha: string
  prg_es_dia_libre: boolean
  prg_es_feriado: boolean
  prg_hora_entrada_custom: string | null
  prg_hora_salida_custom: string | null
  sgrh_cat_horarios: AssignmentJoin | null
}

interface MarkDbRow {
  mar_id: number
  mar_historial_laboral_id: number
  mar_tipo: string
  mar_fecha_hora: string
  mar_tardia_justificada: boolean | null
  mar_tardia_justificacion: string | null
}

/**
 * La marca valida de un dia (la entrada, o el regreso del almuerzo), con lo
 * que hace falta para justificarla.
 */
interface MarcaDelDia {
  markId: number
  /** "HH:mm" */
  time: string
  justificada: boolean
  justificacion: string | null
}

interface AusenciaRow {
  aus_historial_laboral_id: number
  aus_fecha_inicio: string
  aus_fecha_fin: string
  sgrh_cat_tipos_ausencia: {
    tau_nombre: string
    tau_es_intradia: boolean
    tau_requiere_documento_ccss: boolean
    tau_porcentaje_pago_empleador: number | null
  } | null
}

/**
 * Un DayForInfraction con lo que el calculo puro (classifyDay) no necesita
 * pero el reporte si: la fecha, y de que marca de entrada salio — sin el
 * mar_id, el modal no sabria que tardanza esta justificando.
 */
export type DayForInfractionWithDate = DayForInfraction & {
  date: string
  /** mar_id de la entrada, null si no marco ese dia. */
  entradaMarkId: number | null
  /** Motivo escrito al justificar, null si no esta justificada. */
  tardiaJustificacion: string | null
  /** mar_id del fin del almuerzo, null si no lo marco (SGRH-88). */
  finAlmuerzoMarkId: number | null
  /** Motivo de la justificacion de la tardanza al volver del almuerzo. */
  lunchJustificacion: string | null
  /** mar_id de la entrada del segundo bloque, null si no hay o no la marco (SGRH-110). */
  secondBlockMarkId: number | null
  /** Motivo de la justificacion de la tardanza del segundo bloque. */
  secondBlockJustificacion: string | null
  /**
   * Tipo de la ausencia aprobada que cubre el dia (ej. "Cita Médica"), null
   * si no hay. Es lo que el reporte muestra como "justificada".
   */
  ausenciaTipo: string | null
  secondBlockAbsenceType?: string | null
  isSingleDayPaidAbsence?: boolean
}

export interface EmployeeMonthDays {
  employeeId: number
  employmentHistoryId: number
  fullName: string
  days: DayForInfractionWithDate[]
}

export type GatherMonthlyAttendanceResult =
  | {
      ok: true
      data: EmployeeMonthDays[]
      /** Catalogo de la empresa: los llamadores lo necesitan para clasificar. */
      tipos: TardinessType[]
    }
  | { ok: false; error: string }

/** Tope de filas que PostgREST devuelve por consulta. */
const MAX_ROWS = 1000

/**
 * Reune, por cada colaborador que trabajo en el rango dentro de las
 * sucursales que ve el usuario, sus dias programados con la hora de entrada
 * real (si marco) — la materia prima para clasificar tardias/ausencias
 * (classifyDay/summarizeMonth en lib/infractions.ts).
 *
 * El alcance sale de prg_sucursal_id (la sucursal DEL DIA) y no de
 * lab_sucursal_id (la del contrato): desde SGRH-84 el gerente puede trasladar
 * a alguien un dia puntual, y con el filtro viejo ese dia se contaba en la
 * sucursal de origen aunque se hubiera trabajado en otra. Ver lib/workingDay.ts.
 *
 * A partir de que minuto hay tardanza lo define el catalogo de tipos de la
 * empresa (sgrh_cat_tipos_tardia), que se devuelve junto con los dias para
 * que el llamador clasifique con las mismas reglas con que se filtro.
 *
 * Resuelve el alcance de sucursales del usuario (via uer_sucursal_id, que no
 * viaja en el JWT) puertas adentro para que el llamador solo pase el
 * usuarioId, no una consulta previa repetida en cada action que lo necesite.
 *
 * Compartido entre checkMonthlyInfractions (dispara la advertencia del mes en
 * curso) y getMonthlyAttendanceSummary (reporte navegable por mes): ambos
 * necesitan exactamente la misma reunion de catalogo+programacion+marcas,
 * solo difieren en que hacen con el resultado.
 *
 * `cache`: el panel de asistencia llama a las dos acciones en el mismo
 * request, y con el mes en curso (el caso por defecto) piden exactamente el
 * mismo rango. Todos los argumentos son primitivos o el cliente del request
 * (createClient esta memoizado), asi que la segunda llamada reutiliza el
 * resultado de la primera en vez de repetir las ~7 consultas. Los llamadores
 * solo LEEN el resultado: no mutarlo, lo comparten.
 *
 * `filtroSucursalIds` es OBLIGATORIO a proposito: `cache` distingue por cantidad de
 * argumentos, asi que si un llamador lo omitiera ya no compartirian resultado ni sin
 * filtro. checkMonthlyInfractions pasa siempre `null`: con la marca elegida contaria
 * de menos para la advertencia del mes.
 */
export const gatherMonthlyAttendanceDays = cache(async function gatherMonthlyAttendanceDays(
  supabase: SupabaseServerClient,
  empresaId: number,
  usuarioId: number | undefined,
  start: string,
  end: string,
  filtroSucursalIds: number[] | null
): Promise<GatherMonthlyAttendanceResult> {
  // Alcance y catalogo no dependen uno del otro.
  const [sucursalScope, tiposResult] = await Promise.all([
    filtroSucursalIds
      ? Promise.resolve(filtroSucursalIds)
      : usuarioId
        ? getUsuarioSucursalScope(supabase, usuarioId)
        : Promise.resolve(null),
    loadTardinessTypes(supabase, empresaId),
  ])

  if (!tiposResult.ok) {
    return { ok: false, error: tiposResult.error }
  }

  const tipos = tiposResult.data

  let assignmentsQuery = supabase
    .from('sgrh_programacion_semanal')
    .select(
      `
      prg_historial_laboral_id,
      prg_sucursal_id,
      prg_fecha,
      prg_es_dia_libre,
      prg_es_feriado,
      prg_hora_entrada_custom,
      prg_hora_salida_custom,
      sgrh_cat_horarios ( hor_hora_entrada, hor_hora_entrada_2, hor_hora_salida_2 )
    `
    )
    .gte('prg_fecha', start)
    .lte('prg_fecha', end)

  if (sucursalScope !== null) {
    assignmentsQuery = assignmentsQuery.in('prg_sucursal_id', sucursalScope)
  }

  // Plantilla de la sucursal, tenga o no dias programados en el rango.
  //
  // Sin esto el reporte solo listaba a quien alguien hubiera planificado, y
  // el gerente no podia distinguir "no tiene tardias" de "no aparece, ¿por
  // que?" — con la plantilla real a la vista, un mes sin programar se lee
  // como lo que es. Mismo criterio que el panel diario.
  let rosterQuery = supabase
    .from('sgrh_historial_laboral')
    .select('lab_id')
    .eq('lab_empresa_id', empresaId)
    .is('lab_fecha_fin', null)

  if (sucursalScope !== null) {
    rosterQuery = rosterQuery.in('lab_sucursal_id', sucursalScope)
  }

  // Programacion y plantilla solo dependen del alcance: van juntas.
  const [{ data: assignments, error: errAssignments }, { data: roster, error: errRoster }] =
    await Promise.all([
      assignmentsQuery.returns<AssignmentRow[]>(),
      rosterQuery.returns<{ lab_id: number }[]>(),
    ])

  if (errAssignments) {
    return { ok: false, error: 'No se pudieron calcular las tardías y las ausencias del mes.' }
  }

  const conDiasAca = Array.from(new Set((assignments ?? []).map((a) => a.prg_historial_laboral_id)))

  if (errRoster) {
    return { ok: false, error: 'No se pudieron cargar los colaboradores.' }
  }

  const rosterIds = (roster ?? []).map((r) => r.lab_id)

  // Quien tiene programacion en el rango pero TODA en otras sucursales no
  // entra: sus tardias se cuentan en el reporte de la tienda donde trabajo,
  // y sumarlo aca con cero seria contarlo dos veces en dos paneles.
  // Sin restriccion de sucursal, `assignments` ya trae toda la programacion
  // del rango y preguntarla otra vez es un viaje de mas. Salvo que haya llegado
  // al tope de filas por respuesta: ahi puede venir cortada.
  const completa =
    sucursalScope === null && !errAssignments && (assignments?.length ?? 0) < MAX_ROWS
  const { data: enOtras, error: errOtras } = completa
    ? { data: assignments ?? [], error: null }
    : rosterIds.length
      ? await supabase
          .from('sgrh_programacion_semanal')
          .select('prg_historial_laboral_id')
          .gte('prg_fecha', start)
          .lte('prg_fecha', end)
          .in('prg_historial_laboral_id', rosterIds)
          .returns<{ prg_historial_laboral_id: number }[]>()
      : { data: [], error: null }

  if (errOtras) {
    return { ok: false, error: 'No se pudieron calcular las tardías y las ausencias del mes.' }
  }

  const conAlgunaProgramacion = new Set((enOtras ?? []).map((p) => p.prg_historial_laboral_id))

  const historyIds = Array.from(
    new Set([...conDiasAca, ...rosterIds.filter((id) => !conAlgunaProgramacion.has(id))])
  )

  if (historyIds.length === 0) {
    return { ok: true, data: [], tipos }
  }

  // Las marcas de la persona, pero solo las hechas en las sucursales de este
  // reporte (SGRH-120). Con un bloque por tienda, la entrada de la manana en
  // otra sucursal no es la del bloque de aca: si se contara, el encargado de
  // la tienda de la tarde nunca veria que la persona no llego. Mismo criterio
  // que el Diario, que tambien filtra las marcas por sucursal.
  let marksQuery = supabase
    .from('sgrh_marcas_asistencia')
    .select(
      'mar_id, mar_historial_laboral_id, mar_tipo, mar_fecha_hora, mar_tardia_justificada, mar_tardia_justificacion'
    )
    .in('mar_historial_laboral_id', historyIds)
    // La entrada y el regreso del almuerzo: las dos marcas que pueden
    // llegar tarde (SGRH-88). El inicio del almuerzo es desde donde se
    // cuenta su duracion (SGRH-95). La salida, para saber donde termina
    // cada bloque y asi cual entrada es la del segundo (SGRH-110).
    .in('mar_tipo', ['entrada', 'salida', 'inicio_almuerzo', 'fin_almuerzo'])
    .gte('mar_fecha_hora', `${start} 00:00:00`)
    .lte('mar_fecha_hora', `${end} 23:59:59`)

  if (sucursalScope !== null) {
    marksQuery = marksQuery.in('mar_sucursal_id', sucursalScope)
  }

  // El cruce contra el historial acota por empresa y descarta contratos ya
  // cerrados: la programacion queda como historico y sobrevive a la salida
  // del colaborador — sin este filtro se le seguirian contando ausencias a un
  // ex-empleado, y checkMonthlyInfractions le mandaria advertencias.
  const [
    { data: historial, error: errHistorial },
    { data: marks, error: errMarks },
    { data: ausencias, error: errAusencias },
    { data: blockJustifications, error: blockJustificationsError },
  ] = await Promise.all([
    supabase
      .from('sgrh_historial_laboral')
      .select(
        `
        lab_id,
        lab_empleado_id,
        lab_sucursal_id,
        sgrh_empleados ( emp_nombre, emp_apellido_1, emp_apellido_2 )
      `
      )
      .in('lab_id', historyIds)
      .eq('lab_empresa_id', empresaId)
      .is('lab_fecha_fin', null)
      .returns<HistorialRow[]>(),
    marksQuery.returns<MarkDbRow[]>(),
    // Ausencias aprobadas que se SOLAPAN con el rango (no las contenidas en
    // el): una incapacidad del 28 de junio al 3 de julio cubre dias de julio
    // aunque empiece antes, por eso se compara inicio<=fin_rango y
    // fin>=inicio_rango en vez de meter ambas fechas dentro del mes.
    supabase
      .from('sgrh_ausencias')
      .select(
        'aus_historial_laboral_id, aus_fecha_inicio, aus_fecha_fin, sgrh_cat_tipos_ausencia ( tau_nombre, tau_es_intradia, tau_requiere_documento_ccss, tau_porcentaje_pago_empleador )'
      )
      .in('aus_historial_laboral_id', historyIds)
      .eq('aus_estado', 'aprobada')
      .lte('aus_fecha_inicio', end)
      .gte('aus_fecha_fin', start)
      .returns<AusenciaRow[]>(),
    supabase
      .from('sgrh_justificaciones_bloque')
      .select('jbl_historial_laboral_id, jbl_fecha, sgrh_cat_tipos_ausencia ( tau_nombre )')
      .eq('jbl_empresa_id', empresaId)
      .in('jbl_historial_laboral_id', historyIds)
      .gte('jbl_fecha', start)
      .lte('jbl_fecha', end),
  ])

  if (errHistorial) {
    return { ok: false, error: 'No se pudieron cargar los colaboradores.' }
  }

  if (errMarks || errAusencias || blockJustificationsError) {
    return { ok: false, error: 'No se pudieron calcular las tardías y las ausencias del mes.' }
  }

  if (historial.length === 0) {
    return { ok: true, data: [], tipos }
  }

  // Dias futuros (ej. un horario ya asignado para mañana) todavia no
  // pudieron marcarse — no cuentan como tardia ni ausencia hasta que
  // efectivamente lleguen. Sin este filtro, cualquier dia programado del
  // resto del mes se veia como "ausente" apenas se le asignaba horario.
  const today = todayInCostaRica()
  // Hora actual de Costa Rica: el DIA de hoy entra al calculo, pero un turno
  // de hoy que todavia no llego al minuto del primer tipo de tardia tampoco
  // es ausencia todavia — recien se sabe al cerrarse esa ventana.
  const nowTime = timeOfDay(nowInCostaRica())

  // Un dia puede tener varios tramos (SGRH-110: uno por sucursal). Para la
  // asistencia del mes es UN dia: cuenta el tramo que empieza primero, que es
  // contra el que se mide la primera entrada. Sin esto, faltar un dia de dos
  // tramos contaba como dos ausencias.
  const inicioDe = (a: AssignmentRow) =>
    a.prg_hora_entrada_custom ?? a.sgrh_cat_horarios?.hor_hora_entrada ?? ''
  const assignmentsByHist = new Map<number, AssignmentRow[]>()
  // Cuando empieza cada bloque del dia, de todos sus tramos: de ahi sale la
  // hora esperada del segundo (SGRH-110). Clave "historial|fecha".
  const blockStartsByHistAndDate = new Map<string, (string | null)[]>()
  for (const a of assignments ?? []) {
    if (a.prg_fecha > today) continue
    if (!a.prg_es_dia_libre && !a.prg_es_feriado) {
      const key = `${a.prg_historial_laboral_id}|${a.prg_fecha}`
      const propias = Boolean(a.prg_hora_entrada_custom && a.prg_hora_salida_custom)
      const cat = a.sgrh_cat_horarios
      const starts = blockStartsByHistAndDate.get(key) ?? []
      // "HH:mm", como el resto de horas esperadas del reporte.
      const hhmm = (hora: string | null | undefined) => (hora ? timeOfDay(hora) : null)
      starts.push(
        hhmm(a.prg_hora_entrada_custom ?? cat?.hor_hora_entrada),
        !propias && cat?.hor_hora_salida_2 ? hhmm(cat.hor_hora_entrada_2) : null
      )
      blockStartsByHistAndDate.set(key, starts)
    }
    const list = assignmentsByHist.get(a.prg_historial_laboral_id) ?? []
    const mismoDia = list.findIndex((b) => b.prg_fecha === a.prg_fecha)
    if (mismoDia === -1) {
      list.push(a)
    } else if (
      inicioDe(a) &&
      (!inicioDe(list[mismoDia]) || inicioDe(a) < inicioDe(list[mismoDia]))
    ) {
      list[mismoDia] = a
    }
    assignmentsByHist.set(a.prg_historial_laboral_id, list)
  }

  // Dias cubiertos por una ausencia aprobada, expandidos a claves
  // "historial|fecha". El rango se recorta al mes consultado antes de
  // expandirlo para no generar claves de dias que nadie va a preguntar.
  //
  // Ojo: leer esta tabla exige el permiso AUSENCIAS_READ. Si el rol que abre
  // el panel no lo tiene, RLS no devuelve error — devuelve cero filas, y
  // todo vuelve a contarse como ausencia sin ninguna señal visible.
  const justifiedDays = new Map<string, { name: string; isSingleDayPaid: boolean }>()
  for (const a of ausencias ?? []) {
    // Lactancia y demas intradia se miden en horas dentro de un dia
    // trabajado: no cubren el dia. Antes una lactancia de meses dejaba todos
    // esos dias fuera del calculo, tardias incluidas.
    const absenceType = a.sgrh_cat_tipos_ausencia
    if (absenceType?.tau_es_intradia) continue

    const from = a.aus_fecha_inicio > start ? a.aus_fecha_inicio : start
    const to = a.aus_fecha_fin < end ? a.aus_fecha_fin : end

    for (let d = from; d <= to; d = shiftISODate(d, 1)) {
      justifiedDays.set(`${a.aus_historial_laboral_id}|${d}`, {
        name: absenceType?.tau_nombre ?? 'Ausencia justificada',
        isSingleDayPaid:
          a.aus_fecha_inicio === a.aus_fecha_fin &&
          absenceType !== null &&
          absencePaidFraction(absenceType) > 0,
      })
    }
  }

  const justifiedBlocks = new Map(
    (blockJustifications ?? []).map((row) => [
      `${row.jbl_historial_laboral_id}|${row.jbl_fecha}`,
      row.sgrh_cat_tipos_ausencia?.tau_nombre ?? 'Ausencia justificada',
    ])
  )

  // Primera marca valida por (historial, fecha) de cada tipo — mismo
  // criterio de "primera cronologica gana" que groupIntoDayJourney.
  const entradaByHistAndDate = new Map<string, MarcaDelDia>()
  const inicioAlmuerzoByHistAndDate = new Map<string, MarcaDelDia>()
  const finAlmuerzoByHistAndDate = new Map<string, MarcaDelDia>()
  // Entradas y salidas de cada dia, para armar sus bloques y sacar la entrada
  // del segundo (SGRH-110), con lo que hace falta para justificarla.
  const blockMarksByHistAndDate = new Map<string, RawMark[]>()
  const justificacionByMarkId = new Map<
    number,
    { justificada: boolean; justificacion: string | null }
  >()
  for (const m of marks ?? []) {
    const parsedTipo = marcaTipoSchema.safeParse(m.mar_tipo)
    if (!parsedTipo.success) continue

    if (parsedTipo.data === 'entrada' || parsedTipo.data === 'salida') {
      const blockKey = `${m.mar_historial_laboral_id}|${dateOfDay(m.mar_fecha_hora)}`
      const list = blockMarksByHistAndDate.get(blockKey) ?? []
      list.push({ id: m.mar_id, tipo: parsedTipo.data, fechaHora: m.mar_fecha_hora })
      blockMarksByHistAndDate.set(blockKey, list)
      justificacionByMarkId.set(m.mar_id, {
        justificada: m.mar_tardia_justificada ?? false,
        justificacion: m.mar_tardia_justificacion,
      })
    }

    const destino =
      parsedTipo.data === 'entrada'
        ? entradaByHistAndDate
        : parsedTipo.data === 'inicio_almuerzo'
          ? inicioAlmuerzoByHistAndDate
          : parsedTipo.data === 'fin_almuerzo'
            ? finAlmuerzoByHistAndDate
            : null
    if (!destino) continue

    const date = dateOfDay(m.mar_fecha_hora)
    const key = `${m.mar_historial_laboral_id}|${date}`
    const time = timeOfDay(m.mar_fecha_hora)
    const existing = destino.get(key)
    if (!existing || time < existing.time) {
      destino.set(key, {
        markId: m.mar_id,
        time,
        justificada: m.mar_tardia_justificada ?? false,
        justificacion: m.mar_tardia_justificacion,
      })
    }
  }

  const data: EmployeeMonthDays[] = historial.map((h) => {
    const myAssignments = assignmentsByHist.get(h.lab_id) ?? []
    const employee = h.sgrh_empleados

    const days: DayForInfractionWithDate[] = myAssignments
      .map((a) => {
        const expectedRaw = a.prg_hora_entrada_custom ?? a.sgrh_cat_horarios?.hor_hora_entrada ?? ''
        const entrada = entradaByHistAndDate.get(`${h.lab_id}|${a.prg_fecha}`) ?? null
        const inicioAlmuerzo = inicioAlmuerzoByHistAndDate.get(`${h.lab_id}|${a.prg_fecha}`) ?? null
        const finAlmuerzo = finAlmuerzoByHistAndDate.get(`${h.lab_id}|${a.prg_fecha}`) ?? null
        const diaKey = `${h.lab_id}|${a.prg_fecha}`
        const justifiedDay = justifiedDays.get(diaKey)
        const secondBlockAbsenceType = justifiedBlocks.get(diaKey) ?? null

        // La entrada del segundo bloque, contra la hora en que ese bloque
        // empezaba (SGRH-110). Los bloques salen de alternar entrada/salida;
        // si las marcas no alternan no hay segundo bloque que medir.
        const secondBlockExpectedStart = secondBlockStart(
          blockStartsByHistAndDate.get(diaKey) ?? []
        )
        const segundaEntradaMarca =
          groupIntoDayJourney(blockMarksByHistAndDate.get(diaKey) ?? [], { byBlocks: true })
            .blocks[1]?.entrada ?? null
        const segundaEntrada = segundaEntradaMarca
          ? {
              markId: segundaEntradaMarca.id,
              time: timeOfDay(segundaEntradaMarca.fechaHora),
              ...(justificacionByMarkId.get(segundaEntradaMarca.id) ?? {
                justificada: false,
                justificacion: null,
              }),
            }
          : null
        return {
          date: a.prg_fecha,
          isJustifiedAbsence: justifiedDay !== undefined,
          ausenciaTipo: justifiedDay?.name ?? null,
          isSingleDayPaidAbsence: justifiedDay?.isSingleDayPaid ?? false,
          isJustifiedSecondBlockAbsence: secondBlockAbsenceType !== null,
          secondBlockAbsenceType,
          isDayOff: a.prg_es_dia_libre,
          isHoliday: a.prg_es_feriado,
          expectedStart: expectedRaw ? timeOfDay(expectedRaw) : null,
          entradaTime: entrada?.time ?? null,
          entradaMarkId: entrada?.markId ?? null,
          isJustifiedTardiness: entrada?.justificada ?? false,
          tardiaJustificacion: entrada?.justificacion ?? null,
          inicioAlmuerzoTime: inicioAlmuerzo?.time ?? null,
          finAlmuerzoTime: finAlmuerzo?.time ?? null,
          finAlmuerzoMarkId: finAlmuerzo?.markId ?? null,
          isJustifiedLunchTardiness: finAlmuerzo?.justificada ?? false,
          lunchJustificacion: finAlmuerzo?.justificacion ?? null,
          secondBlockExpectedStart,
          entradaCount: (blockMarksByHistAndDate.get(diaKey) ?? []).filter(
            (m) => m.tipo === 'entrada'
          ).length,
          // Hoy el segundo bloque todavia puede estar por empezar: solo se
          // da por faltado cuando ya paso el minuto de la primera tardia,
          // igual que el primer bloque (mas abajo, en el filtro del dia).
          secondBlockDue:
            a.prg_fecha !== today ||
            !secondBlockExpectedStart ||
            classifyTardiness(diffMinutes(nowTime, secondBlockExpectedStart), tipos) !== null,
          secondBlockEntradaTime: segundaEntrada?.time ?? null,
          secondBlockMarkId: segundaEntrada?.markId ?? null,
          isJustifiedSecondBlockTardiness: segundaEntrada?.justificada ?? false,
          secondBlockJustificacion: segundaEntrada?.justificacion ?? null,
        }
      })
      .filter((day) => {
        // Solo se filtra el dia de HOY, sin marca todavia, con horario real
        // (dia libre/feriado/sin programacion ya son 'no_aplica', no hace
        // falta tocarlos aca). Si ya llego el minuto en que habria sido
        // tardanza, se deja pasar — recien ahi es una ausencia real.
        if (day.date !== today || day.entradaTime || !day.expectedStart) return true
        return classifyTardiness(diffMinutes(nowTime, day.expectedStart), tipos) !== null
      })

    return {
      employeeId: h.lab_empleado_id,
      employmentHistoryId: h.lab_id,
      fullName: employee
        ? `${employee.emp_nombre} ${employee.emp_apellido_1}${employee.emp_apellido_2 ? ' ' + employee.emp_apellido_2 : ''}`
        : 'Sin nombre',
      days,
    }
  })

  return { ok: true, data, tipos }
})
