import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceApi, workspaceTabKey } from '../src/client/api.ts'
import { parsePaths } from '../src/client/drag.ts'
import { editorPool, openEditor } from '../src/client/editors.ts'
import { editorShortcutLease, recoverLease } from '../src/client/recovery.ts'
import { fileReference, packetReference, serialize, type Packet } from '../src/client/references.ts'
import { selectionReceiver } from '../src/client/selections.ts'
import type { Context, Input, Shortcuts } from '../src/client/types.ts'

test('A and B keep their own sidebar slots but share one live editor until the last tab closes', () => {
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
      openContent(_kind: string, target: { url: string; account: string }, { key }: { key: string }) {
        const slot = active + key
        if (!tabs.has(slot)) tabs.set(slot, acquire(target))
      },
    },
  } as unknown as Context
  const url = 'http://127.0.0.1:51000/?folder=/C:/game&tkn=test'
  for (active of ['A', 'A', 'B', 'B', 'A']) openEditor(ctx, active, url)
  assert.equal(tabs.size, 2)
  assert.equal(created, 1)
  active = 'C'
  openEditor(ctx, active, url)
  assert.equal(created, 2)
  const [a, b, c] = tabs.values()
  assert.equal(a.page, b.page)
  assert.notEqual(a.page, c.page)
  a.release()
  assert.equal(disposed, 0)
  b.release()
  assert.equal(disposed, 1)
  c.release()
  assert.equal(disposed, 2)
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

test('Ctrl+B and Ctrl+P use fresh revisions and restore both bindings after rapid blur', async () => {
  const binding = { code: 'KeyP', modifiers: ['control'] }
  for (const custom of [false, true]) {
    const overrides: Record<string, unknown> = custom ? { quick: binding } : {}
    let raw: string | null = null
    const changes: string[] = []
    const update = editorShortcutLease({
      runtime: 'desktop', platform: 'windows',
      catalog: { subscribe: () => () => {}, getSnapshot: () => [
        { id: 'palette', binding: { ...binding, modifiers: ['control', 'shift'] } },
        { id: 'pair', binding: { ...binding, secondCode: 'KeyQ' } },
        { id: 'right', binding: { code: 'KeyB', modifiers: ['control', 'alt'] } },
        { id: 'sidebar', binding: { ...binding, code: 'KeyB' } },
        { id: 'quick', binding },
      ] },
      config: { subscribe: () => () => {}, getSnapshot: () => ({
        status: 'ready', revision: changes.length, document: { profiles: { 'desktop:windows': overrides } },
      }) },
      async edit(change, revision) {
        await Promise.resolve()
        assert.equal(revision, changes.length)
        changes.push(change.id)
        if (change.type === 'reset') delete overrides[change.id]
        else overrides[change.id] = change.binding
        return { status: 'saved' }
      },
    }, {
      getItem: () => raw,
      setItem: (_, value) => { raw = value },
      removeItem: () => { raw = null },
    })
    const focused = update(true)
    const blurred = update(false)
    await focused
    assert.deepEqual(overrides, { sidebar: null, quick: null })
    await blurred
    assert.deepEqual(changes, ['sidebar', 'quick', 'sidebar', 'quick'])
    assert.deepEqual(overrides, custom ? { quick: binding } : {})
    assert.equal(raw, null)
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
