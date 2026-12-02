/**
 * Conjunto versionado de los archivos del reconocimiento facial (SGRH-124).
 *
 * El navegador solo puede declarar un archivo como "inmutable" si su URL cambia
 * cuando cambia su contenido. Next.js calcula el ETag de /public con el tamano
 * y la FECHA del archivo, asi que un despliegue que solo cambia las fechas
 * hace que cada tablet vuelva a bajar ~19 MB. Aqui el conjunto completo se
 * publica bajo /models/v/<hash>/, donde <hash> sale del CONTENIDO.
 *
 * Reglas del hash (deben mantenerse estables: cambiarlas cambia todas las URLs):
 *   - Entra cada archivo del conjunto, con su ruta relativa en formato POSIX,
 *     ordenados por ruta (orden de bytes UTF-8, no el del sistema de archivos).
 *   - Cada ruta y cada contenido van con su longitud por delante, para que no
 *     haya dos conjuntos distintos con el mismo flujo de bytes.
 *   - Los .json se normalizan a LF antes de hashear y de publicar: git puede
 *     dejarlos con CRLF en Windows y con LF en Linux, y son el mismo archivo.
 *   - El manifiesto de la version (manifest.json) NO entra en el hash: lo
 *     describe. Las fechas tampoco.
 *
 * Este modulo no hace red ni lee node_modules: recibe las rutas ya preparadas.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const MANIFEST_NAME = 'manifest.json'

/** Archivos MediaPipe que FilesetResolver puede pedir segun el navegador. */
const MEDIAPIPE_WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm',
  'vision_wasm_nosimd_internal.js',
  'vision_wasm_nosimd_internal.wasm',
]

/** Par de onnxruntime-web que usa antispoof.ts (WASM, un solo hilo). */
const ORT_FILES = ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']

export const FACE_API_MANIFEST = 'face-api/face_recognition_model-weights_manifest.json'

/** Rutas fijas del conjunto, relativas a public/models. */
export const FIXED_FILES = [
  'face_landmarker.task',
  'hand_landmarker.task',
  FACE_API_MANIFEST,
  'antispoof/minifasnet_v2.onnx',
  ...MEDIAPIPE_WASM_FILES.map((f) => `mediapipe-wasm/${f}`),
  ...ORT_FILES.map((f) => `ort/${f}`),
]

/**
 * Pesos que el manifiesto de face-api referencia por ruta relativa. Si el
 * manifiesto no se puede leer, se devuelve el .bin conocido: el conjunto no
 * puede quedar sin sus pesos solo porque el JSON este danado.
 */
export function faceApiWeightFiles(manifestBytes) {
  try {
    const manifest = JSON.parse(Buffer.from(manifestBytes).toString('utf8'))
    const paths = (Array.isArray(manifest) ? manifest : [])
      .flatMap((group) => (Array.isArray(group?.paths) ? group.paths : []))
      .filter((p) => typeof p === 'string' && p.length > 0)
    if (paths.length > 0) return paths.map((p) => `face-api/${p}`)
  } catch {
    // cae al valor conocido
  }
  return ['face-api/face_recognition_model.bin']
}

/** CRLF -> LF, solo para texto (.json). */
export function normalizeText(bytes) {
  const out = []
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) continue
    out.push(bytes[i])
  }
  return Uint8Array.from(out)
}

const isText = (path) => path.endsWith('.json')

/** Bytes tal como se publican (los .json con LF). */
export function servedBytes(path, bytes) {
  return isText(path) ? normalizeText(bytes) : new Uint8Array(bytes)
}

