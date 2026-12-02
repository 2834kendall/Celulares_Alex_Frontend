import { FACE_MODELS_BASE } from './modelPaths'

/**
 * Autorreparo de una pestana con una version de modelos que ya no existe
 * (SGRH-124).
 *
 * El hash de los modelos queda fijo en el JavaScript de cada build. Un kiosco
 * que se queda abierto dias puede seguir con el build anterior despues de un
 * despliegue que cambio los modelos: pide /models/v/<hash viejo>/ y el servidor
 * responde 404. Como el kiosco es solo Face ID (no hay PIN), nadie podria
 * marcar hasta que alguien lo recargue a mano.
 *
 * Se llama SOLO cuando los modelos ya fallaron, y recarga unicamente si el
 * servidor respondio que la version no existe (404):
 *   - Sin red (fetch rechaza) NO recarga: el kiosco trabaja sin conexion con una
 *     cola local, y recargar la pagina sin red la dejaria sin abrir.
 *   - Un 5xx, un 403 u otro estado tampoco: no prueban que la version se haya ido.
 *   - Una sola vez por version: si la recarga trae el mismo build (cache de un
 *     CDN), no entra en un bucle.
 */
const RELOAD_KEY = 'sgrh-face-models-reload'

/** Devuelve true si inicio la recarga (el llamador debe dejar de trabajar). */
export async function reloadIfVersionGone(): Promise<boolean> {
  // Sin version (tests, dev directo) /models no desaparece.
  if (!FACE_MODELS_BASE.startsWith('/models/v/')) return false

  try {
    const response = await fetch(`${FACE_MODELS_BASE}/manifest.json`, {
      method: 'HEAD',
      cache: 'no-store',
    })
    if (response.status !== 404) return false
    if (sessionStorage.getItem(RELOAD_KEY) === FACE_MODELS_BASE) return false
    sessionStorage.setItem(RELOAD_KEY, FACE_MODELS_BASE)
    window.location.reload()
    return true
  } catch {
    return false
  }
}
