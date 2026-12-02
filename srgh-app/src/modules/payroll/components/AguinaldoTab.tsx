'use client'

import { TextoPlegable } from '@/components/ui/TextoPlegable'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertTriangle, FileText, Gift, Loader2, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import type { AguinaldoItem } from '@/modules/payroll/types'
import {
  formatCRC,
  formatDate,
  formatFechaHora,
  nombreAguinaldo,
  rangoAguinaldo,
} from '@/modules/payroll/lib/format'
import { pagarAguinaldo } from '@/modules/payroll/actions/pagarAguinaldo'
import { anularPagoExtraordinario } from '@/modules/payroll/actions/anularPagoExtraordinario'
import { AnularPagoModal } from './AnularPagoModal'
import { reenviarComprobanteExtraordinario } from '@/modules/payroll/actions/reenviarComprobante'
import {
  avisarCorreoComprobante,
  mensajeConfirmarPago,
} from '@/modules/payroll/lib/avisoCorreoComprobante'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import {
  META_LABEL,
  TABLE_HEAD,
  TABLE_TD,
  TABLE_TD_NUM,
  TABLE_TD_STRONG,
  TABLE_TH,
} from '@/components/ui/styles'
import { Badge, type BadgeTone } from '@/components/ui/Badge'
import { EmptyState } from '@/components/ui/EmptyState'

interface AguinaldoTabProps {
  anio: number
  /** Año del ciclo en curso: la pestaña deja ver ese y el anterior. */
  anioActual: number
  items: AguinaldoItem[]
  canWrite: boolean
  /** El ciclo ya cerró (hoy es 1 de diciembre de `anio` o después). */
  cicloCerrado: boolean
  /** Sin permiso de ausencias el monto no ve la maternidad: no se deja pagar. */
  puedeLeerAusencias: boolean
  /**
   * Aguinaldos del año anterior que siguen sin pagar. Solo se manda cuando se
   * mira el año en curso: en enero la pestaña abre el aguinaldo nuevo (todo
   * en ₡0) y los atrasados quedaban escondidos en el otro botón.
   */
  pendientesAnterior?: { anio: number; cantidad: number; monto: number } | null
  /**
   * Si el envío de comprobantes por correo está configurado (SMTP). Solo
   * cambia el texto de la confirmación del pago: el envío lo decide el servidor.
   */
  correoConfigurado?: boolean
}

type Estado = { label: string; tone: BadgeTone }

function estadoDe(item: AguinaldoItem, cicloCerrado: boolean): Estado {
  if (item.pagado) return { label: 'Pagado', tone: 'emerald' }
  if (!item.elegible) return { label: 'No le corresponde', tone: 'slate' }
  if (!cicloCerrado) return { label: 'En curso', tone: 'blue' }
  return { label: 'Pendiente', tone: 'amber' }
}

/** Notas de la fila: de dónde sale el monto y qué falta para pagarlo. */
function notasDe(item: AguinaldoItem): string[] {
  const notas: string[] = []
  if (!item.elegible) {
    notas.push('Al 30 de noviembre no tenía un mes laborado continuo (mínimo de ley).')
  }
  if (item.maternidad > 0) {
    notas.push(`Incluye ${formatCRC(item.maternidad)} de licencia de maternidad.`)
  }
  if (item.fechaSalida) {
    notas.push(`Salió el ${formatDate(item.fechaSalida)}, después del cierre: se le debe completo.`)
  }
  if (!item.pagado && item.quincenasSinPagar.length > 0) {
    notas.push(`Sin pagar (no entran): ${item.quincenasSinPagar.join(', ')}.`)
  }
  if (item.ultimaAnulacion) {
    const a = item.ultimaAnulacion
    notas.push(
      `Un pago anterior se anuló el ${formatFechaHora(a.fecha)}${a.por ? ` (${a.por})` : ''}: ${a.motivo}`
    )
  }
  if (item.pagado && !item.pagoId) {
    notas.push(
      'Marcado pagado con el botón anterior, sin comprobante: el monto mostrado es el calculado, no uno registrado.'
    )
  }
  if (!item.pagado && item.ausenciasSinTipo > 0) {
    notas.push(
      `${item.ausenciasSinTipo} ausencia(s) sin tipo legible: revisalas en Ausencias antes de pagar.`
    )
  }
  if (!item.pagado && item.sucursalesOcultas) {
    notas.push(
      'Trabajó en una sucursal que tu usuario no ve: el monto sale de menos. Lo tiene que pagar alguien con acceso a esa sucursal.'
    )
  }
  return notas
}

