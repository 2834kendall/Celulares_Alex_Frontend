'use client'

import { useRef } from 'react'
import { useDialog } from '@/hooks/useDialog'

/**
 * Panel del menu movil. Es un dialogo modal: atrapa el foco, Escape lo cierra
 * y al cerrar el foco vuelve a la hamburguesa (todo eso lo hace useDialog).
 */
export function MobileDrawerPanel({
  onClose,
  children,
}: {
  onClose: () => void
  children: React.ReactNode
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  useDialog(panelRef, onClose)

  return (
    <div
      ref={panelRef}
      id="mobile-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Menú principal"
      tabIndex={-1}
      className="animate-slide-in-left relative flex h-full w-72 max-w-[80vw] flex-col bg-[var(--sidebar-bg)] shadow-2xl outline-none"
    >
      {children}
    </div>
  )
}
