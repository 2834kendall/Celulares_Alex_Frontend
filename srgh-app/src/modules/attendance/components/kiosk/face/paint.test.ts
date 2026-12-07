import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { yieldToPaint } from './paint'

describe('yieldToPaint', () => {
  let frames: FrameRequestCallback[]

  beforeEach(() => {
    vi.useFakeTimers()
    frames = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('resolves after the next frame has been painted', async () => {
    const done = vi.fn()
    void yieldToPaint().then(done)

    expect(frames).toHaveLength(1)
    frames[0](0)
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('never stalls when no frame comes (hidden tab, sleeping tablet)', async () => {
    const done = vi.fn()
    void yieldToPaint().then(done)

    await vi.advanceTimersByTimeAsync(49)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('skips the frame wait while the tab is hidden', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const done = vi.fn()
    void yieldToPaint().then(done)

    expect(frames).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toHaveBeenCalledTimes(1)
  })
})
