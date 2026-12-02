'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Cake, Camera, Pencil } from 'lucide-react'
import { Avatar } from '@/components/ui/Avatar'
import { PageHeader } from '@/components/ui/PageHeader'
import type {
  CatalogoItem,
  DocumentoEmpleado,
  EmpleadoDetalle,
  MotivoSalidaItem,
  TerritorioCatalogo,
} from '@/modules/employees/types'
import {
  esCumpleanosHoy,
  formatCumpleanos,
  formatDate,
  fullName,
  GENERO_LABELS,
  TIPO_CUENTA_LABELS,
} from '@/modules/employees/lib/format'
import { formatIbanGroups } from '@/modules/employees/lib/iban'
import { EmployeeForm } from './EmployeeForm'
import { EmployeePhotoModal } from './EmployeePhotoModal'
import { EmployeeDocumentsSection } from './EmployeeDocumentsSection'
import { EmployeeContractSection } from './EmployeeContractSection'
import { EmployeeContractActions } from './EmployeeContractActions'
import { EmployeeFaceSection } from './EmployeeFaceSection'
import type { FaceStatus } from '@/modules/attendance/actions/getFaceStatus'
import type { ContractCatalogs } from './ContractFields'
import { EmployeeProfileTabs, resolveProfileTab } from './EmployeeProfileTabs'
import { InfoItem, SectionCard } from '@/components/ui/ProfileSection'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'

interface EmployeeDetailProps {
  empleado: EmpleadoDetalle
  tiposIdentificacion: CatalogoItem[]
  bancos: CatalogoItem[]
  territorio: TerritorioCatalogo
  canWrite: boolean
  // Documentos (SGRH-67, fase 2B): null = sin DOCUMENTOS_READ, el tab no se
  // muestra. Undefined solo para no romper llamadas/tests que aún no pasan
  // estas props — se comporta igual que null.
  documentos?: DocumentoEmpleado[] | null
  tiposDocumento?: CatalogoItem[]
  canWriteDocs?: boolean
  documentosError?: string | null
  /** NOMINA_WRITE: muestra el enlace a liquidación en el tab Contrato. */
  canLiquidar?: boolean
  /** NOMINA_READ: muestra y permite editar salarios del contrato. */
  canReadSalarios?: boolean
  /** HISTORIAL_WRITE: crear, editar, terminar y revertir contratos. */
  canEditContrato?: boolean
  /** Catálogos del formulario de contrato; solo llegan con canEditContrato. */
  catalogosContrato?: ContractCatalogs
  motivosSalida?: MotivoSalidaItem[]
  /**
   * Tab Rostro (SGRH-102). undefined = sin BIOMETRIA_WRITE, el tab no existe.
   * null = con el permiso pero la consulta fallo: el tab se muestra con
   * faceStatusError, igual que documentos.
   */
  faceStatus?: FaceStatus | null
  faceStatusError?: string | null
}

