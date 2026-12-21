import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import test, { type TestContext } from 'node:test'
import { enqueue, listen, waitForReceipt } from '../src/bridge/queue.ts'
import { editorCommand } from '../src/host/commands.ts'
import { apply, inspectFiles } from '../src/host/index.ts'
import { sendCommand } from '../src/host/ipc.ts'
import { pending, acknowledge } from '../src/host/selections.ts'
import { exclusive } from '../src/host/workspace.ts'
import { inside } from '../src/shared/paths.ts'

function fixture(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-host-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'root'),
    queue = path.join(base, 'requests')
  fs.mkdirSync(root)
  fs.mkdirSync(queue)
  fs.writeFileSync(path.join(root, 'a.ts'), 'hello')
  return { root, queue }
}

test('drop and editor reject paths outside the real root, including junctions', (t) => {
  const { root, queue } = fixture(t)
  fs.writeFileSync(path.join(queue, 'outside'), '')
  fs.symlinkSync(queue, path.join(root, 'link'), 'junction')
  for (const file of ['link/outside', '../requests/outside']) {
    assert.throws(() => inside(root, file))
    assert.throws(() => inspectFiles(root, [file]))
  }
  assert.equal(inspectFiles(root, ['a.ts', 'a.ts']).files.length, 1)
})

test('named parameters never shift missing positions', (t) => {
  const { root } = fixture(t)
  assert.throws(() => editorCommand(root, { action: 'definition', file: 'a.ts', column: 3 }))
  assert.throws(() => editorCommand(root, { action: 'locations', items: [] }))
  assert.deepEqual(editorCommand(root, { action: 'open', file: 'a.ts' }), {
    action: 'open',
    file: 'a.ts',
    line: 1,
  })
})

test('selection ownership survives a lease renewal and stale acknowledgements fail', async (t) => {
  const w = fixture(t)
  const receipt = enqueue(w.queue, w.root, { title: 'a.ts', text: '' })
  const now = Date.now()
  const first = pending(w, 'A', now)
  assert.ok(first)
  assert.equal(pending(w, 'B', now + 5100), null)
  const next = pending(w, 'A', now + 5100)
  assert.ok(next)
  assert.notEqual(first.lease, next.lease)
  assert.throws(() => acknowledge(w, 'A', { ...first, result: 'accepted' }, now + 5100))
  assert.throws(() => acknowledge(w, 'B', { ...next, result: 'accepted' }, now + 5100))
  acknowledge(w, 'A', { ...next, result: 'accepted' }, now + 5100)
  assert.equal(await waitForReceipt(receipt), 'accepted')
  assert.equal(pending(w, 'A'), null)
})

test('expired selections and invalid file references never reach the client', (t) => {
  const w = fixture(t)
  enqueue(w.queue, w.root, { title: '../a.ts', text: '' })
  assert.equal(pending(w, 'A'), null)
  const packet = enqueue(w.queue, w.root, { title: 'a.ts', text: '' })
  assert.equal(pending(w, 'A', packet.expires), null)
  assert.deepEqual(fs.readdirSync(w.queue), [])
})

test('host and bridge exchange one typed command through real files', async (t) => {
  const w = fixture(t)
  const watcher = listen(w.queue, async (request) => ({ root: request.root, action: request.action }))
  try {
    assert.deepEqual(await sendCommand(w, { action: 'active' }), {
      ok: true,
      root: w.root,
      action: 'active',
    })
  } finally {
    watcher.dispose()
  }
  assert.deepEqual(fs.readdirSync(w.queue), [])
})

test('conflicting operations are rejected, failed operations release their lock', async (t) => {
  const { root } = fixture(t)
  await assert.rejects(
    exclusive(root, async () => {
      await assert.rejects(
        exclusive(root, async () => 1),
        /in progress/,
      )
      throw Error('failed')
    }),
    /failed/,
  )
  assert.equal(await exclusive(root, async () => 2), 2)
})

test('RPC only serves owner requests for a live session and uses its working directory', async (t) => {
  const { root } = fixture(t)
  type Host = Parameters<typeof apply>[0]
  let handler!: Parameters<Host['connection']['rpc']['intercept']>[2]
  apply({
    effect: (setup) => {
      setup()
    },
    tools: { register: () => () => {} },
    sessions: { get: (id) => (id === 'session' ? {} : undefined) },
    workingDirectory: { get: () => root },
    connection: {
      rpc: {
        intercept: (channel, matches, h) => {
          assert.equal(channel, '/api')
          assert.ok(!matches('unrelated'))
          handler = h
          return () => {}
        },
      },
    },
  })
  const call = (kind: string, sessionId: string) =>
    handler(
      'dsh-vscode-workspace/workspace-files',
      { sessionId, root: 'ignored', paths: ['a.ts'] },
      new AbortController().signal,
      { principal: { kind } },
    )
  assert.match(JSON.stringify(await call('guest', 'session')), /requires an owner/)
  assert.match(JSON.stringify(await call('owner', 'missing')), /no longer available/)
  assert.deepEqual(await call('owner', 'session'), {
    ok: true,
    value: inspectFiles(fs.realpathSync.native(root), ['a.ts']),
  })
})
