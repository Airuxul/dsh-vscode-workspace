import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { workspaceApi, workspaceTabKey } from '../src/client/api.ts'
import { citationLabel } from '../src/client/citations.ts'
import { parsePaths } from '../src/client/drag.ts'
import { editorLocaleScript, editorPool, openEditor } from '../src/client/editors.ts'
import { installShortcuts, recoverLease } from '../src/client/recovery.ts'
import { fileReference, packetReference, serialize, type Packet } from '../src/client/references.ts'
import { selectionReceiver } from '../src/client/selections.ts'
import type { Context, Input, Shortcuts } from '../src/client/types.ts'

test('Web reload defaults to English without replacing a chosen display language', () => {
  const origin = 'http://127.0.0.1:51000'
  const script = editorLocaleScript(origin)
  let reloads = 0
  const document = {
    cookie: '',
    getElementById: () => ({}),
    querySelector: () => false,
  }
  const load = (saved: string | null = null, page = origin) =>
    runInNewContext(script, {
      location: { origin: page, reload: () => reloads++ },
      localStorage: { getItem: () => saved },
      document,
    })
  load(null, 'https://example.com')
  assert.equal(document.cookie, '')
  load()
  assert.equal(document.cookie, 'vscode.nls.locale=en; Path=/; SameSite=Lax')
  load()
  assert.equal(reloads, 0)
  for (const locale of ['zh-cn', 'en']) {
    const cookie = `other=value; vscode.nls.locale=${locale}`
    document.cookie = cookie
    load(locale)
    assert.equal(document.cookie, cookie)
  }
  document.cookie = ''
  load('zh-cn')
  assert.match(document.cookie, /^vscode.nls.locale=zh-cn;/)
  assert.equal(reloads, 1)
  document.cookie = ''
  document.querySelector = () => true
  load()
  load()
  assert.equal(reloads, 2)
})

test('A and B keep their own sidebar slots but share one live editor until the last tab closes', async () => {
  let created = 0,
    disposed = 0
  const acquire = editorPool(
    () => ++created,
    () => disposed++,
  )
  const tabs = new Map<string, ReturnType<typeof acquire>>()
  let active = 'A'
  const ctx = {
    workspaces: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          items: [
            { path: 'C:/game', sessionIds: ['A', 'B'] },
            { path: 'C:/other', sessionIds: ['C'] },
          ],
        }),
      },
    },
    sidebarRight: {
      openContent(_kind: string, target: Parameters<typeof acquire>[0], { key }: { key: string }) {
        assert.equal(target.url, 'http://127.0.0.1:51000')
        const slot = active + key
        if (!tabs.has(slot)) tabs.set(slot, acquire(target))
      },
    },
  } as unknown as Context
  const url = 'http://127.0.0.1:51000/?folder=/C:/game&tkn=test'
  for (active of ['A', 'A', 'B', 'B', 'A']) openEditor(ctx, active, url, 'C:/game', 'one')
  assert.equal(tabs.size, 2)
  assert.equal(created, 1)
  active = 'C'
  openEditor(ctx, active, url, 'C:/game', 'one')
  assert.equal(created, 2)
  const [a, b, c] = tabs.values()
  assert.equal(a.page, b.page)
  assert.notEqual(a.page, c.page)
  const afterRestart = acquire({
    account: 'cwd:C:/game',
    root: 'C:/game',
    url: new URL(url).origin,
    generation: 'two',
  })
  assert.notEqual(afterRestart.page, a.page)
  afterRestart.release()
  a.release()
  assert.equal(disposed, 0)
  b.release()
  b.release()
  const remounted = acquire({
    account: 'cwd:C:/game',
    root: 'C:/game',
    url: new URL(url).origin,
    generation: 'one',
  })
  await Promise.resolve()
  assert.equal(remounted.page, a.page)
  assert.equal(disposed, 1)
  remounted.release()
  await Promise.resolve()
  assert.equal(disposed, 2)
  c.release()
  await Promise.resolve()
  assert.equal(disposed, 3)
})

test('sidebar startup allows time for extension installation without extending status requests', async (t) => {
  const deadlines: number[] = []
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    deadlines.push(ms)
    return new AbortController().signal
  })
  const api = workspaceApi(
    { call: async () => ({ ok: true, value: {} }) },
    'A',
    new AbortController().signal,
  )
  await api.open()
  await api.state()
  assert.deepEqual(deadlines, [360_000, 15_000])
})

test('sidebar reuses a server tab without keying on its token or sharing other ports', () => {
  const key = workspaceTabKey('http://127.0.0.1:51000/?folder=/C:/game&tkn=first')
  assert.equal(key, workspaceTabKey('http://127.0.0.1:51000/?tkn=second&folder=/C:/game'))
  assert.notEqual(key, workspaceTabKey('http://127.0.0.1:51001/'))
  assert.ok(!key.includes('first'))
})

