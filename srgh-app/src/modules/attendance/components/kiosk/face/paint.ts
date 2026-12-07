/**
 * Gives the browser a chance to paint before the next heavy step (SGRH-130).
 *
 * Preparing each face model ends in a first inference that blocks the main
 * thread for one to three seconds (see warmUp.ts). Running them back to back
 * left the page frozen for the whole sequence; yielding between steps lets the
 * loading indicator, the clock and pending clicks get through.
 *
 * Waits for the next frame and then one more task, so the frame is actually
 * painted before the caller continues. requestAnimationFrame stops while the
 * tab is hidden (and on a sleeping iPad): a hidden tab only yields one task,
 * and a short timer always resolves it anyway, so a yield never stalls the
 * model load.
 */
const FALLBACK_MS = 50

export function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    let frame: number | undefined
    let afterFrame: ReturnType<typeof setTimeout> | undefined

    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(fallback)
      clearTimeout(afterFrame)
      if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frame)
      }
      resolve()
    }
    const fallback = setTimeout(finish, FALLBACK_MS)

    const canAnimate =
      typeof requestAnimationFrame === 'function' &&
      typeof document !== 'undefined' &&
      !document.hidden
    if (!canAnimate) {
      afterFrame = setTimeout(finish, 0)
      return
    }
    frame = requestAnimationFrame(() => {
      frame = undefined
      afterFrame = setTimeout(finish, 0)
    })
  })
}
