import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  FACE_API_MANIFEST,
  FIXED_FILES,
  MANIFEST_NAME,
  collectFileSet,
  faceApiWeightFiles,
  hashFileSet,
  publishFileSet,
  servedBytes,
  verifyPublishedSet,
} from '../../scripts/lib/face-asset-set.mjs'

const WEIGHTS = 'face-api/face_recognition_model.bin'
const manifestJson = JSON.stringify([{ paths: ['face_recognition_model.bin'], weights: [] }])

let source: string
let versions: string

function write(root: string, path: string, content: string | Uint8Array) {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

/** Un public/models falso con todo el conjunto. */
function seedSource(root: string) {
  for (const path of FIXED_FILES) {
    write(root, path, path === FACE_API_MANIFEST ? manifestJson : `contenido de ${path}`)
  }
  write(root, WEIGHTS, 'pesos de face-api')
}

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'face-assets-'))
  source = join(base, 'models')
  versions = join(base, 'models', 'v')
  seedSource(source)
})

afterEach(() => {
  rmSync(join(source, '..'), { recursive: true, force: true })
})

describe('hash del conjunto', () => {
  it('es el mismo aunque cambien las fechas de los archivos', () => {
    const before = hashFileSet(collectFileSet(source).entries)
    const old = new Date('2020-01-01T00:00:00Z')
    for (const path of [...FIXED_FILES, WEIGHTS]) utimesSync(join(source, path), old, old)
    expect(hashFileSet(collectFileSet(source).entries)).toBe(before)
  })

  it('cambia con un solo byte de cualquier archivo', () => {
    const before = hashFileSet(collectFileSet(source).entries)
    for (const path of ['face_landmarker.task', 'ort/ort-wasm-simd-threaded.wasm', WEIGHTS]) {
      const original = readFileSync(join(source, path))
      write(source, path, Buffer.concat([original, Buffer.from('x')]))
      expect(hashFileSet(collectFileSet(source).entries)).not.toBe(before)
      write(source, path, original)
    }
    expect(hashFileSet(collectFileSet(source).entries)).toBe(before)
  })

  it('no depende del orden en que se listan los archivos', () => {
    const { entries } = collectFileSet(source)
    expect(hashFileSet([...entries].reverse())).toBe(hashFileSet(entries))
  })

  it('distingue mover bytes entre dos archivos (cada ruta y contenido va con su longitud)', () => {
    const a = [
      { path: 'a', bytes: Buffer.from('bc') },
      { path: 'd', bytes: Buffer.from('e') },
    ]
    const b = [
      { path: 'a', bytes: Buffer.from('b') },
      { path: 'd', bytes: Buffer.from('ce') },
    ]
    expect(hashFileSet(a)).not.toBe(hashFileSet(b))
  })

  it('trata igual un manifiesto JSON con CRLF y con LF', () => {
    const lf = collectFileSet(source).entries
    write(source, FACE_API_MANIFEST, manifestJson.replace(/,/g, ',\r\n'))
    const crlf = collectFileSet(source).entries
    write(source, FACE_API_MANIFEST, manifestJson.replace(/,/g, ',\n'))
    const lfAgain = collectFileSet(source).entries
    expect(hashFileSet(crlf)).toBe(hashFileSet(lfAgain))
    expect(hashFileSet(lf)).not.toBe(hashFileSet(lfAgain))
  })

  it('no normaliza los binarios (un CRLF dentro de un modelo es contenido)', () => {
    const bytes = Buffer.from([1, 0x0d, 0x0a, 2])
    expect(Array.from(servedBytes('face_landmarker.task', bytes))).toEqual([1, 0x0d, 0x0a, 2])
    expect(Array.from(servedBytes('x.json', bytes))).toEqual([1, 0x0a, 2])
  })
})