const packet = (): Packet => ({
  id: 'packet1',
  title: 'a.ts:1-2',
  file: 'a.ts',
  startLine: 1,
  endLine: 2,
  root: 'C:\\My Project',
  lease: 'lease1',
  expires: Date.now() + 15000,
  claimUntil: Date.now() + 5000,
  text: '```\r\n中文\r\n',
  language: 'ts\n',
})

test('folder paths have one trailing slash within closing quotes', () => {
  const ref = fileReference({ absolute: 'C:\\My Project\\', name: 'My Project', isDirectory: true })
  assert.equal(ref.ref, '@"C:/My Project/"')
  assert.equal(ref.appearance, 'folder')
  const file = packetReference({ ...packet(), text: '', file: undefined, title: 'index.ts' })
  assert.equal(file.ref, '@"C:/My Project/index.ts"')
})

test('code chips serialize language, normalize CRLF and escape nested fences', () => {
  const ref = packetReference(packet())
  assert.equal(ref.label, 'a.ts L1-2')
  assert.equal(serialize(ref.ref), '@"C:/My Project/a.ts"\n\n````ts\n```\n中文\n````')
})

test('VS Code drag formats preserve source order and skip malformed entries', () => {
  assert.deepEqual(
    parsePaths({
      CodeFiles: 'broken',
      ResourceURLs: '["file:///C:/a%20b","file:///C:/a%20b","file:///D:/x"]',
    }),
    ['C:\\a b', 'D:\\x'],
  )
  assert.deepEqual(parsePaths({ CodeEditors: '[{"resource":{"path":"/D:/x"}}]' }), ['D:\\x'])
  assert.deepEqual(
    parsePaths({
      'application/vnd.code.uri-list':
        '# ignored\nfile://server/files/x\nvscode-remote://host/c%3A/test',
    }),
    ['\\\\server\\files\\x', 'c:\\test'],
  )
  assert.deepEqual(parsePaths({ 'text/plain': 'hello\nfile:///C:/%GG' }), [])
})

test('VS Code drag formats accept macOS file URLs and POSIX paths', () => {
  assert.deepEqual(parsePaths({ 'text/uri-list': 'file:///Users/alice/My%20Project/a.ts' }), [
    '/Users/alice/My Project/a.ts',
  ])
  assert.deepEqual(parsePaths({ 'text/plain': '/Users/alice/My Project/a.ts' }), [
    '/Users/alice/My Project/a.ts',
  ])
})

test('citation labels use the workspace path style, not the browser OS', () => {
  assert.equal(citationLabel('/Users/Game/A.cs', '/Users/Game'), 'A.cs')
  assert.equal(citationLabel('/Users/game/A.cs', '/Users/Game'), '/Users/game/A.cs')
  assert.equal(citationLabel('/Users/Game2/A.cs', '/Users/Game'), '/Users/Game2/A.cs')
  assert.equal(citationLabel('C:/game/A.cs', 'c:\\Game'), 'A.cs')
  assert.equal(citationLabel('\\\\SERVER\\Game\\A.cs', '//server/game'), 'A.cs')
})

test('RPC scopes claims to session and acknowledges the exact lease', async () => {
  const calls: unknown[] = []
  const api = workspaceApi(
    {
      async call(endpoint, method, body) {
        calls.push([endpoint, method, body])
        return { ok: true, value: { packet: null } }
      },
    },
    's',
    new AbortController().signal,
  )
  assert.deepEqual(await api.pending(), { packet: null })
  await api.ack(packet(), 'accepted')
  assert.deepEqual(calls, [
    ['/dsh-vscode-workspace', 'pending', { sessionId: 's' }],
    [
      '/dsh-vscode-workspace',
      'ack',
      { sessionId: 's', id: 'packet1', lease: 'lease1', result: 'accepted' },
    ],
  ])
})

function input(add: () => boolean): Input {
  return {
    state: { getSnapshot: () => ({ phase: 'plain' }), subscribe: () => () => {} },
    addReferences: add,
    focus() {},
    canInsertReferences: () => true,
    notify() {},
  }
}

test('lost receipt retries acknowledgement without duplicate draft insertions', async () => {
  const receive = selectionReceiver()
  const p = packet()
  let inserts = 0
  const target = input(() => ++inserts > 0)
  const acks: string[] = []
  const run = () =>
    receive(
      {
        pending: async () => ({ packet: p }),
        async ack(item, status) {
          acks.push(item.lease + status)
          if (acks.length === 1) throw Error('offline')
        },
      },
      p.root,
      target,
      () => true,
      () => {},
    )
  await assert.rejects(run, /offline/)
  p.lease = 'lease2'
  await run()
  assert.equal(inserts, 1)
  assert.deepEqual(acks, ['lease1accepted', 'lease2accepted'])
})

test('empty, expired, mismatched and switched-session responses never edit drafts', async () => {
  const receive = selectionReceiver()
  const p = packet()
  const acks: string[] = []
  for (const item of [null, { ...p, expires: 0 }, { ...p, claimUntil: 0 }, { ...p, root: 'other' }, p]) {
    let current = true
    await receive(
      {
        async pending() {
          current = false
          return { packet: item }
        },
        async ack(_, status) {
          acks.push(status)
        },
      },
      p.root,
      input(() => assert.fail()),
      () => current,
      () => assert.fail(),
    )
  }
  assert.deepEqual(acks, ['failed'])
})

