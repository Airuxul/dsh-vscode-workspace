import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { editorGuests, editorPages, editorPool } from '../src/client/editors.ts'
import type { Webview } from '../src/client/drag.ts'
import type { Context, ReactApi } from '../src/client/types.ts'
import { languageService } from '../src/host/server/platform/macos.ts'

test('a rotated server generation shares one live guest across repeated opens and sessions', async () => {
  const original = {
    root: '/game',
    account: 'cwd:/game',
    url: 'http://127.0.0.1:45123',
    generation: 'before',
  }
  let created = 0,
    disposed = 0
  const acquire = editorPool(
    (_, adopt) => ({ id: ++created, adopt }),
    () => disposed++,
  )
  const first = acquire(original)
  first.page.adopt('after')
  for (let i = 0; i < 10000; i++) {
    const tab = acquire({ ...original, generation: 'after' })
    assert.equal(tab.page, first.page)
    tab.release()
  }
  assert.equal(created, 1)
  first.release()
  await Promise.resolve()
  assert.equal(disposed, 1)
  const fresh = acquire({ ...original, generation: 'after' })
  assert.notEqual(fresh.page, first.page)
  fresh.release()
  await Promise.resolve()
  assert.equal(disposed, 2)
})

test('recognize only this project’s installed C# executables, including non-base profiles', () => {
  const dir = '/Users/me/Library/Application Support/DshVscodeWorkspace/abcdef'
  const token = dir + '/token'
  const exe =
    '/server/extensions/ms-dotnettools.csharp-11.10.7-darwin-arm64/.roslyn/Microsoft.CodeAnalysis.LanguageServer'
  assert.equal(languageService(dir + exe, token), 'Roslyn')
  assert.equal(languageService(dir + '/sets/0123456789abcdef' + exe, token), 'Roslyn')
  for (const path of [
    dir + '2' + exe,
    dir + exe + '-test',
    '/usr/bin/dotnet ' + dir + exe,
    '/Applications/Visual Studio Code.app' + exe,
  ])
    assert.equal(languageService(path, token), undefined)
})

function stub(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous)
    else Reflect.deleteProperty(globalThis, key)
  })
}

test('returning to a stale tab cannot dispose the replacement editor or release its server', async (t) => {
  const element = () => ({
    style: {},
    sandbox: { add() {} },
    append() {},
    replaceChildren() {},
    remove() {},
  })
  stub(t, 'document', { createElement: element })
  stub(t, 'window', {})
  const root = '/project'
  const url = 'http://127.0.0.1:45000'
  let session = 'A'
  let generation = 'first'
  const releases: string[] = []
  let shutdown!: () => void
  const ctx = {
    sidebarRight: { mounted: { getSnapshot: () => session } },
    effect(setup: () => () => void) {
      shutdown = setup()
    },
    connection: {
      rpc: {
        async call(_: string, op: string, body: { generation: string }) {
          if (op === 'release') releases.push(body.generation)
          else if (op === 'attach') {
            if (body.generation !== generation) return { ok: false, error: { message: 'stale' } }
            if (session === 'B') generation = 'second'
          }
          return { ok: true, value: { url, generation, autoStop: true } }
        },
      },
    },
  } as unknown as Context
  const guests = editorGuests()
  const acquire = editorPages(ctx, (key) => key, guests, element() as unknown as HTMLElement)
  const settle = () => new Promise<void>((done) => setImmediate(done))
  const a = acquire({ root, url, generation, account: 'session:A' })
  a.page.mount()
  await settle()
  const first = guests.get(root, url)
  assert.ok(first)
  session = 'B'
  const b = acquire({ root, url, generation, account: 'session:B' })
  b.page.mount()
  assert.equal(guests.get(root, url), first)
  await settle()
  const second = guests.get(root, url)
  assert.ok(second && second !== first)
  session = 'A'
  a.page.mount()
  await settle()
  assert.equal(a.page.host.textContent, 'unavailable')
  assert.equal(guests.get(root, url), second)
  assert.deepEqual(releases, ['first'])
  shutdown()
  assert.deepEqual(releases, ['first', 'second'])
  assert.equal(guests.get(root, url), undefined)
})

test('composer sleeps until a matching page mounts and stops on hide, close or disposal', async (t) => {
  let id = 0
  const timers = new Map<number, () => Promise<void>>()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  stub(t, 'document', doc)
  stub(
    t,
    'window',
    Object.assign(new EventTarget(), {
      __ModuleLoader__: { load() {} },
      setTimeout: (fn: () => Promise<void>) => {
        timers.set(++id, fn)
        return id
      },
      clearTimeout: (key: number) => timers.delete(key),
    }),
  )
  const { control } = await import('../src/client/index.ts')
  const tick = async () => {
    assert.equal(timers.size, 1)
    const [[key, fn]] = timers
    timers.delete(key)
    await fn()
  }
  const calls: string[] = []
  const origin = 'http://127.0.0.1:45123'
  const state = { running: false, root: '/game', origin, drop: false }
  const input = { state: { getSnapshot: () => ({ phase: 'plain' }) }, canInsertReferences: () => true }
  const scope = { get: () => ({ input: { for: () => input } }) }
  const ctx = {
    sessions: { scope: () => scope, binding: () => 'bound' },
    sidebarRight: { mounted: { getSnapshot: () => 'A', subscribe: () => () => {} } },
    connection: {
      rpc: {
        call: async (_: string, op: string) => {
          calls.push(op)
          return { ok: true, value: op === 'state' ? { ...state } : { packet: null } }
        },
      },
    },
  } as unknown as Context
  let dispose!: () => void
  const react = {
    createElement() {},
    useLayoutEffect() {},
    useState: (initial: unknown) => [initial, () => {}],
    useRef: (current: unknown) => ({ current }),
    useEffect: (init: () => () => void) => {
      dispose = init()
    },
  } as unknown as ReactApi
  const guests = editorGuests()
  const view = control(react, ctx, (key) => key, new EventTarget(), guests)
  view({ sessionId: 'A', useChat: () => new Map() })
  await tick()
  assert.deepEqual(calls, ['state'])
  assert.equal(timers.size, 0)
  state.running = true
  const detachOther = guests.mount('/other', origin)
  await tick()
  assert.equal(timers.size, 0)
  const first = guests.mount('/game', origin)
  state.drop = true
  let injected = 0
  const guest = Object.assign(new EventTarget(), {
    getURL: () => origin,
    executeJavaScript: async () => ++injected,
  }) as unknown as Webview
  const last = guests.mount('/game', origin, guest)
  first()
  await tick()
  await tick()
  assert.deepEqual(calls, ['state', 'state', 'state', 'pending', 'pending'])
  assert.equal(injected, 1)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(timers.size, 0)
  assert.equal(injected, 2)
  guest.dispatchEvent(new Event('dom-ready'))
  assert.equal(injected, 2)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await tick()
  assert.equal(calls.at(-1), 'pending')
  assert.equal(injected, 3)
  last()
  await tick()
  assert.equal(injected, 4)
  assert.equal(calls.at(-1), 'state')
  assert.equal(timers.size, 0)
  dispose()
  detachOther()
  assert.equal(timers.size, 0)
})