export function EmployeeDetail({
  empleado,
  tiposIdentificacion,
  bancos,
  territorio,
  canWrite,
  documentos = null,
  tiposDocumento = [],
  canWriteDocs = false,
  documentosError = null,
  canLiquidar = false,
  canReadSalarios = true,
  canEditContrato = false,
  catalogosContrato,
  motivosSalida,
  faceStatus,
  faceStatusError = null,
}: EmployeeDetailProps) {
  const [editing, setEditing] = useState(false)
  const [editingPhoto, setEditingPhoto] = useState(false)

  // "Hoy" depende del reloj local, asi que se resuelve DESPUES de montar: si
  // se calculara durante el render del servidor, un servidor en UTC y un
  // navegador en Costa Rica podrian no coincidir en la fecha y React marcaria
  // un mismatch de hidratacion. El primer render nunca muestra la pastilla.
  //
  // setTimeout (no un setState directo en el cuerpo del efecto) por el mismo
  // motivo que usePermisos.ts: evita el patron que react-hooks/set-state-in-effect
  // marca como cascada de renders sincrona.
  const [cumpleHoy, setCumpleHoy] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => {
      setCumpleHoy(esCumpleanosHoy(empleado.emp_fecha_nacimiento))
    }, 0)
    return () => clearTimeout(id)
  }, [empleado.emp_fecha_nacimiento])

  const historial = empleado.historial_activo
  const direccion = empleado.direccion
  const nombreCompleto = fullName(empleado)

  // El tab activo sale de la URL (misma fuente de verdad que el tablist): el
  // botón "Editar" y el overlay de cámara solo aplican al perfil, y no deben
  // quedar colgando si se cambia de tab en medio de una edición.
  const searchParams = useSearchParams()
  const activeTab = resolveProfileTab(
    searchParams.get('tab'),
    documentos !== null,
    faceStatus !== undefined
  )
  const enPerfil = activeTab === 'perfil'

  const perfilContent = (
    <div className="space-y-4">
      {editing ? (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <EmployeeForm
            empleado={empleado}
            tiposIdentificacion={tiposIdentificacion}
            bancos={bancos}
            territorio={territorio}
            onSuccess={() => setEditing(false)}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : (
        <>
          <SectionCard title="Datos personales">
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <InfoItem label="Nombre completo" value={nombreCompleto} />
              <InfoItem
                label="Identificación"
                value={`${empleado.tipo_identificacion_nombre} · ${empleado.emp_numero_identificacion}`}
              />
              <InfoItem
                label="Fecha de nacimiento"
                value={formatDate(empleado.emp_fecha_nacimiento)}
              />
              <InfoItem
                label={
                  <span className="inline-flex items-center gap-1">
                    <Cake className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                    Cumpleaños
                  </span>
                }
                value={formatCumpleanos(empleado.emp_fecha_nacimiento)}
                badge={
                  cumpleHoy ? (
                    <Badge tone="rose" size="xs">
                      <Cake className="h-3 w-3 shrink-0" aria-hidden="true" />
                      Hoy
                    </Badge>
                  ) : null
                }
              />
              <InfoItem
                label="Género"
                value={empleado.emp_genero ? (GENERO_LABELS[empleado.emp_genero] ?? '—') : '—'}
              />
              <InfoItem label="Nacionalidad" value={empleado.emp_nacionalidad} />
              <InfoItem
                label="Ingreso a la empresa"
                value={formatDate(empleado.emp_fecha_ingreso_original)}
              />
              <InfoItem
                label="Nº asegurado CCSS"
                value={empleado.emp_numero_asegurado_ccss ?? '—'}
              />
            </dl>
          </SectionCard>

          <SectionCard title="Contacto y emergencia">
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <InfoItem label="Teléfono" value={empleado.emp_telefono ?? '—'} />
              <InfoItem label="Email personal" value={empleado.emp_email_personal ?? '—'} />
              <InfoItem
                label="Contacto de emergencia"
                value={empleado.emp_nombre_contacto_emergencia ?? '—'}
              />
              <InfoItem
                label="Teléfono de emergencia"
                value={empleado.emp_telefono_emergencia ?? '—'}
              />
            </dl>
          </SectionCard>

          <SectionCard title="Dirección">
            {/* direccion llega null solo para empleados creados antes de que el
                formulario capturara dirección. */}
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <InfoItem label="Provincia" value={direccion?.provincia_nombre ?? '—'} />
              <InfoItem label="Cantón" value={direccion?.canton_nombre ?? '—'} />
              <InfoItem label="Distrito" value={direccion?.distrito_nombre ?? '—'} />
              <InfoItem label="Código postal" value={direccion?.dir_codigo_postal ?? '—'} />
              <div className="sm:col-span-2 lg:col-span-4">
                <InfoItem label="Señas exactas" value={direccion?.dir_senas_exactas ?? '—'} wrap />
              </div>
            </dl>
          </SectionCard>

          <SectionCard title="Datos de pago">
            {/* datos_pago llega null si no hay registro o si la RLS lo oculta
                para el rol actual (requiere NOMINA_READ o EMPLEADOS_WRITE). */}
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <InfoItem label="Banco" value={empleado.datos_pago?.banco_nombre ?? '—'} />
              <InfoItem
                label="Tipo de cuenta"
                value={
                  empleado.datos_pago?.edp_tipo_cuenta
                    ? (TIPO_CUENTA_LABELS[empleado.datos_pago.edp_tipo_cuenta] ??
                      empleado.datos_pago.edp_tipo_cuenta)
                    : '—'
                }
              />
              {/* Tres estados, no dos: 'No se pudo descifrar' NO es '—'. Un
                  guión haría creer que el empleado nunca cargó su cuenta, y es
                  justo lo que llevaría a alguien a "corregirla" guardando el
                  formulario en blanco encima del dato cifrado. */}
              <InfoItem
                label="Número de cuenta"
                value={
                  empleado.datos_pago?.cuenta_ilegible
                    ? 'No se pudo descifrar'
                    : empleado.datos_pago?.edp_numero_cuenta
                      ? formatIbanGroups(empleado.datos_pago.edp_numero_cuenta)
                      : '—'
                }
              />
            </dl>
          </SectionCard>
        </>
      )}
    </div>
  )

  // El contrato tiene su propio tab. Datos de pago se quedan en Perfil a
  // propósito: tienen RLS propia (NOMINA_READ / EMPLEADOS_WRITE) y moverlos
  // mezclaría dos criterios de visibilidad en la misma pestaña.
  const contratoContent = (
    <EmployeeContractSection
      contratos={empleado.historial_completo}
      veLiquidaciones={canLiquidar || canEditContrato}
      veSalarios={canReadSalarios}
      contratoVigenteOtraSucursal={Boolean(empleado.contrato_vigente_otra_sucursal)}
      acciones={
        <EmployeeContractActions
          empId={empleado.emp_id}
          contratos={empleado.historial_completo}
          canLiquidar={canLiquidar}
          canReadSalarios={canReadSalarios}
          canEditContrato={canEditContrato}
          contratoVigenteOtraSucursal={Boolean(empleado.contrato_vigente_otra_sucursal)}
          catalogos={catalogosContrato}
          motivos={motivosSalida}
        />
      }
    />
  )

  // Los documentos viven en su propio tab: CRUD independiente del modo edición
  // de la ficha, con sus propios permisos. null = sin DOCUMENTOS_READ → el
  // tablist ni siquiera se renderiza.
  const documentosContent =
    documentos === null ? null : (
      <EmployeeDocumentsSection
        empId={empleado.emp_id}
        documentos={documentos}
        tiposDocumento={tiposDocumento}
        canWrite={canWriteDocs}
        listError={documentosError}
      />
    )

  const rostroContent =
    faceStatus === undefined ? null : (
      <EmployeeFaceSection
        empId={empleado.emp_id}
        status={faceStatus}
        error={faceStatusError}
        hasActiveContract={historial !== null}
      />
    )

  return (
    <div className="min-w-0 space-y-4">
      <PageHeader
        title={nombreCompleto}
        backHref="/employees"
        backLabel="Volver al listado"
        leading={
          <div className="relative shrink-0">
            <Avatar size="xl" fotoUrl={empleado.foto_url} nombre={nombreCompleto} />
            {/* Simétrico con el resto de la ficha: nada es editable fuera de
                modo edición; el botón de foto solo aparece DENTRO de él. */}
            {canWrite && editing && enPerfil && (
              <button
                type="button"
                onClick={() => setEditingPhoto(true)}
                aria-label="Editar foto"
                className="absolute bottom-0 right-0 flex h-7 w-7 items-center pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-[''] justify-center rounded-full border-2 border-white bg-brand-600 text-white shadow-sm outline-none transition hover:bg-brand-700 focus-visible:ring-2 focus-visible:ring-brand-500/60"
              >
                <Camera className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        }
        description={
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              {empleado.tipo_identificacion_nombre} · {empleado.emp_numero_identificacion}
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                historial || empleado.contrato_vigente_otra_sucursal
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-rose-50 text-rose-700'
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {historial || empleado.contrato_vigente_otra_sucursal
                ? 'Activo'
                : 'Sin contrato vigente'}
            </span>
          </span>
        }
        actions={
          canWrite &&
          !editing &&
          enPerfil && (
            <Button onClick={() => setEditing(true)} className="shrink-0">
              <Pencil className="h-3.5 w-3.5" /> Editar
            </Button>
          )
        }
      />

      <EmployeeProfileTabs
        perfilContent={perfilContent}
        contratoContent={contratoContent}
        documentosContent={documentosContent}
        rostroContent={rostroContent}
      />

      {editingPhoto && (
        <EmployeePhotoModal
          empId={empleado.emp_id}
          currentUrl={empleado.foto_url}
          onClose={() => setEditingPhoto(false)}
        />
      )}
    </div>
  )
}
