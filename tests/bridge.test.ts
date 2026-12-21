import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { consume, enqueue, installedSettings, waitForReceipt } from '../src/bridge/queue.ts'
import { selectionLifetimeMs } from '../src/shared/protocol.ts'

function temporaryDirectory(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('the installed manifest binds every profile to the workspace queue', (t) => {
  const root = temporaryDirectory(t)
  const queue = path.join(root, 'requests')
  for (const base of [root, path.join(root, 'sets', 'unity')]) {
    const extension = path.join(base, 'server', 'extensions', 'bridge')
    fs.mkdirSync(extension, { recursive: true })
    const file = path.join(extension, 'package.json')
    fs.writeFileSync(
      file,
      JSON.stringify({
        dshWorkspaceQueue: queue,
        contributes: { configurationDefaults: { 'window.title': 'Unity' } },
      }),
    )
    assert.deepEqual(installedSettings(extension), { queue, layoutKeys: ['window.title'] })
    fs.writeFileSync(file, JSON.stringify({ dshWorkspaceQueue: '../requests' }))
    assert.throws(() => installedSettings(extension), /absolute/)
  }
})

test('selection and receipt share one deadline and preserve the original payload', async (t) => {
  const root = temporaryDirectory(t)
  const data = {
    title: 'Hello.ts:1',
    file: 'Hello.ts',
    startLine: 1,
    endLine: 1,
    language: 'typescript',
    text: 'hello',
  }
  const now = Date.now()
  const packet = enqueue(root, root, data)
  const id = path.basename(packet.receipt, '.receipt')
  assert.ok(
    packet.expires >= now + selectionLifetimeMs && packet.expires <= Date.now() + selectionLifetimeMs,
  )
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, id + '.selection'), 'utf8')), {
    id,
    root,
    ...data,
    expires: packet.expires,
  })
  fs.writeFileSync(packet.receipt, JSON.stringify({ result: 'accepted' }))
  assert.equal(await waitForReceipt(packet), 'accepted')
  assert.equal(fs.existsSync(packet.receipt), false)
  assert.equal(await waitForReceipt({ ...packet, expires: 0 }), 'expired')
})

test('expired requests never execute and late results leave no reply', async (t) => {
  const root = temporaryDirectory(t)
  const file = path.join(root, 'editor.request')
  const write = (expires: number) =>
    fs.writeFileSync(file, JSON.stringify({ root, action: 'active', expires }))
  let calls = 0
  write(0)
  await consume(file, async () => {
    calls++
    return {}
  })
  assert.equal(calls, 0)
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  write(2000)
  await consume(file, async () => {
    calls++
    t.mock.timers.tick(1000)
    return {}
  })
  assert.equal(calls, 1)
  assert.deepEqual(fs.readdirSync(root), [])
})

test('a single reader handles a request and publishes its error as an atomic reply', async (t) => {
  const root = temporaryDirectory(t)
  const file = path.join(root, 'editor.request')
  fs.writeFileSync(file, JSON.stringify({ root, action: 'active', expires: Date.now() + 15000 }))
  let calls = 0
  const run = () =>
    consume(file, async () => {
      calls++
      throw Error('No editor')
    })
  await Promise.all([run(), run()])
  assert.equal(calls, 1)
  assert.deepEqual(JSON.parse(fs.readFileSync(file + '.reply', 'utf8')), {
    ok: false,
    error: 'No editor',
  })
})
