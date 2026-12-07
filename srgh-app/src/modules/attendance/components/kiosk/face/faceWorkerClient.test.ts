import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  abandonFaceWorker,
  getFaceWorker,
  inWorkerOr,
  resetFaceWorkerForTests,
  setFaceWorkerFactory,
} from './faceWorkerClient'

/**
 * SGRH-130: the worker is an optimization. Any problem with it falls back to
 * the main thread, for that call and every later one.
 */
type Reply = (data: unknown) => void

class FakeWorker {
  static instances: FakeWorker[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: { message: string; preventDefault?: () => void }) => void) | null = null
  onmessageerror: (() => void) | null = null
  posted: { message: { id: number; type: string }; transfer: Transferable[] }[] = []
  terminated = false
  constructor() {
    FakeWorker.instances.push(this)
  }
  postMessage(message: { id: number; type: string }, transfer: Transferable[] = []) {
    this.posted.push({ message, transfer })
  }
  terminate() {
    this.terminated = true
  }
  reply: Reply = (data) => this.onmessage?.({ data })
}

beforeEach(() => {
  FakeWorker.instances = []
  resetFaceWorkerForTests()
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('createImageBitmap', vi.fn())
  setFaceWorkerFactory(() => new (globalThis.Worker as unknown as typeof FakeWorker)() as never)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('getFaceWorker', () => {
  it('creates one worker and reuses it', () => {
    expect(getFaceWorker()).toBe(getFaceWorker())
    expect(FakeWorker.instances).toHaveLength(1)
  })

  it('is off without OffscreenCanvas (older Safari/iPad)', () => {
    vi.stubGlobal('OffscreenCanvas', undefined)
    expect(getFaceWorker()).toBeNull()
  })

  it('is off with NEXT_PUBLIC_FACE_WORKER=off', () => {
    vi.stubEnv('NEXT_PUBLIC_FACE_WORKER', 'off')
    expect(getFaceWorker()).toBeNull()
  })

  it('stays off once abandoned, and frees the worker', async () => {
    const worker = getFaceWorker()!
    const pending = worker.call({ type: 'face:load' })
    abandonFaceWorker()
    expect(getFaceWorker()).toBeNull()
    expect(FakeWorker.instances[0].terminated).toBe(true)
    await expect(pending).rejects.toThrow('abandoned')
  })

  it('is off without createImageBitmap', () => {
    vi.stubGlobal('createImageBitmap', undefined)
    expect(getFaceWorker()).toBeNull()
  })
})

describe('inWorkerOr', () => {
  it('runs in the worker and returns its answer', async () => {
    const local = vi.fn()
    const result = inWorkerOr(
      (worker) => worker.call<number>({ type: 'spoof', tensor: new Float32Array(1) }),
      local
    )
    const worker = FakeWorker.instances[0]
    worker.reply({ id: worker.posted[0].message.id, ok: true, value: 0.97 })

    await expect(result).resolves.toBe(0.97)
    expect(local).not.toHaveBeenCalled()
  })

  it('falls back to the page when the worker reports an error, and stays there', async () => {
    const local = vi.fn().mockResolvedValue('local')
    const result = inWorkerOr((worker) => worker.call({ type: 'embed:load' }), local)
    const worker = FakeWorker.instances[0]
    worker.reply({ id: worker.posted[0].message.id, ok: false, error: 'WebGL lost' })

    await expect(result).resolves.toBe('local')
    expect(getFaceWorker()).toBeNull()
  })

  it('falls back to the page when the worker crashes', async () => {
    const local = vi.fn().mockResolvedValue('local')
    const result = inWorkerOr((worker) => worker.call({ type: 'spoof:load' }), local)
    const worker = FakeWorker.instances[0]
    worker.onerror?.({ message: 'boom', preventDefault: () => {} })

    await expect(result).resolves.toBe('local')
    expect(worker.terminated).toBe(true)
  })

  it('falls back to the page when a run hangs', async () => {
    vi.useFakeTimers()
    const local = vi.fn().mockResolvedValue(0.5)
    const result = inWorkerOr(
      (worker) => worker.call({ type: 'spoof', tensor: new Float32Array(1) }),
      local
    )

    await vi.advanceTimersByTimeAsync(10_000)
    await expect(result).resolves.toBe(0.5)
    expect(FakeWorker.instances[0].terminated).toBe(true)
  })

  it('runs on the page when there is no worker', async () => {
    vi.stubGlobal('Worker', undefined)
    await expect(
      inWorkerOr(
        async () => 'worker',
        async () => 'local'
      )
    ).resolves.toBe('local')
  })

  it('transfers the buffers it is given', async () => {
    const tensor = new Float32Array(4)
    void inWorkerOr(
      (worker) => worker.call({ type: 'spoof', tensor }, [tensor.buffer]),
      async () => null
    )
    expect(FakeWorker.instances[0].posted[0].transfer).toEqual([tensor.buffer])
  })
})
