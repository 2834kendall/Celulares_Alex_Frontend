'use client'

import { useRouter } from 'next/navigation'
import { RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/Button'

/** Vuelve a pedir los datos de la ruta actual sin recargar toda la pagina. */
export function RetryButton() {
  const router = useRouter()
  return (
    <Button type="button" variant="secondary" onClick={() => router.refresh()}>
      <RotateCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
      Reintentar
    </Button>
  )
}
