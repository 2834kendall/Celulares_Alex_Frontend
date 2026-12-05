'use server'

import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireKioskAccess } from '@/modules/attendance/lib/kioskAccess'
import type { ManagedKioskMeta } from '@/modules/attendance/lib/liveKioskAccess'
import {
  allowedNextMarks,
  exitWindowOpensAt,
  isExitWindowOpen,
  type MarkType,
} from '@/modules/attendance/lib/marks'
import {
  absenceBlocksMarkMessage,
  bloquesDelDia,
  breakAvailable,
  findApprovedAbsence,
  lunchAvailable,
  loadDayJourney,
  resolveKioskSucursalIds,
  salidaDelBloqueActual,
} from '@/modules/attendance/lib/dayJourney'
import { findWorkableDay } from '@/modules/attendance/lib/workingDay'
import { nowInCostaRica, timeOfDay, todayInCostaRica } from '@/modules/attendance/lib/time'

export type GetKioskMarkOptionsResult =
  | {
      ok: true
      allowed: MarkType[]
      /**
       * Sin nada que marcar y con la jornada abierta: a que hora ("HH:MM") se
       * habilita la salida. Sin esto el kiosco decia «Ya registraste tu
       * salida de hoy» a quien seguia trabajando (ya hizo receso y almuerzo,
       * o su horario no los tiene, y todavia no es la hora de salir).
       */
      exitOpensAt?: string
    }
  | { ok: false; error: string }

const employeeIdSchema = z.number().int().positive()

/**
 * Que marcas puede hacer AHORA este colaborador en este kiosco (SGRH-88): el
 * kiosco pinta solo esos botones. Es la mitad visible de la regla; la otra
 * mitad, la que de verdad protege, es la misma validacion en
 * registerKioskMark.
 *
 * Mismo permiso que marcar: quien no puede marcar no tiene por que preguntar.
 */
export async function getKioskMarkOptions(employeeId: number): Promise<GetKioskMarkOptionsResult> {
  if (!employeeIdSchema.safeParse(employeeId).success) {
    return { ok: false, error: 'Colaborador inválido.' }
  }

  const claims = await requireKioskAccess()
  const meta = claims.app_metadata as ManagedKioskMeta
  if (meta.kiosk_error) return { ok: false, error: meta.kiosk_error }

  if (!meta.empresa_id) {
    return { ok: false, error: 'No se pudo determinar la empresa del kiosco.' }
  }

  const supabase = await createClient()
  const sucursalIds = await resolveKioskSucursalIds(supabase, meta)

  if (!sucursalIds || sucursalIds.length === 0) {
    return { ok: false, error: 'Este kiosco no tiene una sucursal asignada.' }
  }

  const hoy = todayInCostaRica()
  // Programacion, ausencias y jornada con el cliente admin: la cuenta KIOSCO
  // no puede leer esas tablas (ver lib/kioskAccess.ts). Acotado a las
  // sucursales de la cuenta, ya validadas arriba.
  const admin = createAdminClient()
  const turno = await findWorkableDay(admin, hoy, employeeId, sucursalIds)

  if (!turno) {
    return { ok: false, error: 'No tenés turno asignado en esta sucursal hoy.' }
  }

  const [ausencia, delDia] = await Promise.all([
    findApprovedAbsence(admin, turno.employmentHistoryId, hoy),
    bloquesDelDia(admin, turno.employmentHistoryId, hoy),
  ])

  if (!ausencia.ok) {
    return { ok: false, error: ausencia.error }
  }

  if (ausencia.tipo) {
    return { ok: false, error: absenceBlocksMarkMessage(ausencia.tipo) }
  }

  if (!delDia.ok) {
    return { ok: false, error: delDia.error }
  }

  // Un dia de varios bloques (SGRH-110) se marca bloque por bloque.
  const jornada = await loadDayJourney(admin, turno.employmentHistoryId, hoy, delDia.bloques.length)

  if (!jornada.ok) {
    return { ok: false, error: jornada.error }
  }

  // La salida solo cerca de su hora (SGRH-88): marcada por error a media
  // mañana cierra el dia. El almuerzo no tiene hora (SGRH-95).
  const ahora = timeOfDay(nowInCostaRica())
  const salidaEsperada = salidaDelBloqueActual(delDia.bloques, jornada.salidas, turno.expectedEnd)

  const allowed = allowedNextMarks(jornada.journey, {
    exitWindowOpen: isExitWindowOpen(ahora, salidaEsperada),
    breakScheduled: breakAvailable(delDia.tieneReceso, jornada.recesoTomado),
    lunchScheduled: lunchAvailable(delDia.tieneAlmuerzo, jornada.almuerzoTomado),
  })

  if (
    allowed.length === 0 &&
    jornada.journey.entrada &&
    !jornada.journey.salida &&
    salidaEsperada
  ) {
    return { ok: true, allowed, exitOpensAt: exitWindowOpensAt(salidaEsperada) }
  }

  return { ok: true, allowed }
}
