import { Loader2 } from 'lucide-react'

/** Mientras llegan los empleados programados, el kiosco no se ve congelado. */
export default function KioskLoading() {
  return (
    <div
      role="status"
      className="my-auto flex items-center gap-2 text-sm font-medium text-slate-600"
    >
      <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
      Cargando el kiosco…
    </div>
  )
}