function AccionAguinaldo({
  item,
  habilitado,
  puedeAnular,
  pagando,
  compacto,
  onPagar,
  onAnular,
}: {
  item: AguinaldoItem
  habilitado: boolean
  puedeAnular: boolean
  pagando: boolean
  compacto: boolean
  onPagar: (item: AguinaldoItem) => void
  onAnular: (item: AguinaldoItem) => void
}) {
  if (item.pagoId) {
    return (
      <span className="inline-flex items-center gap-3">
        <Link
          href={`/comprobante/extraordinario/${item.pagoId}`}
          className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-900 pointer-coarse:min-h-11"
        >
          <FileText className="h-3 w-3" /> Comprobante
        </Link>
        {puedeAnular && item.anulableHasta && (
          <button
            type="button"
            onClick={() => onAnular(item)}
            title={`Se puede anular hasta el ${formatFechaHora(item.anulableHasta)}`}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 outline-none pointer-coarse:min-h-11 transition hover:text-rose-900 focus-visible:ring-2 focus-visible:ring-rose-500/60"
          >
            <Undo2 className="h-3 w-3" /> Anular
          </button>
        )}
      </span>
    )
  }
  if (!habilitado) return null
  return (
    <button
      type="button"
      onClick={() => onPagar(item)}
      disabled={pagando}
      className={`inline-flex items-center gap-1 rounded-lg bg-emerald-600 text-[11px] font-semibold text-white shadow-sm outline-none transition hover:bg-emerald-700 focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:opacity-60 ${
        compacto ? 'px-2.5 py-1' : 'min-h-11 px-3'
      }`}
    >
      {pagando ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Pagar'}
    </button>
  )
}

/**
 * Aguinaldo del ciclo (1 de diciembre al 30 de noviembre) de cada persona a
 * la que se le debe. El monto se calcula de las quincenas pagadas; el botón
 * Pagar registra el pago con su propio comprobante, sin tocar la planilla.
 */
export function AguinaldoTab({
  anio,
  anioActual,
  items,
  canWrite,
  cicloCerrado,
  puedeLeerAusencias,
  pendientesAnterior = null,
  correoConfigurado = false,
}: AguinaldoTabProps) {
  const router = useRouter()
  const [pagandoId, setPagandoId] = useState<number | null>(null)

  function puedePagar(item: AguinaldoItem): boolean {
    return (
      canWrite &&
      puedeLeerAusencias &&
      cicloCerrado &&
      !item.pagado &&
      item.elegible &&
      item.monto > 0 &&
      item.quincenasSinPagar.length === 0 &&
      item.ausenciasSinTipo === 0 &&
      !item.sucursalesOcultas
    )
  }

  /** Aguinaldo a pagar: se confirma antes. */
  const [confirmando, setConfirmando] = useState<AguinaldoItem | null>(null)
  /** Pago a anular por error: pide el motivo antes. */
  const [anulando, setAnulando] = useState<AguinaldoItem | null>(null)
  const [enviandoAnulacion, setEnviandoAnulacion] = useState(false)

  async function anular(item: AguinaldoItem, motivo: string) {
    if (!item.pagoId) return
    setEnviandoAnulacion(true)
    const result = await anularPagoExtraordinario(item.pagoId, motivo)
    setEnviandoAnulacion(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setAnulando(null)
    toast.success(
      `Pago del aguinaldo de ${item.empleadoNombre} anulado. Quedó sin pagar: se puede volver a pagar.`
    )
    router.refresh()
  }

  function handlePagar(item: AguinaldoItem) {
    setConfirmando(item)
  }

  async function pagar(item: AguinaldoItem) {
    setConfirmando(null)
    setPagandoId(item.historialLaboralId)
    const result = await pagarAguinaldo(item.historialLaboralId, item.anio)
    setPagandoId(null)

    if (!result.ok) {
      toast.error(result.error)
      return
    }

    const pagoId = result.pagoId
    const prefijo = `Aguinaldo de ${item.empleadoNombre} pagado`
    const avisar = (correo: Parameters<typeof avisarCorreoComprobante>[2]) =>
      avisarCorreoComprobante(prefijo, item.empleadoNombre, correo, () => {
        void reenviarComprobanteExtraordinario(pagoId).then(avisar)
      })
    avisar(result.correo)
    router.refresh()
  }

  return (
    <div className="@container space-y-3">
      <div className="flex flex-wrap gap-1 text-[11px] font-semibold">
        {[anioActual, anioActual - 1].map((a) => (
          <Link
            key={a}
            href={
              a === anioActual
                ? '/payroll/aguinaldo-liquidacion'
                : `/payroll/aguinaldo-liquidacion?anio=${a}`
            }
            className={`pointer-coarse:min-h-11 inline-flex items-center rounded-lg px-2.5 py-1 transition ${
              a === anio
                ? 'bg-brand-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            {nombreAguinaldo(a)}{' '}
            <span className="font-normal opacity-80">· {rangoAguinaldo(a)}</span>
          </Link>
        ))}
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-brand-100 bg-brand-50 px-3 py-2 text-xs text-brand-800">
        <Gift className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <TextoPlegable className="flex-1">
          <span className="font-semibold">{nombreAguinaldo(anio)}</span>: cubre del 1 de diciembre
          de {anio - 1} al 30 de noviembre de {anio} y se paga desde el 1 de diciembre de {anio} (a
          más tardar el 20).{' '}
          {!cicloCerrado &&
            'Todavía se está acumulando: el monto crece con cada quincena que se paga. '}
          Monto: salario de cada quincena pagada ÷ 12. La licencia de maternidad cuenta como
          salario; las incapacidades no (son subsidio). Hace falta un mes laborado continuo al 30 de
          noviembre. El pago queda con su propio comprobante y no toca la planilla.
        </TextoPlegable>
      </div>

      {pendientesAnterior && pendientesAnterior.cantidad > 0 && (
        <div
          role="note"
          className="flex flex-wrap items-start gap-2 rounded-xl border-2 border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <TextoPlegable className="flex-1">
            Quedan <span className="font-semibold">{pendientesAnterior.cantidad}</span> empleado(s)
            con el {nombreAguinaldo(pendientesAnterior.anio).toLowerCase()} sin pagar (
            {formatCRC(pendientesAnterior.monto)}). Se debía pagar a más tardar el 20 de diciembre
            de {pendientesAnterior.anio}.
          </TextoPlegable>
          <Link
            href={`/payroll/aguinaldo-liquidacion?anio=${pendientesAnterior.anio}`}
            className="shrink-0 font-semibold text-amber-800 underline underline-offset-2 hover:text-amber-950"
          >
            Ver {nombreAguinaldo(pendientesAnterior.anio).toLowerCase()}
          </Link>
        </div>
      )}

      {!puedeLeerAusencias && (
        <TextoPlegable className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Tu usuario no puede leer Ausencias: los montos no incluyen licencias de maternidad y no se
          puede pagar. Pedile a un administrador el permiso AUSENCIAS_READ.
        </TextoPlegable>
      )}

      {items.length === 0 ? (
        <EmptyState
          icon={Gift}
          title={`No hay empleados con ${nombreAguinaldo(anio).toLowerCase()}.`}
        />
      ) : (
        <div className="overflow-hidden rounded-xl @3xl:border @3xl:border-slate-200 @3xl:bg-white @3xl:shadow-[0_1px_2px_rgba(15,23,42,.04)]">
          {/* Movil: tarjeta por empleado, con el monto destacado. */}
          <ul className="space-y-3 @3xl:hidden">
            {items.map((item, i) => {
              const estado = estadoDe(item, cicloCerrado)
              const notas = notasDe(item)
              return (
                <li
                  key={item.historialLaboralId}
                  style={{ animationDelay: `${Math.min(i, 6) * 40}ms` }}
                  className="animate-fade-in space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-slate-300"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-slate-800">
                        {item.empleadoNombre}
                      </p>
                      <p className="mt-0.5 text-[11px] tabular-nums text-slate-500">
                        {item.empleadoCedula}
                      </p>
                    </div>
                    <Badge tone={estado.tone} size="xs">
                      {estado.label}
                    </Badge>
                  </div>

                  <div className="flex items-baseline justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2">
                    <span className={META_LABEL}>{item.pagado ? 'Pagado' : 'Aguinaldo'}</span>
                    <span className="text-base font-bold tabular-nums text-slate-900">
                      {formatCRC(item.monto)}
                    </span>
                  </div>

                  {notas.length > 0 && (
                    <ul className="space-y-0.5 text-[11px] text-slate-500">
                      {notas.map((n) => (
                        <li key={n}>{n}</li>
                      ))}
                    </ul>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-slate-500">
                      Fecha de pago:{' '}
                      <span className="tabular-nums">{formatDate(item.fechaPago)}</span>
                    </p>
                    <AccionAguinaldo
                      item={item}
                      habilitado={puedePagar(item)}
                      puedeAnular={canWrite}
                      pagando={pagandoId === item.historialLaboralId}
                      compacto={false}
                      onPagar={handlePagar}
                      onAnular={setAnulando}
                    />
                  </div>
                </li>
              )
            })}
          </ul>

          <table className="hidden w-full text-left text-xs @3xl:table">
            <thead className={TABLE_HEAD}>
              <tr>
                <th className={TABLE_TH}>Empleado</th>
                <th className={TABLE_TH}>Cédula</th>
                <th className={TABLE_TH}>Aguinaldo</th>
                <th className={TABLE_TH}>Estado</th>
                <th className={TABLE_TH}>Fecha de pago</th>
                <th className={TABLE_TH} />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => {
                const estado = estadoDe(item, cicloCerrado)
                const notas = notasDe(item)
                return (
                  <tr key={item.historialLaboralId}>
                    <td className={TABLE_TD_STRONG}>
                      {item.empleadoNombre}
                      {notas.length > 0 && (
                        <span className="mt-0.5 block text-[11px] font-normal text-slate-500">
                          {notas.join(' ')}
                        </span>
                      )}
                    </td>
                    <td className={TABLE_TD}>{item.empleadoCedula}</td>
                    <td className={TABLE_TD_NUM}>{formatCRC(item.monto)}</td>
                    <td className="px-3 py-2">
                      <Badge tone={estado.tone} size="xs">
                        {estado.label}
                      </Badge>
                    </td>
                    <td className={TABLE_TD}>{formatDate(item.fechaPago)}</td>
                    <td className="px-3 py-2 text-right">
                      <AccionAguinaldo
                        item={item}
                        habilitado={puedePagar(item)}
                        puedeAnular={canWrite}
                        pagando={pagandoId === item.historialLaboralId}
                        compacto
                        onPagar={handlePagar}
                        onAnular={setAnulando}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {confirmando && (
        <ConfirmDialog
          title={`¿Querés pagarle el aguinaldo a ${confirmando.empleadoNombre}?`}
          message={`${mensajeConfirmarPago(
            `Se registrará el pago de ${formatCRC(confirmando.monto)}`,
            confirmando.empleadoEmail,
            correoConfigurado
          )} Si fue un error, se puede anular dentro del plazo que fija la empresa (Configuración → General).`}
          confirmLabel="Sí, pagar"
          tone="primary"
          onCancel={() => setConfirmando(null)}
          onConfirm={() => void pagar(confirmando)}
        />
      )}

      {anulando && anulando.anulableHasta && (
        <AnularPagoModal
          que={nombreAguinaldo(anulando.anio).toLowerCase()}
          empleadoNombre={anulando.empleadoNombre}
          monto={anulando.monto}
          hasta={anulando.anulableHasta}
          submitting={enviandoAnulacion}
          onCancel={() => setAnulando(null)}
          onConfirm={(motivo) => void anular(anulando, motivo)}
        />
      )}
    </div>
  )
}
