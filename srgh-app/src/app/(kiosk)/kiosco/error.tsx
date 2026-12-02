'use client'

import { useEffect } from 'react'
import { Button } from '@/components/ui/Button'
import { StatePanel } from '@/components/ui/StatePanel'

/**
 * Error del kiosco: la tablet queda con sesion permanente y sin teclado, asi
 * que tiene que poder reintentar con un toque en vez de quedar congelada.
 */
export default function KioskError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <div className="my-auto w-full max-w-md">
      <StatePanel
        kind="error"
        title="No se pudo cargar el kiosco"
        description="Revisá la conexión de la tablet e intentá de nuevo."
        actions={
          <Button size="lg" onClick={reset}>
            Reintentar
          </Button>
        }
      />
    </div>
  )
}
