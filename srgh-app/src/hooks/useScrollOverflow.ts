'use client'

import { useEffect, useState, type CSSProperties } from 'react'

/**
 * Pista visual para contenedores que se deslizan de lado sin scrollbar visible
 * (pestañas, tablas anchas): desvanece el borde por el que todavía queda
 * contenido. Sin esto, la última columna o pestaña parece cortada por error.
 *
 * Devuelve `attach` (un ref de callback, así sirve aunque el contenedor aparezca
 * después) para el contenedor con `overflow-x-auto` y el `style` (undefined
 * mientras todo cabe) que se le aplica.
 *
 * La mascara no sirve en tablas con columna fija (la desvanece, igual que a la
 * barra de scroll): ahi se usa `moreAtEnd` para dibujar la pista por encima.
 */
export function useScrollOverflow<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null)
  const [overflow, setOverflow] = useState({ start: false, end: false })

  useEffect(() => {
    if (!element) return
    const update = () => {
      const start = element.scrollLeft > 1
      const end = element.scrollLeft + element.clientWidth < element.scrollWidth - 1
      // Mismo objeto si nada cambió: evita re-render en cada evento de scroll.
      setOverflow((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    // jsdom no trae ResizeObserver.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(element)
    return () => {
      element.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [element])

  const style: CSSProperties | undefined =
    overflow.start || overflow.end
      ? {
          maskImage: `linear-gradient(to right, ${
            overflow.start ? 'transparent, #000 1.75rem' : '#000, #000'
          }, ${overflow.end ? '#000 calc(100% - 1.75rem), transparent' : '#000, #000'})`,
        }
      : undefined

  return { attach: setElement, style, moreAtEnd: overflow.end }
}