test('native suppression follows visible VS Code focus on every desktop platform', (t) => {
  for (const platform of ['windows', 'macos', 'linux'] as const) {
    const calls: boolean[] = []
    const origin = 'http://127.0.0.1:51000'
    let url = 'about:blank'
    let hidden = false
    const view = {
      matches: () => true,
      dataset: { vscodeOrigin: origin },
      parentElement: {},
      closest: () => hidden,
      getURL: () => url,
    }
    const doc = Object.assign(new EventTarget(), { activeElement: null as typeof view | null })
    const win = Object.assign(new EventTarget(), { localStorage: { getItem: () => null } })
    let changed!: () => void
    class Observer {
      constructor(callback: () => void) {
        changed = callback
      }
      observe() {}
      disconnect() {}
    }
    for (const [name, value] of Object.entries({
      document: doc,
      window: win,
      MutationObserver: Observer,
    })) {
      const old = Object.getOwnPropertyDescriptor(globalThis, name)
      Object.defineProperty(globalThis, name, { value, configurable: true })
      t.after(() => {
        if (old) Object.defineProperty(globalThis, name, old)
        else Reflect.deleteProperty(globalThis, name)
      })
    }
    let subscriptions = 0
    const dispose = installShortcuts({
      runtime: 'desktop',
      platform,
      config: {
        subscribe() {
          subscriptions++
          return () => {}
        },
        getSnapshot: () => ({ status: 'ready', revision: 1 }),
      },
      async edit() {
        assert.fail('must not rewrite bindings')
      },
      async recording(active) {
        calls.push(active)
      },
    })
    assert.equal(subscriptions, platform === 'windows' ? 1 : 0)
    doc.activeElement = view
    doc.dispatchEvent(new Event('focus'))
    assert.deepEqual(calls, [])
    url = origin + '/'
    doc.dispatchEvent(new Event('dom-ready'))
    doc.dispatchEvent(new Event('focus'))
    assert.deepEqual(calls, [true], platform)
    hidden = true
    changed()
    hidden = false
    changed()
    doc.activeElement = null
    doc.dispatchEvent(new Event('blur'))
    assert.deepEqual(calls, [true, false, true, false], platform)
    // Real Electron trace: host blur, then webview focus with its internal frame active.
    win.dispatchEvent(new Event('blur'))
    doc.activeElement = view
    Object.assign(view, { shadowRoot: { activeElement: { matches: () => false } } })
    win.dispatchEvent(new Event('blur'))
    doc.dispatchEvent(new Event('focus'))
    changed()
    assert.deepEqual(calls, [true, false, true, false, true], `${platform}: inner guest focus`)
    url = 'http://127.0.0.1:51001/'
    doc.dispatchEvent(new Event('did-navigate'))
    assert.equal(calls.at(-1), false, 'navigation away releases interception suppression')
    url = origin + '/'
    doc.dispatchEvent(new Event('dom-ready'))
    assert.equal(calls.at(-1), true)
    doc.activeElement = null
    win.dispatchEvent(new Event('focus'))
    doc.dispatchEvent(new Event('blur'))
    assert.equal(calls.at(-1), false, 'returning to DSH restores native shortcuts')
    calls.length = 0
    doc.activeElement = view
    doc.dispatchEvent(new Event('focus'))
    win.dispatchEvent(new Event('blur'))
    win.dispatchEvent(new Event('focus'))
    dispose()
    doc.dispatchEvent(new Event('focus'))
    assert.deepEqual(calls, [true, false, true, false], platform)
  }
})

test('legacy recovery restores only null overrides and retains failed leases', async () => {
  let raw: string | null = JSON.stringify({
    version: 1,
    owner: 'old',
    entries: {
      userEdited: { hadOverride: false },
      parked: { hadOverride: false },
    },
  })
  const storage = {
    getItem: () => raw,
    removeItem: () => {
      raw = null
    },
    setItem: (_: string, v: string) => {
      raw = v
    },
  }
  const changes: object[] = []
  const shortcuts: Shortcuts = {
    runtime: 'desktop',
    platform: 'windows',
    config: {
      subscribe: () => () => {},
      getSnapshot: () => ({
        status: 'ready',
        revision: 1,
        document: { profiles: { 'desktop:windows': { userEdited: { code: 'KeyE' }, parked: null } } },
      }),
    },
    async edit(change) {
      changes.push(change)
      return { status: changes.length === 1 ? 'stale' : 'saved' }
    },
  }
  const signal = new AbortController().signal
  await recoverLease(shortcuts, storage, signal)
  assert.deepEqual(Object.keys(JSON.parse(raw).entries), ['parked'])
  await recoverLease(shortcuts, storage, signal)
  assert.equal(raw, null)
  assert.deepEqual(changes, Array(2).fill({ type: 'reset', id: 'parked' }))
})