function compareBytes(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

/**
 * Hash del conjunto. `entries` = [{ path, bytes }] con los bytes YA publicados
 * (usar servedBytes). Devuelve 16 caracteres hexadecimales: suficiente para una
 * URL y para distinguir versiones; el SHA-256 completo queda en el manifiesto.
 */
export function hashFileSet(entries) {
  const sorted = [...entries].sort((a, b) => compareBytes(a.path, b.path))
  const hash = createHash('sha256')
  for (const { path, bytes } of sorted) {
    const name = Buffer.from(path, 'utf8')
    hash.update(`${name.length}:`)
    hash.update(name)
    hash.update(`${bytes.length}:`)
    hash.update(bytes)
  }
  return hash.digest('hex').slice(0, 16)
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

export function buildManifest(entries) {
  const sorted = [...entries].sort((a, b) => compareBytes(a.path, b.path))
  return {
    hash: hashFileSet(entries),
    files: sorted.map(({ path, bytes }) => ({
      path,
      size: bytes.length,
      sha256: sha256(bytes),
    })),
  }
}

/**
 * Lee de `sourceRoot` (public/models) todos los archivos del conjunto.
 * Devuelve { entries, missing }: `missing` lista lo que no existe, y con
 * cualquier faltante no hay conjunto (un modelo a medias no se versiona).
 */
export function collectFileSet(sourceRoot) {
  const missing = []
  const entries = []

  const read = (path) => {
    const full = join(sourceRoot, path)
    if (!existsSync(full)) {
      missing.push(path)
      return null
    }
    const bytes = servedBytes(path, readFileSync(full))
    entries.push({ path, bytes })
    return bytes
  }

  const manifestBytes = read(FACE_API_MANIFEST)
  for (const path of FIXED_FILES) {
    if (path !== FACE_API_MANIFEST) read(path)
  }
  // Sin manifiesto no se sabe que pesos pide face-api: ya figura en `missing`.
  if (manifestBytes) {
    for (const path of faceApiWeightFiles(manifestBytes)) {
      if (!entries.some((e) => e.path === path)) read(path)
    }
  }
  return { entries, missing }
}

/**
 * Verifica una carpeta publicada contra su manifest.json: que esten todos los
 * archivos, con su tamano y SHA-256, y que el hash de la carpeta sea el del
 * manifiesto. Devuelve la lista de problemas (vacia = version completa).
 */
export function verifyPublishedSet(dir) {
  const problems = []
  const manifestPath = join(dir, MANIFEST_NAME)
  if (!existsSync(manifestPath)) return [`falta ${MANIFEST_NAME} en ${dir}`]

  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    return [`${MANIFEST_NAME} no es JSON valido`]
  }
  if (!manifest || !Array.isArray(manifest.files)) return [`${MANIFEST_NAME} sin lista de archivos`]

  const entries = []
  for (const { path, size, sha256: expected } of manifest.files) {
    const full = join(dir, path)
    if (!existsSync(full)) {
      problems.push(`falta ${path}`)
      continue
    }
    const bytes = readFileSync(full)
    if (bytes.length !== size) problems.push(`${path}: tamano ${bytes.length}, esperado ${size}`)
    else if (sha256(bytes) !== expected) problems.push(`${path}: SHA-256 distinto del manifiesto`)
    entries.push({ path, bytes })
  }
  if (problems.length === 0 && hashFileSet(entries) !== manifest.hash) {
    problems.push('el hash de los archivos no coincide con el del manifiesto')
  }
  return problems
}

/**
 * Publica el conjunto en `<versionsRoot>/<hash>/`.
 *
 * Se arma en una carpeta temporal y se renombra al final: una version a medias
 * nunca ocupa su ruta definitiva. Si esa ruta ya existe y esta completa se
 * reutiliza; si esta danada se rehace. Las versiones anteriores NO se tocan:
 * son las que necesitan las pestanas abiertas y un rollback.
 */
export function publishFileSet(entries, versionsRoot) {
  const manifest = buildManifest(entries)
  const finalDir = join(versionsRoot, manifest.hash)

  if (existsSync(finalDir)) {
    if (verifyPublishedSet(finalDir).length === 0)
      return { ...manifest, dir: finalDir, reused: true }
    rmSync(finalDir, { recursive: true, force: true })
  }

  const tempDir = join(versionsRoot, `.tmp-${process.pid}-${manifest.hash}`)
  rmSync(tempDir, { recursive: true, force: true })
  try {
    for (const { path, bytes } of entries) {
      const dest = join(tempDir, path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, bytes)
    }
    writeFileSync(join(tempDir, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`)
    const problems = verifyPublishedSet(tempDir)
    if (problems.length > 0) {
      throw new Error(`la version ${manifest.hash} quedo incompleta: ${problems.join('; ')}`)
    }
    renameSync(tempDir, finalDir)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
  return { ...manifest, dir: finalDir, reused: false }
}
