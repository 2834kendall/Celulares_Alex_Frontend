import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NextConfig } from 'next'
import { PHASE_PRODUCTION_BUILD } from 'next/constants'

/**
 * Version vigente de los archivos del reconocimiento facial (SGRH-124).
 * La escribe scripts/setup-face-assets.mjs en predev/prebuild. El hash se fija
 * en el JavaScript del cliente (ver modelPaths.ts), asi cada build pide siempre
 * los archivos con los que fue probado.
 */
function readFaceModelsHash(): string | null {
  const file = join(process.cwd(), '.face-models.json')
  if (!existsSync(file)) return null
  try {
    const { hash } = JSON.parse(readFileSync(file, 'utf8')) as { hash?: unknown }
    return typeof hash === 'string' && /^[0-9a-f]{16}$/.test(hash) ? hash : null
  } catch {
    return null
  }
}

export default function config(phase: string): NextConfig {
  const faceModelsHash = readFaceModelsHash()

  // Un build de produccion sin version dejaria el kiosco apuntando a /models sin
  // versionar. `pnpm build` la genera en prebuild; llamar a `next build` directo
  // se salta ese paso.
  if (phase === PHASE_PRODUCTION_BUILD && !faceModelsHash) {
    throw new Error(
      'Falta .face-models.json (version de los modelos faciales). Usa `pnpm build`: ' +
        'su prebuild corre scripts/setup-face-assets.mjs --strict.'
    )
  }

  return {
    distDir: process.env.SGRH_E2E === '1' ? '.e2e/next' : '.next',
    typescript: process.env.SGRH_E2E === '1' ? { tsconfigPath: 'tsconfig.e2e.json' } : {},
    /* config options here */
    // exceljs es solo servidor (planillas XLSX) y su dependencia unzipper >=0.12.4
    // hace require opcional de @aws-sdk/client-s3 en s3_v3; marcarlo externo evita
    // que Turbopack intente resolver ese modulo opcional en build.
    serverExternalPackages: ['exceljs'],
    allowedDevOrigins: ['172.30.208.1'],
    env: faceModelsHash ? { NEXT_PUBLIC_FACE_MODELS_HASH: faceModelsHash } : {},
    experimental: {
      serverActions: {
        // Los archivos del modulo de storage (SGRH-60) viajan por FormData a
        // Server Actions; el default (1 MB) no alcanza. Margen sobre el maximo
        // real por archivo (10 MB en documentos, fase 1B) + overhead multipart.
        bodySizeLimit: '12mb',
      },
    },
    async headers() {
      return [
        {
          // Solo las rutas con hash en la URL: su contenido nunca cambia bajo la
          // misma ruta, asi que el navegador puede reutilizarlas sin preguntar.
          // /models (sin version) conserva el comportamiento por defecto.
          source: '/models/v/:path*',
          headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
        },
      ]
    },
  }
}
