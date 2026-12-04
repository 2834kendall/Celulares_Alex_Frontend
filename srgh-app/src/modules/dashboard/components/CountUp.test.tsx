import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CountUp } from './CountUp'

function setupAnimationMocks({
  reducedMotion = false,
  hidden = false,
  startNow = 1000,
}: {
  reducedMotion?: boolean
  hidden?: boolean
  startNow?: number
} = {}) {
  const matchMedia = vi.fn(() => ({ matches: reducedMotion }))
  vi.stubGlobal('matchMedia', matchMedia)

  let nextId = 1
  const queue: Array<{ id: number; callback: FrameRequestCallback }> = []
  const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = nextId++
    queue.push({ id, callback })
    return id
  })
  const cancelAnimationFrame = vi.fn()
  vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)

  vi.spyOn(performance, 'now').mockReturnValue(startNow)
  if (hidden) {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  }

  return {
    matchMedia,
    requestAnimationFrame,
    cancelAnimationFrame,
    runNextFrame: (timestamp: number) => {
      const next = queue.shift()
      if (!next) throw new Error('No animation frame queued')
      next.callback(timestamp)
      return next.id
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('CountUp', () => {
  it('animates from 0 to the target value with ease-out and stops at completion', () => {
    const { requestAnimationFrame, runNextFrame } = setupAnimationMocks({ startNow: 1000 })

    render(<CountUp value={100} />)
    const span = screen.getByText('100')
    expect(span).toHaveClass('tabular-nums')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1)

    runNextFrame(1000)
    expect(span.textContent).toBe('0')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2)

    // At 50% duration (350ms of 700ms), ease-out cubic reaches 1 - 0.5^3 = 0.875 -> 88
    runNextFrame(1350)
    expect(span.textContent).toBe('88')
    expect(Number(span.textContent)).toBeGreaterThan(50)
    expect(requestAnimationFrame).toHaveBeenCalledTimes(3)

    runNextFrame(1700)
    expect(span.textContent).toBe('100')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(3)
  })

  it('skips animation and renders the final value when reduced motion is enabled', () => {
    const { matchMedia, requestAnimationFrame } = setupAnimationMocks({ reducedMotion: true })

    render(<CountUp value={42} />)
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
    expect(screen.getByText('42')).toBeInTheDocument()
    expect(requestAnimationFrame).not.toHaveBeenCalled()
  })

  it('skips animation when the document is hidden', () => {
    const { requestAnimationFrame } = setupAnimationMocks({ hidden: true })

    render(<CountUp value={25} />)
    expect(screen.getByText('25')).toBeInTheDocument()
    expect(requestAnimationFrame).not.toHaveBeenCalled()
  })

  it.each([0, -5])('does not animate non-positive value %s', (value) => {
    const { requestAnimationFrame } = setupAnimationMocks()

    render(<CountUp value={value} />)
    expect(screen.getByText(String(value))).toBeInTheDocument()
    expect(requestAnimationFrame).not.toHaveBeenCalled()
  })

  it('cancels the pending animation frame and restores the final value on unmount', () => {
    const { cancelAnimationFrame, runNextFrame } = setupAnimationMocks({ startNow: 1000 })

    const { unmount } = render(<CountUp value={100} />)
    const span = screen.getByText('100')

    runNextFrame(1000)
    expect(span.textContent).toBe('0')

    unmount()
    expect(cancelAnimationFrame).toHaveBeenCalledWith(2)
    expect(span.textContent).toBe('100')
  })
})
