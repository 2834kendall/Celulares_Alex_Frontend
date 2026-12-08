import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'

interface RolShellInfo {
  nombre: string
  inactividadMin: number | null
}

/**
 * Lee en una sola consulta memoizada el nombre visible y el tiempo máximo de
 * inactividad del rol de la sesión (`app_metadata.rol`).
 *
 * El código ya no sirve para mostrar: los roles de cada empresa tienen códigos
 * generados (`EMPRESA_1_GERENTE`, `EMPRESA_1_40`). Se lee con el cliente de
 * sesión: la RLS `roles_select` solo expone los roles de la empresa del JWT y
 * los del sistema. Ante cualquier fallo devuelve null.
 */
const getRolShellInfo = cache(async (codigo: string | null): Promise<RolShellInfo | null> => {
  if (!codigo) return null
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('sgrh_cat_roles')
    .select('rol_nombre, rol_inactividad_min')
    .eq('rol_codigo', codigo)
    .maybeSingle()
  if (error || !data) return null
  return {
    nombre: data.rol_nombre,
    inactividadMin: data.rol_inactividad_min ?? null,
  }
})

/** Nombre visible del rol de la sesión («Gerente de Sucursal»). */
export const getRolNombre = cache(async (codigo: string | null): Promise<string | null> => {
  const info = await getRolShellInfo(codigo)
  return info ? info.nombre : null
})

/** Tiempo máximo de inactividad en minutos del rol activo, o null si es permanente. */
export const getRolInactividadMin = cache(async (codigo: string | null): Promise<number | null> => {
  const info = await getRolShellInfo(codigo)
  return info ? info.inactividadMin : null
})
