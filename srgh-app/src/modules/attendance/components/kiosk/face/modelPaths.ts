/**
 * Ruta base de los archivos del reconocimiento facial (SGRH-124).
 *
 * Con version (`NEXT_PUBLIC_FACE_MODELS_HASH`, que fija next.config.ts a partir
 * de .face-models.json) los archivos salen de /models/v/<hash>/, una URL que
 * cambia solo cuando cambia su contenido y que por eso se sirve como
 * inmutable. El hash queda dentro del JavaScript de cada build: una pestana
 * abierta con codigo viejo sigue pidiendo SU version, nunca una mas nueva.
 *
 * Sin version (tests, `next dev` directo, modelos incompletos en desarrollo) se
 * cae a /models, la ruta de siempre. Los cuatro cargadores comparten esta base:
 * el kiosco y el registro del rostro no pueden quedar en versiones distintas.
 *
 * Debe leerse como `process.env.NEXT_PUBLIC_...` literal: Next solo reemplaza
 * esa forma al compilar el cliente.
 */
const version = process.env.NEXT_PUBLIC_FACE_MODELS_HASH

export const FACE_MODELS_BASE = version ? `/models/v/${version}` : '/models'
