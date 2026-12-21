import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceApi } from '../src/client/api.ts'
import { parsePaths } from '../src/client/drag.ts'
import { recoverLease } from '../src/client/recovery.ts'
import { fileReference, packetReference, serialize, type Packet } from '../src/client/references.ts'
import { selectionReceiver } from '../src/client/selections.ts'
import type { Input, Shortcuts } from '../src/client/types.ts'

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
    ['/api', 'dsh-vscode-workspace/pending', { sessionId: 's' }],
    [
      '/api',
      'dsh-vscode-workspace/ack',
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