describe('conjunto completo', () => {
  it('reune los archivos fijos y los pesos que pide el manifiesto', () => {
    const { entries, missing } = collectFileSet(source)
    expect(missing).toEqual([])
    const paths = entries.map((e) => e.path)
    expect(paths).toContain(WEIGHTS)
    expect(paths).toContain('mediapipe-wasm/vision_wasm_nosimd_internal.wasm')
    expect(paths).toContain('ort/ort-wasm-simd-threaded.mjs')
    expect(paths).toContain('hand_landmarker.task')
  })

  it.each(['face_landmarker.task', 'ort/ort-wasm-simd-threaded.wasm', WEIGHTS, FACE_API_MANIFEST])(
    'reporta como faltante %s',
    (path) => {
      rmSync(join(source, path))
      expect(collectFileSet(source).missing).toContain(path)
    }
  )

  it('exige el peso aunque el manifiesto este danado', () => {
    expect(faceApiWeightFiles(Buffer.from('no es json'))).toEqual([WEIGHTS])
  })

  it('exige todos los pesos que lista el manifiesto', () => {
    const many = JSON.stringify([{ paths: ['shard1', 'shard2'] }])
    expect(faceApiWeightFiles(Buffer.from(many))).toEqual(['face-api/shard1', 'face-api/shard2'])
  })
})

describe('publicacion y verificacion', () => {
  it('publica en v/<hash> con su manifiesto y la deja verificable', () => {
    const { entries } = collectFileSet(source)
    const published = publishFileSet(entries, versions)
    expect(published.dir).toBe(join(versions, published.hash))
    expect(published.hash).toMatch(/^[0-9a-f]{16}$/)
    expect(verifyPublishedSet(published.dir)).toEqual([])
    expect(readFileSync(join(published.dir, MANIFEST_NAME), 'utf8')).toContain(published.hash)
  })

  it('reutiliza una version ya publicada con los mismos bytes', () => {
    const first = publishFileSet(collectFileSet(source).entries, versions)
    const second = publishFileSet(collectFileSet(source).entries, versions)
    expect(second.reused).toBe(true)
    expect(second.hash).toBe(first.hash)
  })

  it('conserva las versiones anteriores al publicar una nueva', () => {
    const first = publishFileSet(collectFileSet(source).entries, versions)
    write(source, 'face_landmarker.task', 'modelo nuevo')
    const second = publishFileSet(collectFileSet(source).entries, versions)
    expect(second.hash).not.toBe(first.hash)
    expect(verifyPublishedSet(first.dir)).toEqual([])
    expect(verifyPublishedSet(second.dir)).toEqual([])
  })

  it('detecta una version incompleta o alterada', () => {
    const { dir } = publishFileSet(collectFileSet(source).entries, versions)
    rmSync(join(dir, 'ort/ort-wasm-simd-threaded.wasm'))
    expect(verifyPublishedSet(dir)).toContain('falta ort/ort-wasm-simd-threaded.wasm')

    write(dir, 'ort/ort-wasm-simd-threaded.wasm', 'otro contenido')
    expect(verifyPublishedSet(dir).join(' ')).toMatch(/ort-wasm-simd-threaded\.wasm/)
  })

  it('rehace una version publicada que quedo danada', () => {
    const first = publishFileSet(collectFileSet(source).entries, versions)
    rmSync(join(first.dir, 'face_landmarker.task'))
    const again = publishFileSet(collectFileSet(source).entries, versions)
    expect(again.reused).toBe(false)
    expect(verifyPublishedSet(again.dir)).toEqual([])
  })

  it('no deja carpetas temporales tras publicar', () => {
    publishFileSet(collectFileSet(source).entries, versions)
    const leftovers = readdirSync(versions).filter((n: string) => n.startsWith('.tmp-'))
    expect(leftovers).toEqual([])
  })

  it('sin manifiesto, la carpeta no es una version', () => {
    expect(verifyPublishedSet(join(versions, 'inexistente'))[0]).toMatch(/falta manifest\.json/)
  })
})
