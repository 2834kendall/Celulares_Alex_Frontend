'use client'

import { TextoPlegable } from '@/components/ui/TextoPlegable'
import { useConfirmLeave } from '@/hooks/useUnsavedChanges'

import { Fragment, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Banknote,
  CalendarDays,
  Loader2,
  Pencil,
  Receipt,
  RefreshCw,
  Stethoscope,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import type { ConceptoNominaRow, DetalleNominaItem, PeriodoDetalle } from '@/modules/payroll/types'
import {
  estadoBadgeTone,
  estadoLabel,
  estadoVisible,
  formatCRC,
  formatDate,
  formatHoras,
  formatIban,
  periodoLabel,
} from '@/modules/payroll/lib/format'
import {
  MENSAJE_PROBLEMA,
  PROBLEMAS_QUE_BLOQUEAN,
  type ProblemaDia,
} from '@/modules/payroll/lib/horasPeriodo'
import { usePagination } from '@/hooks/usePagination'
import { Pagination } from '@/components/ui/Pagination'
import { marcarDetallePagado } from '@/modules/payroll/actions/marcarDetallePagado'
import { reenviarComprobante } from '@/modules/payroll/actions/reenviarComprobante'
import {
  avisarCorreoComprobante,
  mensajeConfirmarPago,
} from '@/modules/payroll/lib/avisoCorreoComprobante'
import { refrescarHorasAsistencia } from '@/modules/payroll/actions/refrescarHorasAsistencia'
import { recalcularPeriodoDesdeAsistencia } from '@/modules/payroll/actions/recalcularPeriodoDesdeAsistencia'
import { cargarEmpleadosDesdeAsistencia } from '@/modules/payroll/actions/cargarEmpleadosDesdeAsistencia'
import { quitarFilaPlanilla } from '@/modules/payroll/actions/quitarFilaPlanilla'
import { pagarTodosDelPeriodo } from '@/modules/payroll/actions/pagarTodosDelPeriodo'
import { SelectMenu } from '@/components/ui/SelectMenu'
import { AvisoDesplegable } from './AvisoDesplegable'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { DetalleEditForm } from './DetalleEditForm'
import { RegistrarIncapacidadForm } from './RegistrarIncapacidadForm'
import { ICON_CONTROL_BASE, ICON_CONTROL_TONES, IconButton } from '@/components/ui/IconButton'
import {
  META_LABEL,
  TABLE_DESKTOP_WRAP,
  TABLE_TH,
  TABLE_TH_RIGHT,
  TOQUE_AMPLIADO,
} from '@/components/ui/styles'
import { Badge } from '@/components/ui/Badge'
import { cn } from '@/lib/utils/cn'

interface PeriodoDetailProps {
  periodo: PeriodoDetalle
  canWrite: boolean
  conceptosManuales: ConceptoNominaRow[]
  /**
   * Si el envío de comprobantes por correo está configurado (SMTP). Solo
   * cambia el texto de la confirmación del pago: el envío lo decide el servidor.
   */
  correoConfigurado?: boolean
}

/** Texto de la confirmación antes de marcar o desmarcar un pago. */
function mensajeConfirmacionPago(d: DetalleNominaItem, correoConfigurado: boolean) {
  if (d.pagado) {
    const codigo = d.codigoVerificacion ? ` (código ${d.codigoVerificacion})` : ''
    return `El pago se desmarca y la fila vuelve a quedar pendiente para poder editarla. El comprobante entregado${codigo} deja de valer: al pagarla de nuevo se genera uno nuevo y se le vuelve a enviar por correo.`
  }
  return mensajeConfirmarPago(
    `Se registrará el pago de ${formatCRC(d.totalAPagar)} a ${d.empleadoNombre}`,
    d.empleadoEmail,
    correoConfigurado
  )
}

/**
 * Por qué se pagó (o no) un día que no se trabajó. Nombra el código del tipo
 * de ausencia tal cual: es lo que el encargado busca en el catálogo.
 */
function textoJustificacion(dia: DetalleNominaItem['dias'][number]): string | null {
  const j = dia.justificacion
  if (!j) return null

  const quien = j.motivo === 'feriado' ? 'Feriado' : `Ausencia ${j.codigo ?? 'aprobada'}`
  const horas =
    dia.horasAcreditadas > 0
      ? `${formatHoras(dia.horasAcreditadas)} h`
      : dia.diaAcreditadoSinHorario > 0
        ? 'jornada diaria promedio'
        : null

  if (j.fraccionPagada <= 0) {
    return j.motivo === 'ausencia'
      ? `${quien}: no se paga en el salario (sin goce, o subsidio que se paga aparte)`
      : `${quien}: no se paga`
  }
  if (j.esIntradia) return horas ? `${quien}: se pagan ${horas} que faltaron` : quien
  return horas ? `${quien}: se pagan ${horas}` : quien
}

/**
 * De dónde salió el total de horas: un día por fila, con lo que tenía
 * programado y lo que marcó.
 *
 * Existe para poder responder "¿por qué le salieron 78 h y no 88?" sin tener
 * que ir a la pantalla de asistencia a reconstruirlo a mano. Los días que no
 * cuentan (libre, feriado, ausencia aprobada, sin programación) se muestran
 * igual y en gris: que un día no sume es justamente lo que suele explicar la
 * diferencia.
 */
function DesgloseHoras({ detalle: d }: { detalle: DetalleNominaItem }) {
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <CalendarDays className="h-3.5 w-3.5 text-brand-600" />
        <p className="text-xs font-bold text-slate-800">Horas de {d.empleadoNombre}, día por día</p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-400">
              <th className="py-1.5 pr-3 font-semibold">Día</th>
              <th className="py-1.5 pr-3 text-right font-semibold">Programadas</th>
              <th className="py-1.5 pr-3 text-right font-semibold">Trabajadas</th>
              <th className="py-1.5 pr-3 text-right font-semibold">Extra</th>
              <th className="py-1.5 font-semibold">Nota</th>
            </tr>
          </thead>
          <tbody>
            {d.dias.map((dia) => (
              <tr
                key={dia.fecha}
                className={cn(
                  'border-b border-slate-100 last:border-0',
                  !dia.cuenta && 'text-slate-400'
                )}
              >
                <td className="py-1.5 pr-3 tabular-nums">{formatDate(dia.fecha)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">
                  {formatHoras(dia.horasEsperadas)}
                </td>
                <td className="py-1.5 pr-3 text-right tabular-nums">
                  {formatHoras(dia.horasOrdinarias)}
                </td>
                <td className="py-1.5 pr-3 text-right tabular-nums">
                  {dia.horasExtra > 0 ? formatHoras(dia.horasExtra) : '—'}
                </td>
                <td className="py-1.5 text-xs">
                  {textoJustificacion(dia) && (
                    <span className="block text-emerald-700">{textoJustificacion(dia)}</span>
                  )}
                  {dia.fueraDelContrato ? (
                    'fuera del contrato'
                  ) : dia.problema ? (
                    <span className="block font-semibold text-amber-600">
                      {MENSAJE_PROBLEMA[dia.problema]}
                    </span>
                  ) : dia.cuenta || dia.justificacion ? (
                    ''
                  ) : (
                    'no cuenta para el periodo'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(d.horasExtraPorTopeSemanal ?? 0) > 0 && (
        <p className="mt-2 text-[11px] font-medium text-amber-700">
          {formatHoras(d.horasExtraPorTopeSemanal ?? 0)} h pasan de ordinarias a extra porque la
          semana superó el máximo de la jornada del contrato (Art. 136 del Código de Trabajo). Por
          eso el día a día no suma lo mismo que el total.
        </p>
      )}
      <p className="mt-2 text-[11px] text-slate-400">
        {d.horasLeidasEn
          ? `Leído de las marcas el ${formatDate(d.horasLeidasEn.slice(0, 10))}. `
          : ''}
        Estas son las marcas de hoy; la planilla se pagó con lo que decían cuando se armó.
      </p>
    </div>
  )
}

/**
 * "se calculó con X, las marcas dicen Y", nombrando solo lo que de verdad
 * cambió.
 *
 * Las extra se mencionan aparte porque marcasCambiaron se dispara también
 * cuando SOLO cambian ellas: sin esto, una foto de 84 h + 0 extra contra
 * marcas de 84 h + 3 extra imprimía "se calculó con 84 h, las marcas dicen
 * 84 h" — una alerta roja diciendo que nada cambió.
 */
function diferenciaHoras(d: DetalleNominaItem): string {
  const ahora = d.horasAsistenciaAhora
  if (!ahora) return 'las marcas cambiaron'

  const partes: string[] = []
  if (Math.abs((d.horasAsistencia ?? 0) - ahora.horas) >= 0.005) {
    partes.push(`${formatHoras(d.horasAsistencia ?? 0)} h → ${formatHoras(ahora.horas)} h`)
  }
  if (Math.abs((d.horasExtraAsistencia ?? 0) - ahora.horasExtra) >= 0.005) {
    partes.push(
      `${formatHoras(d.horasExtraAsistencia ?? 0)} → ${formatHoras(ahora.horasExtra)} h extra`
    )
  }

  return partes.length > 0 ? partes.join(', ') : 'las marcas cambiaron'
}

/**
 * Línea de cuenta bajo el nombre del empleado. Son TRES estados, no dos: desde
 * que la cuenta se guarda cifrada puede haber una registrada que no se pudo
 * descifrar, y eso no es lo mismo que no tenerla. Quien arma la transferencia
 * necesita distinguirlo — en un caso hay que pedirle los datos al empleado, en
 * el otro el dato existe y el problema es técnico.
 */
function textoCuenta(d: DetalleNominaItem): string {
  if (d.numeroCuenta) {
    return `${d.bancoNombre ? d.bancoNombre + ' · ' : ''}${formatIban(d.numeroCuenta)}`
  }
  if (d.cuentaIlegible) return 'Cuenta registrada, ilegible — avisá a soporte'
  return 'Sin cuenta IBAN registrada'
}

/**
 * Las horas que dice la asistencia AHORA, si son distintas a las que tiene
 * guardadas la planilla. null cuando no hay nada que traer.
 *
 * Es a propósito una comparación contra lo GUARDADO y no contra la foto: el
 * caso más común no es que las marcas hayan cambiado, sino que la planilla se
 * armó con el prellenado de 88 h y la asistencia nunca llegó a entrar (porque
 * ese día no tenía horario, por ejemplo). Comparando contra la foto, esa fila
 * no ofrecía nada y había que bajar y volver a subir el Excel entero.
 */
function horasNuevas(d: DetalleNominaItem): { horas: number; horasExtra: number } | null {
  const ahora = d.horasAsistenciaAhora
  if (!ahora) return null

  const iguales =
    Math.abs(ahora.horas - d.horasTrabajadas) < 0.005 &&
    Math.abs(ahora.horasExtra - d.horasExtra) < 0.005

  // Una fila en ₡0 con horas siempre ofrece recalcularse, aunque las horas ya
  // estén al día: lo que se paga sale de los montos, no de las horas. Sin
  // esto, una fila que quedaba en "9 h, 3 extra, ₡0" escondía el botón y no
  // había manera de arreglarla desde la pantalla.
  if (iguales && filaEnCero(d)) return ahora

  return iguales ? null : ahora
}

/** Tiene horas pero no tiene plata: la fila quedó a medias. */
function filaEnCero(d: DetalleNominaItem): boolean {
  return d.salarioBruto <= 0 && d.horasTrabajadas > 0
}

/**
 * Fila sin nada que pagar: ₡0, sin horas, sin horas extra y sin incapacidad.
 * Es alguien cargado sin horario ni marcas. No se puede marcar pagada, así
 * que se ofrece quitarla para que el periodo pueda cerrar (misma regla que
 * lib/filaSinNadaQuePagar, que la acción vuelve a verificar).
 */
function filaVacia(d: DetalleNominaItem): boolean {
  return (
    !d.pagado &&
    d.liquidacionQueLaPaga === null &&
    !(d.salarioBruto > 0) &&
    !(d.salarioNeto > 0) &&
    !(d.horasTrabajadas > 0) &&
    !(d.horasExtra > 0) &&
    !((d.incapacidad?.diasEmpleador ?? 0) > 0)
  )
}

/** "Ana Mora, Luis Soto y 3 más" para el aviso de empleados que faltan. */
function nombresQueFaltan(f: { total: number; nombres: string[] }): string {
  const resto = f.total - f.nombres.length
  return resto > 0 ? `${f.nombres.join(', ')} y ${resto} más` : f.nombres.join(', ')
}

/**
 * Cabecera del periodo + tabla de planilla. La edición manual de ingresos
 * (BASE, FERIADO, COMISION, HORAS_EXTRA, AJUSTE) solo se ofrece mientras el
 * periodo está en borrador — igual que la subida de Excel.
 */
export function PeriodoDetail({
  periodo,
  canWrite,
  conceptosManuales,
  correoConfigurado = false,
}: PeriodoDetailProps) {
  const router = useRouter()
  const [editandoId, setEditandoId] = useState<number | null>(null)
  const confirmLeave = useConfirmLeave()
  const [registrandoIncapacidadId, setRegistrandoIncapacidadId] = useState<number | null>(null)
  const [pagandoId, setPagandoId] = useState<number | null>(null)
  /** Pago a marcar o desmarcar: se confirma antes. */
  const [confirmandoPago, setConfirmandoPago] = useState<DetalleNominaItem | null>(null)
  /** Empleado cuyo desglose día por día está abierto. */
  const [viendoHorasId, setViendoHorasId] = useState<number | null>(null)
  const [refrescandoId, setRefrescandoId] = useState<number | null>(null)
  const [cargandoEmpleados, setCargandoEmpleados] = useState(false)
  const [recalculandoTodo, setRecalculandoTodo] = useState(false)
  /** Fila cuyas horas corregidas a mano habría que pisar: se pregunta antes. */
  const [quitando, setQuitando] = useState<DetalleNominaItem | null>(null)
  const [quitandoId, setQuitandoId] = useState<number | null>(null)
  const [confirmandoHoras, setConfirmandoHoras] = useState<{
    detalle: DetalleNominaItem
    mensaje: string
  } | null>(null)

  const puedeEditar = canWrite && periodo.estado === 'borrador'

  // Periodo de toda la empresa: las filas son de varias sucursales. El filtro
  // acota la tabla, los avisos y los totales a una; "Todas" es lo que ve la
  // cuenta (sus sucursales y, con una marca elegida, las de esa marca).
  const [sucursalFiltro, setSucursalFiltro] = useState<number | null>(null)
  const [pagandoTodos, setPagandoTodos] = useState(false)
  const [confirmandoPagarTodos, setConfirmandoPagarTodos] = useState(false)
  const [noPagados, setNoPagados] = useState<{ nombre: string; motivo: string }[]>([])
  const sucursalesDelPeriodo = useMemo(() => {
    const porId = new Map<number, string>()
    for (const d of periodo.detalles) {
      if (d.sucursalId !== null && !porId.has(d.sucursalId)) {
        porId.set(d.sucursalId, d.sucursalNombre ?? `Sucursal ${d.sucursalId}`)
      }
    }
    return [...porId.entries()]
      .map(([id, nombre]) => ({ id, nombre }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
  }, [periodo.detalles])
  const variasSucursales = periodo.porEmpresa && sucursalesDelPeriodo.length > 1
  // Si la sucursal filtrada ya no tiene filas (se quitó la última), vuelve a "Todas".
  const sucursalActiva =
    variasSucursales && sucursalesDelPeriodo.some((s) => s.id === sucursalFiltro)
      ? sucursalFiltro
      : null
  const detallesVista =
    sucursalActiva === null
      ? periodo.detalles
      : periodo.detalles.filter((d) => d.sucursalId === sucursalActiva)
  const nombreSucursalActiva =
    sucursalesDelPeriodo.find((s) => s.id === sucursalActiva)?.nombre ?? null
  /** Columnas de la tabla de escritorio: una más cuando se muestra la sucursal. */
  const columnasTabla = periodo.porEmpresa ? 11 : 10
  // Con alguna fila para quitar, las demás dejan el hueco de ese botón para
  // que las acciones queden alineadas en columna.
  const hayFilasVacias = puedeEditar && periodo.detalles.some(filaVacia)

  // Marcar/desmarcar un pago individual no depende del estado del periodo
  // (ndt_pagado es independiente de npe_estado) — solo requiere permiso de
  // escritura sobre nómina.
  async function handleTogglePagado(detalle: DetalleNominaItem) {
    setConfirmandoPago(null)
    setPagandoId(detalle.id)
    const result = await marcarDetallePagado(detalle.id, !detalle.pagado)
    setPagandoId(null)

    if (!result.ok) {
      toast.error(result.error)
      return
    }

    if (detalle.pagado) {
      toast.success('Pago desmarcado. La fila volvió a quedar pendiente y se puede editar.')
    } else {
      avisarCorreo(detalle, result.correo)
    }
    router.refresh()
  }

  /** Aviso de cómo terminó el correo del comprobante después de marcar el pago. */
  function avisarCorreo(
    detalle: DetalleNominaItem,
    correo: Parameters<typeof avisarCorreoComprobante>[2]
  ) {
    avisarCorreoComprobante('Pago registrado', detalle.empleadoNombre, correo, () => {
      void handleReenviar(detalle)
    })
  }

  async function handleReenviar(detalle: DetalleNominaItem) {
    const correo = await reenviarComprobante(periodo.id, detalle.id)
    avisarCorreo(detalle, correo)
  }

  /**
   * Trae a los empleados activos que todavía no están en el periodo (de la
   * sucursal del periodo o, en uno de toda la empresa, de las que ve la
   * cuenta), con las horas de la asistencia. A los que ya están no les toca
   * nada: sus montos pueden estar editados a mano.
   */
  async function handleCargarEmpleados() {
    setCargandoEmpleados(true)
    const result = await cargarEmpleadosDesdeAsistencia(periodo.id)
    setCargandoEmpleados(false)

    if (!result.ok) {
      toast.error(result.error)
      return
    }

    if (result.agregados === 0) {
      toast.info(
        periodo.porEmpresa
          ? 'Todos los empleados activos de las sucursales que ves ya están en este periodo.'
          : 'Todos los empleados activos de la sucursal ya están en este periodo.'
      )
      return
    }

    const aviso =
      result.sinAsistencia > 0
        ? ` ${result.sinAsistencia} sin horario ni marcas utilizables en el periodo: quedaron en 0 h y ₡0, revisalos antes de pagar.`
        : ''
    toast.success(`${result.agregados} empleado(s) agregados desde la asistencia.${aviso}`)
    if (result.avisoAusencias) toast.warning(result.avisoAusencias)
    router.refresh()
  }

  /**
   * Paga de una vez a todos los que faltan en la vista actual. Cada fila pasa
   * por las mismas revisiones que su botón de pagar; las que no pasan quedan
   * sin pagar y se listan con su motivo.
   */
  async function handlePagarTodos() {
    setConfirmandoPagarTodos(false)
    setPagandoTodos(true)
    const result = await pagarTodosDelPeriodo(periodo.id, sucursalActiva)
    setPagandoTodos(false)

    if (!result.ok) {
      toast.error(result.error)
      return
    }

    setNoPagados(result.noPagados)
    const partes = [`${result.pagados} pago(s) registrados.`]
    if (result.correosNoEnviados > 0) {
      partes.push(
        `A ${result.correosNoEnviados} no se le pudo enviar el comprobante por correo: reenvialo desde su fila.`
      )
    }
    if (result.noPagados.length > 0) {
      partes.push(
        `${result.noPagados.length} no se pudieron pagar: el detalle está arriba de la tabla.`
      )
    }
    if (result.noPagados.length > 0 || result.correosNoEnviados > 0) {
      toast.warning(partes.join(' '), { duration: 15_000 })
    } else if (result.pagados === 0) {
      toast.info('No había pagos pendientes en esta vista.')
    } else {
      toast.success(partes.join(' '))
    }
    router.refresh()
  }

  /**
   * Vuelve a calcular todas las filas del periodo con la asistencia.
   *
   * La planilla guarda montos, no fórmulas: una fila armada antes de un
   * arreglo del cálculo sigue mostrando el número viejo hasta que alguien la
   * recalcule. Esto lo hace de una sola vez, sin tener que adivinar cuáles
   * filas quedaron mal.
   */
  async function handleRecalcularTodo() {
    setRecalculandoTodo(true)
    const result = await recalcularPeriodoDesdeAsistencia(periodo.id)
    setRecalculandoTodo(false)

    if (!result.ok) {
      toast.error(result.error)
      return
    }

    // Las omitidas son lo importante del mensaje: son las que siguen mal y
    // necesitan que alguien vaya a verlas. Se nombran en vez de contarlas.
    if (result.omitidas.length > 0) {
      const lista = result.omitidas
        .slice(0, 3)
        .map((o) => `${o.nombre}: ${o.motivo}`)
        .join(' · ')
      const resto = result.omitidas.length > 3 ? ` (+${result.omitidas.length - 3} más)` : ''
      toast.warning(`${result.omitidas.length} sin recalcular — ${lista}${resto}`, {
        duration: 12000,
      })
    }

    if (result.recalculadas > 0) {
      toast.success(`${result.recalculadas} fila(s) recalculadas desde la asistencia.`)
    } else if (result.omitidas.length === 0) {
      toast.info('Toda la planilla ya estaba al día con la asistencia.')
    }

    router.refresh()
  }

  /**
   * Trae las horas que dice la asistencia y recalcula esa fila.
   *
   * Si las horas estaban corregidas a mano, la acción no las pisa: devuelve
   * `necesitaConfirmacion` y acá se pregunta. Reemplazar una corrección
   * deliberada sin avisar sería borrar una decisión sin dejar rastro.
   */
  async function handleQuitarFila(detalle: DetalleNominaItem) {
    setQuitando(null)
    setQuitandoId(detalle.id)
    const result = await quitarFilaPlanilla(detalle.id)
    setQuitandoId(null)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success(`Se quitó a ${detalle.empleadoNombre} de esta planilla.`)
    router.refresh()
  }

  async function handleRefrescarHoras(detalle: DetalleNominaItem, confirmado: boolean) {
    setConfirmandoHoras(null)
    setRefrescandoId(detalle.id)
    const result = await refrescarHorasAsistencia(detalle.id, confirmado)
    setRefrescandoId(null)

    if (!result.ok) {
      if (result.necesitaConfirmacion) {
        setConfirmandoHoras({ detalle, mensaje: result.error })
        return
      }
      toast.error(result.error)
      return
    }

    if (result.sinCambios) {
      toast.info('Las horas de este empleado ya están al día con la asistencia.')
      return
    }

    const aviso = result.baseConservado
      ? ' El salario base estaba editado a mano y lo dejé como estaba: revisalo.'
      : ''
    toast.success(
      `Fila recalculada: ${formatHoras(result.horas)} h${
        result.horasExtra > 0 ? ` y ${formatHoras(result.horasExtra)} h extra` : ''
      }.${aviso}`
    )
    router.refresh()
  }

  // Filas cuyo salario ya va en una liquidación (salario pendiente del mes
  // de salida): no se pagan por esta planilla, así que no suman a los
  // totales ni generan avisos de "corregí antes de pagar".
  const enLiquidacion = detallesVista.filter((d) => d.liquidacionQueLaPaga !== null)
  const filasDelPago = detallesVista.filter((d) => d.liquidacionQueLaPaga === null)
  const pendientesDePago = filasDelPago.filter((d) => !d.pagado)
  // Subtotales por sucursal (siempre de todo lo que ve la cuenta, sin el
  // filtro de arriba): cuántos hay, cuántos faltan y cuánto suma cada una.
  const subtotalesPorSucursal = variasSucursales
    ? sucursalesDelPeriodo.map((s) => {
        const filas = periodo.detalles.filter(
          (d) => d.sucursalId === s.id && d.liquidacionQueLaPaga === null
        )
        return {
          ...s,
          empleados: filas.length,
          pagados: filas.filter((d) => d.pagado).length,
          totalAPagar: filas.reduce((sum, d) => sum + d.totalAPagar, 0),
        }
      })
    : []

  // Los totales se calculan sobre todos los detalles de la vista (el periodo,
  // o la sucursal filtrada), no solo sobre la página visible.
  const totalBruto = filasDelPago.reduce((sum, d) => sum + d.salarioBruto, 0)
  // Empleados a los que no se les puede marcar el pago todavía: sus marcas del
  // periodo están incompletas, así que las horas calculadas están cortas.
  const conMarcasIncompletas = filasDelPago.filter((d) =>
    d.diasPorRevisar.some((r) => PROBLEMAS_QUE_BLOQUEAN.has(r.problema as ProblemaDia))
  )
  // Días que solo se avisan: la persona marcó pero ese día no tenía horario
  // programado, así que esas horas no entraron. No traba el pago — trabarlo
  // obligaría a inventarle un horario a un día pasado, y eso cambiaría el
  // valor de la hora de toda la quincena.
  const conDiasSinHorario = filasDelPago
    .map((d) => ({
      detalle: d,
      dias: d.diasPorRevisar.filter((r) => !PROBLEMAS_QUE_BLOQUEAN.has(r.problema as ProblemaDia)),
    }))
    .filter((x) => x.dias.length > 0)
  // Alguien corrigió una marca DESPUÉS de armada la planilla, así que el monto
  // guardado ya no corresponde. Solo cuenta cuando las horas venían de la
  // asistencia: si estaban corregidas a mano, la diferencia es deliberada.
  const conMarcasDesactualizadas = filasDelPago.filter(
    (d) => d.marcasCambiaron && d.horasOrigen === 'asistencia'
  )
  // Filas con horas y sin plata. Nadie decide pagarle ₡0 a alguien que trabajó:
  // es una fila que quedó a medias (nació sin salario base, o se armó antes de
  // que la asistencia entrara al cálculo). Se avisa arriba porque en la tabla,
  // entre nueve columnas de montos, un 0 no salta a la vista.
  const conFilasEnCero = filasDelPago.filter(filaEnCero)
  // El salario base guardado salió de una regla vieja (antes, vacaciones y
  // feriados rebajaban el base). El pago está bloqueado hasta recalcular.
  const conBaseDesactualizado = filasDelPago.filter(
    (d) => d.baseDesactualizado && !d.pagado && !filaEnCero(d)
  )
  const totalDeduccionPorcentual = filasDelPago.reduce((sum, d) => sum + d.deduccionPorcentual, 0)
  const totalDeduccionManual = filasDelPago.reduce((sum, d) => sum + d.deduccionManual, 0)
  const totalNeto = filasDelPago.reduce((sum, d) => sum + d.salarioNeto, 0)
  const totalHoras = filasDelPago.reduce((sum, d) => sum + d.horasTrabajadas, 0)
  const totalHorasExtra = filasDelPago.reduce((sum, d) => sum + d.horasExtra, 0)
  const totalIncapacidad = filasDelPago.reduce((sum, d) => sum + (d.incapacidad?.monto ?? 0), 0)
  const totalNoSalarial = filasDelPago.reduce((sum, d) => sum + d.totalNoSalarial, 0)
  const totalCargasPatronales = filasDelPago.reduce((sum, d) => sum + d.cargasPatronales, 0)
  // Lo que de verdad sale del banco por este periodo. Es el mismo número que
  // imprime el comprobante de cada empleado.
  const totalAPagar = filasDelPago.reduce((sum, d) => sum + d.totalAPagar, 0)

  const { page, totalPages, paginatedItems, goToPreviousPage, goToNextPage } = usePagination(
    detallesVista,
    8
  )

  /**
   * De dónde salieron las horas de esta fila. Solo aparece cuando hay algo que
   * decir: si las horas son las de las marcas y siguen al día, no se muestra
   * nada — poner "vienen de la asistencia" en cada fila sería ruido.
   */
  function NotaHoras({ detalle: d }: { detalle: DetalleNominaItem }) {
    const nuevas = horasNuevas(d)

    const nota =
      d.marcasCambiaron && d.horasOrigen === 'asistencia' ? (
        <span
          className="mt-0.5 block text-[11px] font-semibold text-rose-600"
          title={diferenciaHoras(d)}
        >
          las marcas cambiaron
        </span>
      ) : d.horasOrigen === 'ajustadas' ? (
        <span
          className="mt-0.5 block text-[11px] text-slate-400"
          title={
            d.horasAjustadasEn
              ? `Corregidas el ${formatDate(d.horasAjustadasEn.slice(0, 10))}`
              : undefined
          }
        >
          corregidas — las marcas decían {formatHoras(d.horasAsistencia ?? 0)} h
        </span>
      ) : null

    // El botón solo aparece cuando de verdad hay algo distinto que traer, y
    // nunca sobre una fila ya pagada ni un periodo cerrado. Ahorra tener que
    // bajar y volver a subir el Excel entero por un solo empleado.
    // También aparece si el salario base guardado salió de una regla vieja
    // (ej. vacaciones que rebajaban el base), aunque las horas no cambien.
    const baseViejo = d.baseDesactualizado && d.baseEsperado !== null
    const boton =
      puedeEditar && !d.pagado && d.liquidacionQueLaPaga === null && (nuevas || baseViejo) ? (
        <button
          type="button"
          onClick={() => handleRefrescarHoras(d, false)}
          disabled={refrescandoId === d.id}
          title={
            filaEnCero(d)
              ? 'Esta fila tiene horas pero está en ₡0. Recalculá el salario desde la asistencia.'
              : !nuevas
                ? `El salario guardado ya no corresponde; con la regla actual es ${formatCRC(d.baseEsperado ?? 0)} de base y ${formatCRC(d.ajusteEsperado ?? 0)} de ajuste. Recalculá esta fila.`
                : `La asistencia dice ${formatHoras(nuevas.horas)} h${
                    nuevas.horasExtra > 0 ? ` y ${formatHoras(nuevas.horasExtra)} h extra` : ''
                  }. Recalcula esta fila con esas horas.`
          }
          className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-brand-600 outline-none transition hover:text-brand-700 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-brand-500/60"
        >
          {refrescandoId === d.id ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <RefreshCw className="h-3 w-3" />
          )}
          {filaEnCero(d)
            ? 'recalcular — está en ₡0'
            : nuevas
              ? `traer ${formatHoras(nuevas.horas)} h`
              : 'recalcular salario'}
        </button>
      ) : null

    if (!nota && !boton) return null

    return (
      <>
        {nota}
        {boton}
      </>
    )
  }

  /** Toggle de pago. Lo rinden tarjetas y tabla. */
  function EstadoPago({ detalle: d }: { detalle: DetalleNominaItem }) {
    if (d.liquidacionQueLaPaga !== null) {
      return <Badge tone="blue">En liquidación n.° {d.liquidacionQueLaPaga}</Badge>
    }
    if (!canWrite) {
      return (
        <Badge tone={d.pagado ? 'emerald' : 'slate'}>{d.pagado ? 'Pagado' : 'Pendiente'}</Badge>
      )
    }
    return (
      <button
        type="button"
        onClick={() => setConfirmandoPago(d)}
        disabled={pagandoId === d.id}
        className={`${TOQUE_AMPLIADO} inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold outline-none ring-1 ring-inset transition active:scale-95 motion-reduce:active:scale-100 focus-visible:ring-2 focus-visible:ring-brand-500/60 disabled:cursor-not-allowed disabled:opacity-60 ${
          d.pagado
            ? 'bg-emerald-50 text-emerald-700 ring-emerald-200 hover:bg-emerald-100'
            : 'bg-slate-50 text-slate-600 ring-slate-200 hover:bg-slate-100'
        }`}
      >
        {pagandoId === d.id ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <span className="h-1.5 w-1.5 rounded-full bg-current" />
        )}
        {d.pagado ? 'Pagado' : 'Pendiente'}
      </button>
    )
  }

  /** Lugar vacío del mismo tamaño que un botón de icono: mantiene las columnas. */
  function HuecoAccion() {
    return (
      <span aria-hidden="true" className={cn(ICON_CONTROL_BASE, 'invisible')}>
        <span className="h-3.5 w-3.5" />
      </span>
    )
  }

  /**
   * Comprobante (ver e imprimir), editar ingresos y registrar incapacidad.
   *
   * El comprobante estaba pegado al estado "Pagado", así que esa columna
   * cambiaba de ancho según la fila y los botones quedaban amontonados.
   * Ahora las tres acciones van juntas, siempre en el mismo orden y lugar:
   * la que no aplica a una fila deja su hueco para que no se corran las demás.
   */
  function AccionesDetalle({ detalle: d }: { detalle: DetalleNominaItem }) {
    const conComprobante = d.pagado && d.liquidacionQueLaPaga === null
    const editable = puedeEditar && !d.pagado && d.liquidacionQueLaPaga === null
    return (
      <>
        {conComprobante ? (
          <Link
            href={`/comprobante/${periodo.id}/${d.id}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Ver comprobante de pago"
            title="Ver e imprimir comprobante de pago"
            className={cn(ICON_CONTROL_BASE, ICON_CONTROL_TONES.blue, 'shrink-0')}
          >
            <Receipt className="h-3.5 w-3.5" />
          </Link>
        ) : (
          <HuecoAccion />
        )}
        {canWrite &&
          (editable ? (
            <IconButton
              onClick={() => confirmLeave(() => setEditandoId(editandoId === d.id ? null : d.id))}
              aria-label={editandoId === d.id ? 'Cerrar edición' : 'Editar ingresos'}
              title={editandoId === d.id ? 'Cerrar edición' : 'Editar ingresos'}
              tone="blue"
            >
              {editandoId === d.id ? (
                <X className="h-3.5 w-3.5" />
              ) : (
                <Pencil className="h-3.5 w-3.5" />
              )}
            </IconButton>
          ) : (
            <HuecoAccion />
          ))}
        {canWrite && (
          <IconButton
            onClick={() =>
              confirmLeave(() =>
                setRegistrandoIncapacidadId(registrandoIncapacidadId === d.id ? null : d.id)
              )
            }
            aria-label={
              registrandoIncapacidadId === d.id
                ? 'Cerrar registro de incapacidad'
                : 'Registrar incapacidad'
            }
            title={
              registrandoIncapacidadId === d.id
                ? 'Cerrar registro de incapacidad'
                : 'Registrar incapacidad'
            }
            tone="rose"
          >
            {registrandoIncapacidadId === d.id ? (
              <X className="h-3.5 w-3.5" />
            ) : (
              <Stethoscope className="h-3.5 w-3.5" />
            )}
          </IconButton>
        )}
        {hayFilasVacias &&
          (filaVacia(d) ? (
            <IconButton
              onClick={() => setQuitando(d)}
              disabled={quitandoId === d.id}
              aria-label="Quitar de la planilla"
              title="Esta fila no tiene nada que pagar (₡0, sin horas). Quitala para poder cerrar el periodo."
              tone="rose"
            >
              {quitandoId === d.id ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
            </IconButton>
          ) : (
            <HuecoAccion />
          ))}
      </>
    )
  }

  // Si la vista no es todo el periodo (sucursales que la cuenta no ve, otra
  // marca, o el filtro de sucursal), los totales lo dicen.
  const deLaVista =
    nombreSucursalActiva !== null
      ? ` (${nombreSucursalActiva})`
      : periodo.filasOcultas > 0
        ? ' (de tus sucursales)'
        : ''
  const resumen = [
    {
      key: 'empleados',
      icon: Users,
      label: `Empleados en planilla${deLaVista}`,
      value: String(detallesVista.length),
      tone: 'bg-brand-50 text-brand-600',
    },
    {
      key: 'bruto',
      icon: Banknote,
      label: `Salario bruto total${deLaVista}`,
      value: formatCRC(totalBruto),
      tone: 'bg-slate-100 text-slate-600',
    },
    {
      key: 'neto',
      icon: CalendarDays,
      label: `Neto a pagar${deLaVista}`,
      value: formatCRC(totalNeto),
      tone: 'bg-emerald-50 text-emerald-600',
    },
  ]

  return (
    <div className="@container space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
              {periodoLabel(periodo.mes, periodo.anio, periodo.quincena)}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {periodo.sucursalNombre} · {formatDate(periodo.fechaInicio)} —{' '}
              {formatDate(periodo.fechaFin)}
            </p>
          </div>
          <Badge
            tone={estadoBadgeTone(estadoVisible(periodo.estado, periodo.atrasado))}
            className="px-2.5 py-1 text-xs"
          >
            {estadoLabel(estadoVisible(periodo.estado, periodo.atrasado))}
          </Badge>
        </div>

        {periodo.fechaPago && (
          <p className="mt-3 text-xs text-slate-500">
            Fecha de pago: <span className="font-semibold">{formatDate(periodo.fechaPago)}</span>
          </p>
        )}
        {periodo.observaciones && (
          <TextoPlegable className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600">
            {periodo.observaciones}
          </TextoPlegable>
        )}
      </div>

      {periodo.filasOcultas > 0 && (
        <AvisoDesplegable
          tono="blue"
          titulo={`Este periodo tiene ${periodo.filasOcultas} fila(s) más que no se muestran acá`}
        >
          <p className="text-xs leading-relaxed text-blue-800">
            Son de sucursales que tu usuario no tiene asignadas, o de otra marca que la elegida en
            el selector. Los empleados, los avisos y los totales de esta pantalla son solo de lo que
            ves. El periodo pasa a «pagado» cuando están pagadas todas sus filas, también esas.
          </p>
        </AvisoDesplegable>
      )}

      {puedeEditar &&
        periodo.porEmpresa &&
        periodo.detalles.length > 0 &&
        periodo.empleadosFaltantes && (
          <AvisoDesplegable
            tono="amber"
            titulo={
              periodo.empleadosFaltantes.total === 1
                ? 'Falta 1 empleado activo en este periodo'
                : `Faltan ${periodo.empleadosFaltantes.total} empleados activos en este periodo`
            }
          >
            <p className="text-xs leading-relaxed text-amber-800">
              {nombresQueFaltan(periodo.empleadosFaltantes)}. Con contrato activo en las sucursales
              que ves, pero sin fila en esta planilla. «Agregar empleados que falten» los trae con
              las horas de la asistencia y no toca a los que ya están.
            </p>
            <button
              type="button"
              onClick={handleCargarEmpleados}
              disabled={cargandoEmpleados}
              className="pointer-coarse:min-h-11 mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900 outline-none transition hover:underline disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-brand-500/60"
            >
              {cargandoEmpleados ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Users className="h-3.5 w-3.5" />
              )}
              Agregar empleados que falten
            </button>
          </AvisoDesplegable>
        )}

      {variasSucursales && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-slate-900">Por sucursal</p>
            <SelectMenu
              ariaLabel="Filtrar por sucursal"
              value={sucursalActiva === null ? 'todas' : String(sucursalActiva)}
              onChange={(valor) => setSucursalFiltro(valor === 'todas' ? null : Number(valor))}
              className="min-w-0 basis-56"
              options={[
                { value: 'todas', label: 'Todas las sucursales' },
                ...sucursalesDelPeriodo.map((s) => ({ value: String(s.id), label: s.nombre })),
              ]}
            />
          </div>
          <ul className="mt-3 divide-y divide-slate-100 text-xs">
            {subtotalesPorSucursal.map((s) => (
              <li
                key={s.id}
                className="flex flex-wrap items-baseline justify-between gap-x-4 py-1.5"
              >
                <span className="font-semibold text-slate-800">{s.nombre}</span>
                <span className="tabular-nums text-slate-600">
                  {s.empleados} empleado(s) · {s.pagados} pagado(s) ·{' '}
                  <span className="font-semibold text-slate-900">{formatCRC(s.totalAPagar)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {noPagados.length > 0 && (
        <AvisoDesplegable
          tono="amber"
          titulo={`${noPagados.length} pago(s) no se pudieron registrar con «Pagar a todos»`}
        >
          <ul className="space-y-1 text-xs text-amber-900">
            {noPagados.map((n) => (
              <li key={n.nombre}>
                <span className="font-semibold">{n.nombre}</span>{' '}
                <span className="text-amber-700">— {n.motivo}</span>
              </li>
            ))}
          </ul>
        </AvisoDesplegable>
      )}

      {enLiquidacion.length > 0 && (
        <AvisoDesplegable
          tono="blue"
          titulo={`${enLiquidacion.length} fila(s) se pagan en una liquidación`}
        >
          <p className="text-xs leading-relaxed text-blue-800">
            {enLiquidacion.map((d) => d.empleadoNombre).join(', ')}: su salario de esta quincena va
            en la liquidación como salario pendiente. No se pagan por esta planilla, no suman a los
            totales y no impiden cerrar el periodo.
          </p>
        </AvisoDesplegable>
      )}

      {conMarcasIncompletas.length > 0 && (
        <AvisoDesplegable
          tono="amber"
          titulo={`${conMarcasIncompletas.length} empleado(s) con marcas de asistencia incompletas`}
        >
          <p className="text-xs leading-relaxed text-amber-800">
            Sus horas calculadas están cortas, así que el pago está bloqueado hasta corregir las
            marcas en Asistencia.
          </p>
          <ul className="mt-2 space-y-1 text-xs text-amber-900">
            {conMarcasIncompletas.map((d) => (
              <li key={d.id}>
                <span className="font-semibold">{d.empleadoNombre}</span>{' '}
                <span className="text-amber-700">
                  —{' '}
                  {d.diasPorRevisar
                    .filter((r) => PROBLEMAS_QUE_BLOQUEAN.has(r.problema as ProblemaDia))
                    .map((r) => formatDate(r.fecha))
                    .join(', ')}
                </span>
              </li>
            ))}
          </ul>
        </AvisoDesplegable>
      )}

      {conDiasSinHorario.length > 0 && (
        <AvisoDesplegable
          tono="sky"
          titulo={`${conDiasSinHorario.length} empleado(s) con días para revisar`}
        >
          <p className="text-xs leading-relaxed text-sky-800">
            Marcas en días sin horario, en feriados, en días libres o con ausencia, y días pagados
            sin horario programado. Ninguno bloquea el pago, pero algunos pueden significar plata
            que falta pagar (un feriado trabajado se paga doble). Cada línea dice qué hacer.
          </p>
          <ul className="mt-2 space-y-1 text-xs text-sky-900">
            {conDiasSinHorario.map(({ detalle, dias }) => (
              <li key={detalle.id}>
                <span className="font-semibold">{detalle.empleadoNombre}</span>
                <ul className="ml-3 mt-0.5 space-y-0.5 text-sky-700">
                  {dias.map((r) => (
                    <li key={`${r.fecha}-${r.problema}`}>
                      {formatDate(r.fecha)} — {MENSAJE_PROBLEMA[r.problema as ProblemaDia]}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </AvisoDesplegable>
      )}

      {conMarcasDesactualizadas.length > 0 && (
        <AvisoDesplegable
          tono="rose"
          titulo={`${conMarcasDesactualizadas.length} empleado(s) con la planilla desactualizada`}
        >
          <p className="text-xs leading-relaxed text-rose-800">
            Sus marcas de asistencia cambiaron después de armar la planilla, así que el monto
            calculado ya no corresponde y el pago está bloqueado. Usá el botón{' '}
            <span className="font-semibold">traer … h</span> que aparece junto a las horas de cada
            uno, o corregilas a mano en el detalle. También podés descargar de nuevo la plantilla y
            subirla; volver a subir el MISMO archivo no sirve, trae las horas viejas.
          </p>
          <ul className="mt-2 space-y-1 text-xs text-rose-900">
            {conMarcasDesactualizadas.map((d) => (
              <li key={d.id}>
                <span className="font-semibold">{d.empleadoNombre}</span>{' '}
                <span className="text-rose-700">— {diferenciaHoras(d)}</span>
              </li>
            ))}
          </ul>
        </AvisoDesplegable>
      )}

      {conFilasEnCero.length > 0 && (
        <AvisoDesplegable
          tono="rose"
          titulo={`${conFilasEnCero.length} empleado(s) con horas trabajadas y ₡0 a pagar`}
        >
          <p className="text-xs leading-relaxed text-rose-800">
            Su fila tiene las horas pero no tiene el salario: quedó a medias. La planilla guarda
            montos, no fórmulas, así que la fila no se arregla sola.{' '}
            {puedeEditar ? (
              <>
                Usá <span className="font-semibold">Recalcular desde asistencia</span>, arriba de la
                tabla. Si después sigue en ₡0, es que a esa persona le falta el salario base en su
                contrato (Historial Laboral).
              </>
            ) : (
              <>
                Hay que recalcularla con el periodo en borrador y con permiso de escritura sobre
                nómina.
              </>
            )}
          </p>
          <ul className="mt-2 space-y-1 text-xs text-rose-900">
            {conFilasEnCero.map((d) => (
              <li key={d.id}>
                <span className="font-semibold">{d.empleadoNombre}</span>{' '}
                <span className="text-rose-700">
                  — {formatHoras(d.horasTrabajadas)} h
                  {d.horasExtra > 0 ? ` y ${formatHoras(d.horasExtra)} h extra` : ''}, ₡0
                </span>
              </li>
            ))}
          </ul>
        </AvisoDesplegable>
      )}

      {conBaseDesactualizado.length > 0 && (
        <AvisoDesplegable
          tono="rose"
          titulo={`${conBaseDesactualizado.length} empleado(s) con el salario desactualizado`}
        >
          <p className="text-xs leading-relaxed text-rose-800">
            Su fila se armó con una regla de pago anterior: el salario base ahora es base ÷ 30 por
            día de la quincena, y la diferencia hasta el salario real se paga como ajuste
            automático, los dos según el cumplimiento del horario. El pago está bloqueado hasta
            recalcularla.{' '}
            {puedeEditar ? (
              <>
                Usá <span className="font-semibold">Recalcular desde asistencia</span>, arriba de la
                tabla, o el botón <span className="font-semibold">recalcular salario</span> de cada
                fila. Un base editado a mano se conserva; el ajuste siempre se recalcula.
              </>
            ) : (
              <>
                Hay que recalcularlo con el periodo en borrador y con permiso de escritura sobre
                nómina.
              </>
            )}
          </p>
          <ul className="mt-2 space-y-1 text-xs text-rose-900">
            {conBaseDesactualizado.map((d) => (
              <li key={d.id}>
                <span className="font-semibold">{d.empleadoNombre}</span>{' '}
                <span className="text-rose-700">
                  — base {formatCRC(d.baseEsperado ?? 0)} + ajuste{' '}
                  {formatCRC(d.ajusteEsperado ?? 0)}
                </span>
              </li>
            ))}
          </ul>
        </AvisoDesplegable>
      )}

      <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-3">
        {resumen.map(({ key, icon: Icon, label, value, tone }) => (
          <div
            key={key}
            className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,.04)]"
          >
            <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tone}`}>
              <Icon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-medium text-slate-500">{label}</p>
              <p className="truncate text-sm font-bold text-slate-900">{value}</p>
            </div>
          </div>
        ))}
      </div>

      {periodo.detalles.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-semibold text-slate-700">Planilla vacía</p>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Crear el periodo no trae a nadie: hay que cargar los empleados
            {periodo.porEmpresa ? ' de las sucursales que ves' : ' de la sucursal'}. Con el botón se
            traen con las horas que dicen las marcas del kiosco; también podés descargar la
            plantilla de Excel, revisarla y subirla.
          </p>
          {puedeEditar && (
            <button
              type="button"
              onClick={handleCargarEmpleados}
              disabled={cargandoEmpleados}
              className="mt-4 inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white outline-none transition hover:bg-brand-700 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-brand-500/60"
            >
              {cargandoEmpleados ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Users className="h-4 w-4" />
              )}
              Cargar empleados desde asistencia
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl @3xl:border @3xl:border-slate-200 @3xl:bg-white @3xl:shadow-[0_1px_2px_rgba(15,23,42,.04)]">
          {/*
            Para los que entraron a la sucursal después de armada la planilla:
            los agrega sin tocar a nadie que ya esté.
          */}
          {puedeEditar && (
            <div className="flex flex-wrap justify-end gap-x-4 gap-y-2 px-3 pt-3 @3xl:px-4 @3xl:pt-4">
              {/*
                Rehace la cuenta de todas las filas. Hace falta porque los
                montos quedan escritos en la fila: arreglar el cálculo en el
                código no mueve una planilla ya armada.
              */}
              <button
                type="button"
                onClick={handleRecalcularTodo}
                disabled={recalculandoTodo}
                title="Vuelve a calcular todas las filas con las horas de la asistencia y el salario del contrato. No toca las filas ya pagadas ni las horas corregidas a mano."
                className="pointer-coarse:min-h-11 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-600 outline-none transition hover:text-brand-700 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-brand-500/60"
              >
                {recalculandoTodo ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Recalcular desde asistencia
              </button>
              {pendientesDePago.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConfirmandoPagarTodos(true)}
                  disabled={pagandoTodos}
                  title="Marca el pago de todos los que faltan en esta vista. Cada fila pasa por las mismas revisiones que su botón de pagar."
                  className="pointer-coarse:min-h-11 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-600 outline-none transition hover:text-brand-700 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-brand-500/60"
                >
                  {pagandoTodos ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Banknote className="h-3.5 w-3.5" />
                  )}
                  Pagar a todos
                </button>
              )}
              <button
                type="button"
                onClick={handleCargarEmpleados}
                disabled={cargandoEmpleados}
                title={
                  periodo.porEmpresa
                    ? 'Agrega a los empleados activos de las sucursales que ves que falten, con las horas de la asistencia. No toca a los que ya están.'
                    : 'Agrega a los empleados activos de la sucursal que falten, con las horas de la asistencia. No toca a los que ya están.'
                }
                className="pointer-coarse:min-h-11 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-600 outline-none transition hover:text-brand-700 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-brand-500/60"
              >
                {cargandoEmpleados ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Users className="h-3.5 w-3.5" />
                )}
                Agregar empleados que falten
              </button>
            </div>
          )}
          {/*
            Movil: tarjeta por empleado. Son nueve columnas de montos; en
            375px el scroll horizontal dejaba al usuario adivinando cual
            cifra estaba mirando. El neto va aparte y en grande porque es el
            numero que se viene a buscar — los demas son su desglose.
          */}
          <ul className="space-y-3 p-3 @3xl:hidden">
            {paginatedItems.map((d, i) => (
              <li
                key={d.id}
                style={{ animationDelay: `${Math.min(i, 6) * 40}ms` }}
                className="animate-fade-in space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-slate-300"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-slate-900">
                      {d.empleadoNombre}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">{textoCuenta(d)}</p>
                    {periodo.porEmpresa && d.sucursalNombre && (
                      <p className="mt-0.5 text-[11px] text-slate-500">{d.sucursalNombre}</p>
                    )}
                  </div>
                  <EstadoPago detalle={d} />
                </div>

                <div className="flex items-baseline justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2">
                  <span className={META_LABEL}>Total a pagar</span>
                  <span className="text-base font-bold tabular-nums text-slate-900">
                    {formatCRC(d.totalAPagar)}
                  </span>
                </div>

                {(d.horasOrigen === 'ajustadas' ||
                  d.marcasCambiaron ||
                  horasNuevas(d) ||
                  filaEnCero(d)) && (
                  <div className="text-right">
                    <NotaHoras detalle={d} />
                  </div>
                )}

                <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                  {[
                    {
                      label: 'Horas',
                      valor:
                        d.horasExtra > 0
                          ? `${formatHoras(d.horasTrabajadas)} h (+${formatHoras(d.horasExtra)} extra)`
                          : `${formatHoras(d.horasTrabajadas)} h`,
                    },
                    { label: 'Valor hora', valor: formatCRC(d.salarioPorHora) },
                    { label: 'Bruto', valor: formatCRC(d.salarioBruto) },
                    {
                      label: 'Deducc. %',
                      valor: formatCRC(d.deduccionPorcentual),
                    },
                    {
                      label: 'Deducc. manual',
                      valor: formatCRC(d.deduccionManual),
                    },
                    {
                      label: 'Pagos no salariales',
                      valor: d.totalNoSalarial > 0 ? formatCRC(d.totalNoSalarial) : '—',
                    },
                    { label: 'Salario neto', valor: formatCRC(d.salarioNeto) },
                    {
                      label: 'Cargas patronales',
                      valor: formatCRC(d.cargasPatronales),
                    },
                    {
                      label: 'Incapacidad',
                      valor: d.incapacidad ? formatCRC(d.incapacidad.monto) : '—',
                    },
                  ].map(({ label, valor }) => (
                    <div key={label} className="min-w-0">
                      <dt className={META_LABEL}>{label}</dt>
                      <dd className="mt-0.5 text-xs tabular-nums text-slate-600">{valor}</dd>
                    </div>
                  ))}
                </dl>

                {(canWrite || (d.pagado && d.liquidacionQueLaPaga === null)) && (
                  // gap-2: con el area tocable en 44px, gap-1 los deja pegados.
                  <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
                    <AccionesDetalle detalle={d} />
                  </div>
                )}

                {puedeEditar && !d.pagado && editandoId === d.id && (
                  <div className="rounded-xl bg-slate-50/60 p-3">
                    <div className="mb-3 flex items-center gap-2">
                      <Pencil className="h-3.5 w-3.5 text-brand-600" />
                      <p className="text-xs font-bold text-slate-800">Editar ingresos</p>
                    </div>
                    <DetalleEditForm
                      detalle={d}
                      conceptosManuales={conceptosManuales}
                      onCancel={() => setEditandoId(null)}
                      onSuccess={() => {
                        setEditandoId(null)
                        router.refresh()
                      }}
                    />
                  </div>
                )}

                {canWrite && registrandoIncapacidadId === d.id && (
                  <div className="rounded-xl bg-slate-50/60 p-3">
                    <RegistrarIncapacidadForm
                      historialLaboralId={d.historialLaboralId}
                      empleadoNombre={d.empleadoNombre}
                      onCancel={() => setRegistrandoIncapacidadId(null)}
                      onSuccess={() => setRegistrandoIncapacidadId(null)}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>

          <div className={TABLE_DESKTOP_WRAP}>
            <table className="w-full min-w-[60rem] text-left text-sm [&>thead>tr>th]:px-2 [&>tbody>tr>td:not([colspan])]:px-2 [&>tfoot>tr>td]:px-2">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-400">
                  <th className={`${TABLE_TH} min-w-[9rem]`}>Empleado</th>
                  {periodo.porEmpresa && <th className={TABLE_TH}>Sucursal</th>}
                  <th
                    className={TABLE_TH_RIGHT}
                    title="Horas de la quincena según las marcas de asistencia, y las que pasan de la jornada programada"
                  >
                    Horas
                  </th>
                  <th className={TABLE_TH_RIGHT}>Salario bruto</th>
                  <th className={TABLE_TH_RIGHT} title="% del salario bruto, ej. CCSS obrera">
                    Deducc. % (bruto)
                  </th>
                  <th
                    className={TABLE_TH_RIGHT}
                    title="Monto fijo decidido por el patrono, ej. préstamo"
                  >
                    Deducc. manual (neto)
                  </th>
                  <th
                    className={TABLE_TH_RIGHT}
                    title="Lo que paga la empresa encima del salario (CCSS patronal). No se le rebaja a nadie ni cambia el neto: es el costo de la planilla"
                  >
                    Cargas patronales
                  </th>
                  <th
                    className={TABLE_TH_RIGHT}
                    title="Bruto − deducciones + pagos que no son salario (viáticos, aguinaldo). No cotizan, por eso van al final"
                  >
                    Salario neto
                  </th>
                  <th
                    className={TABLE_TH_RIGHT}
                    title="Salario neto + lo que la empresa paga de incapacidad. Es el monto que imprime el comprobante"
                  >
                    Total a pagar
                  </th>
                  <th className={TABLE_TH}>Pago</th>
                  <th className={TABLE_TH_RIGHT}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {paginatedItems.map((d) => (
                  <Fragment key={d.id}>
                    <tr className="border-b border-slate-50 last:border-0">
                      <td className="px-3 py-2">
                        <p className="font-semibold text-slate-900">{d.empleadoNombre}</p>
                        <p className="mt-0.5 text-[11px] font-normal text-slate-400">
                          {textoCuenta(d)}
                        </p>
                      </td>
                      {periodo.porEmpresa && (
                        <td className="px-3 py-2 text-xs text-slate-600">
                          {d.sucursalNombre ?? '—'}
                        </td>
                      )}
                      <td
                        className="px-3 py-2 text-right text-slate-600"
                        title={`Valor de la hora: ${formatCRC(d.salarioPorHora)}`}
                      >
                        <span className="tabular-nums">{formatHoras(d.horasTrabajadas)} h</span>
                        {d.horasExtra > 0 && (
                          <span className="mt-0.5 block text-[11px] font-semibold text-amber-600">
                            +{formatHoras(d.horasExtra)} h extra
                          </span>
                        )}
                        <NotaHoras detalle={d} />
                        {d.dias.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setViendoHorasId(viendoHorasId === d.id ? null : d.id)}
                            className="mt-0.5 block w-full text-right text-[11px] font-semibold text-brand-600 outline-none transition hover:text-brand-700 focus-visible:ring-2 focus-visible:ring-brand-500/60"
                          >
                            {viendoHorasId === d.id ? 'ocultar días' : 'ver días'}
                          </button>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">
                        {formatCRC(d.salarioBruto)}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">
                        {formatCRC(d.deduccionPorcentual)}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">
                        {formatCRC(d.deduccionManual)}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">
                        {formatCRC(d.cargasPatronales)}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">
                        <span className="tabular-nums">{formatCRC(d.salarioNeto)}</span>
                        {d.totalNoSalarial > 0 && (
                          <span className="mt-0.5 block text-[11px] text-slate-400">
                            incl. {formatCRC(d.totalNoSalarial)} que no es salario (viáticos,
                            aguinaldo)
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold text-slate-900">
                        <span className="tabular-nums">{formatCRC(d.totalAPagar)}</span>
                        {d.incapacidad && d.incapacidad.monto > 0 && (
                          <span
                            className="mt-0.5 block text-[11px] font-normal text-slate-400"
                            title={`${d.incapacidad.diasEmpleador}d patrono / ${d.incapacidad.diasCcss}d CCSS`}
                          >
                            incl. {formatCRC(d.incapacidad.monto)} de incapacidad
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <EstadoPago detalle={d} />
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center justify-end gap-2">
                          <AccionesDetalle detalle={d} />
                        </div>
                      </td>
                    </tr>
                    {viendoHorasId === d.id && (
                      <tr className="border-b border-slate-100 bg-slate-50/60">
                        <td colSpan={columnasTabla} className="px-4 py-4">
                          <DesgloseHoras detalle={d} />
                        </td>
                      </tr>
                    )}
                    {puedeEditar && !d.pagado && editandoId === d.id && (
                      <tr className="border-b border-slate-100 bg-slate-50/60">
                        <td colSpan={columnasTabla} className="px-4 py-4">
                          <div className="mb-3 flex items-center gap-2">
                            <Pencil className="h-3.5 w-3.5 text-brand-600" />
                            <p className="text-xs font-bold text-slate-800">
                              Editar ingresos de {d.empleadoNombre}
                            </p>
                          </div>
                          <DetalleEditForm
                            detalle={d}
                            conceptosManuales={conceptosManuales}
                            onCancel={() => setEditandoId(null)}
                            onSuccess={() => {
                              setEditandoId(null)
                              router.refresh()
                            }}
                          />
                        </td>
                      </tr>
                    )}
                    {canWrite && registrandoIncapacidadId === d.id && (
                      <tr className="border-b border-slate-100 bg-slate-50/60">
                        <td colSpan={columnasTabla} className="px-4 py-4">
                          <RegistrarIncapacidadForm
                            historialLaboralId={d.historialLaboralId}
                            empleadoNombre={d.empleadoNombre}
                            onCancel={() => setRegistrandoIncapacidadId(null)}
                            onSuccess={() => setRegistrandoIncapacidadId(null)}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-100 bg-slate-50/60 text-sm font-bold text-slate-900">
                  <td className="px-3 py-2">Totales</td>
                  {periodo.porEmpresa && <td className="px-3 py-2" />}
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatHoras(totalHoras)} h
                    {totalHorasExtra > 0 && (
                      <span className="mt-0.5 block text-[11px] text-amber-600">
                        +{formatHoras(totalHorasExtra)} h
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">{formatCRC(totalBruto)}</td>
                  <td className="px-3 py-2 text-right">{formatCRC(totalDeduccionPorcentual)}</td>
                  <td className="px-3 py-2 text-right">{formatCRC(totalDeduccionManual)}</td>
                  <td className="px-3 py-2 text-right">{formatCRC(totalCargasPatronales)}</td>
                  <td className="px-3 py-2 text-right">
                    <span className="tabular-nums">{formatCRC(totalNeto)}</span>
                    {totalNoSalarial > 0 && (
                      <span className="mt-0.5 block text-[11px] font-normal text-slate-400">
                        incl. {formatCRC(totalNoSalarial)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <span className="tabular-nums">{formatCRC(totalAPagar)}</span>
                    {totalIncapacidad > 0 && (
                      <span className="mt-0.5 block text-[11px] font-normal text-slate-400">
                        incl. {formatCRC(totalIncapacidad)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2" />
                  <td className="px-3 py-2" />
                </tr>
              </tfoot>
            </table>
          </div>
          <Pagination
            page={page}
            totalPages={totalPages}
            onPrevious={goToPreviousPage}
            onNext={goToNextPage}
          />
        </div>
      )}

      {quitando && (
        <ConfirmDialog
          title={`Quitar a ${quitando.empleadoNombre} de la planilla`}
          message="Esta fila está en ₡0: no tiene horas, ni horas extra, ni incapacidad, así que no hay nada que pagarle en esta quincena. Al quitarla, el periodo se cierra solo si los demás ya están pagados. Si después aparecen marcas, se puede volver a cargar con «Cargar empleados desde asistencia»."
          confirmLabel="Quitar"
          onCancel={() => setQuitando(null)}
          onConfirm={() => void handleQuitarFila(quitando)}
        />
      )}

      {confirmandoPago && (
        <ConfirmDialog
          title={
            confirmandoPago.pagado
              ? `¿Volver a editar el pago de ${confirmandoPago.empleadoNombre}?`
              : `¿Querés pagarle a ${confirmandoPago.empleadoNombre}?`
          }
          message={mensajeConfirmacionPago(confirmandoPago, correoConfigurado)}
          confirmLabel={confirmandoPago.pagado ? 'Desmarcar pago' : 'Sí, pagar'}
          tone={confirmandoPago.pagado ? 'danger' : 'primary'}
          onCancel={() => setConfirmandoPago(null)}
          onConfirm={() => void handleTogglePagado(confirmandoPago)}
        />
      )}

      {confirmandoPagarTodos && (
        <ConfirmDialog
          title={`¿Querés pagarle a los ${pendientesDePago.length} empleado(s) que faltan?`}
          message={`${
            pendientesDePago.every((d) => d.totalAPagar === 0)
              ? 'Todas estas filas están en ₡0: solo se pagan las que tengan el ₡0 justificado (incapacidad, ausencia sin goce, no vino ningún día) y las demás quedan sin pagar. Si falta el salario en algún contrato, corregilo y usá "Recalcular desde asistencia" antes. Se intentará pagar a'
              : `Se registrará el pago de ${formatCRC(
                  pendientesDePago.reduce((sum, d) => sum + d.totalAPagar, 0)
                )} a`
          } ${pendientesDePago.length} empleado(s)${
            nombreSucursalActiva ? ` de ${nombreSucursalActiva}` : ''
          }, uno por uno y con las mismas revisiones que el botón de cada fila. Los que tengan algo por corregir (marcas incompletas, horas desactualizadas, fila en ₡0 sin justificar) quedan sin pagar y se listan al terminar. ${
            correoConfigurado
              ? 'A cada uno se le envía su comprobante por correo, si tiene uno registrado.'
              : 'El envío de comprobantes por correo no está configurado: habrá que entregarlos impresos.'
          }`}
          confirmLabel="Sí, pagar a todos"
          onCancel={() => setConfirmandoPagarTodos(false)}
          onConfirm={() => void handlePagarTodos()}
        />
      )}

      {confirmandoHoras && (
        <ConfirmDialog
          title={`Reemplazar las horas de ${confirmandoHoras.detalle.empleadoNombre}`}
          message={confirmandoHoras.mensaje}
          confirmLabel="Usar las de asistencia"
          onCancel={() => setConfirmandoHoras(null)}
          onConfirm={() => handleRefrescarHoras(confirmandoHoras.detalle, true)}
        />
      )}
    </div>
  )
}
