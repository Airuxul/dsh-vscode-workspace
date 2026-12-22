import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { followAnchor } from '../src/client/placement.ts'

function fixture(t: TestContext, sliding = false) {
  const frames = new Map<number, () => void>()
  let seq = 0,
    mounts = 0,
    left = 900,
    widthWrites = 0
  const dock = Object.assign(new EventTarget(), {
    dataset: { dockkitHost: 'dock' },
    getAnimations: () => (sliding ? [{ transitionProperty: 'transform', playState: 'running' }] : []),
  })
  const anchor = {
    closest: () => dock,
    getBoundingClientRect: () => ({ left, top: 20, width: 500, height: 700 }),
  }
  const style = new Proxy({} as Record<string, string>, {
    set(target, key: string, value: string) {
      if (key === 'width') widthWrites++
      target[key] = value
      return true
    },
  })
  const host = { style, hidden: true }
  const globals = {
    window: new EventTarget(),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame(fn: () => void) {
      frames.set(++seq, fn)
      return seq
    },
    cancelAnimationFrame(id: number) {
      frames.delete(id)
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  const dispose = followAnchor(
    anchor as unknown as HTMLElement,
    host as unknown as HTMLElement,
    () => mounts++,
  )
  return {
    frames,
    host,
    dispose,
    mounts: () => mounts,
    widthWrites: () => widthWrites,
    transition(type: string, propertyName = 'transform') {
      dock.dispatchEvent(Object.assign(new Event(type), { propertyName }))
    },
    tick(x: number) {
      left = x
      const callbacks = [...frames.values()]
      frames.clear()
      for (const fn of callbacks) fn()
    },
  }
}

test('a transform-only slide tracks intermediate positions without resizing or mounting a guest', (t) => {
  const view = fixture(t, true)
  view.tick(720)
  assert.equal(view.host.style.transform, 'translate3d(720px, 20px, 0px)')
  view.tick(540)
  assert.equal(view.host.style.transform, 'translate3d(540px, 20px, 0px)')
  assert.equal(view.mounts(), 0)
  view.transition('transitionend')
  view.tick(400)
  assert.equal(view.mounts(), 1)
  assert.equal(view.widthWrites(), 1)
  assert.equal(view.frames.size, 0)
  view.dispose()
})

test('no motion mounts promptly, cancellation settles, and disposal stops tracking', (t) => {
  const view = fixture(t)
  view.tick(400)
  assert.equal(view.mounts(), 1)
  view.transition('transitionrun', 'opacity')
  assert.equal(view.frames.size, 0)
  view.transition('transitionrun')
  view.tick(500)
  view.transition('transitioncancel')
  view.tick(410)
  assert.equal(view.frames.size, 0)
  assert.equal(view.mounts(), 1)
  view.transition('transitionrun')
  view.dispose()
  view.transition('transitionend')
  assert.equal(view.frames.size, 0)
  assert.equal(view.host.hidden, true)
})
