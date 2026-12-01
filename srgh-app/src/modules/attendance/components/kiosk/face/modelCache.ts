import { FACE_MODELS_BASE } from './modelPaths'

/**
 * Descarga un modelo grande y lo guarda en la Cache API (SGRH-124).
 *
 * La caché HTTP del navegador descarta las respuestas grandes: cada navegador
 * fija un tope por entrada que sale del tamano de SU caché (en el navegador del
 * panel de pruebas, 6 MB si cabe y 7 MB ya no; medido). Un modelo por encima de
 * ese tope se vuelve a bajar entero en cada apertura, por mucho que su URL sea
 * inmutable. El kiosco puede correr en cualquier dispositivo, asi que el
 * archivo mas grande que solo carga el registro del rostro
 * (hand_landmarker.task, 7,8 MB) no depende de ese tope.
 *
 * La Cache API tiene su propia cuota (cientos de MB), no ese limite por
 * entrada. Solo existe en contextos seguros (HTTPS o localhost): en un kiosco
 * servido por HTTP en la red local no hay `caches` y se usa la descarga normal,
 * que sigue funcionando — solo que sin guardar.
 *
 * La clave es la URL versionada (/models/v/<hash>/…), que es inmutable: si
 * existe, es el archivo correcto. Al guardar una version nueva se borran las de
 * versiones anteriores para no acumular megas en la tablet.
 */

const CACHE_NAME = 'sgrh-face-models'

async function openCache(): Promise<Cache | null> {
  try {
    if (typeof caches === 'undefined') return null
    return await caches.open(CACHE_NAME)
  } catch {
    return null
  }
}

/** Borra lo guardado de otras versiones. Solo con rutas versionadas. */
async function dropOtherVersions(cache: Cache) {
  if (!FACE_MODELS_BASE.startsWith('/models/v/')) return
  const keys = await cache.keys()
  await Promise.all(
    keys
      .filter((request) => !new URL(request.url).pathname.startsWith(`${FACE_MODELS_BASE}/`))
      .map((request) => cache.delete(request))
  )
}

export async function loadModelBytes(url: string): Promise<Uint8Array> {
  const cache = await openCache()

  if (cache) {
    try {
      const hit = await cache.match(url)
      if (hit) return new Uint8Array(await hit.arrayBuffer())
    } catch {
      // una entrada ilegible se trata como ausente
    }
  }

  const response = await fetch(url)
  if (!response.ok) throw new Error(`No se pudo descargar ${url} (HTTP ${response.status})`)

  if (cache) {
    try {
      await cache.put(url, response.clone())
      await dropOtherVersions(cache)
    } catch {
      // cuota llena o almacenamiento bloqueado: se usa lo descargado sin guardar
    }
  }
  return new Uint8Array(await response.arrayBuffer())
}
