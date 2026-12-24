import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { listen } from '../src/bridge/queue.ts'
import { citationCommand } from '../src/host/citation.ts'
import { apply } from '../src/host/index.ts'
import { ServerManager } from '../src/host/server/index.ts'
import { isCodeFile } from '../src/shared/citation.ts'

function fixture(t: TestContext) {
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'citation-')))
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }))
  const root = path.join(repo, 'Client')
  const file = 'Assets/有 空格.CS'
  fs.mkdirSync(path.join(root, 'Assets'), { recursive: true })
  fs.mkdirSync(path.join(root, 'ProjectSettings'))
  fs.writeFileSync(path.join(root, 'ProjectSettings/ProjectVersion.txt'), '')
  fs.writeFileSync(path.join(repo, '.git'), 'gitdir: worktree')
  fs.writeFileSync(path.join(root, file), 'one\ntwo\nthree')
  return { repo, root, file }
}

test('citations resolve absolute, workspace and repository links to the same open command', (t) => {
  const { root, file } = fixture(t)
  for (const input of [path.join(root, file), file, `Client\\${file}`, `./${file}`]) {
    const body = { root, file: input }
    const target = { action: 'open', file }
    assert.deepEqual(citationCommand(root, body), target)
    assert.deepEqual(citationCommand(root, { ...body, line: 2 }), { ...target, line: 2 })
    assert.deepEqual(citationCommand(root, { ...body, line: 1, endLine: 3 }), {
      ...target,
      line: 1,
      endLine: 3,
    })
  }
})

test('citations reject invalid positions, non-code, traversal, junction escapes and stale roots', (t) => {
  const { repo, root, file } = fixture(t)
  fs.writeFileSync(path.join(repo, 'outside.cs'), '')
  fs.writeFileSync(path.join(root, 'readme.md'), '')
  fs.mkdirSync(path.join(root, 'folder.ts'))
  fs.symlinkSync(repo, path.join(root, 'escape'), 'junction')
  for (const input of [
    '../outside.cs',
    'escape/outside.cs',
    path.join(repo, 'outside.cs'),
    `../Client/${file}`,
    'readme.md',
    'folder.ts',
    'missing.ts',
    'https://example.com/file.ts',
    'file.ts:other.cs',
    '//host/share/x.cs',
  ])
    assert.throws(() => citationCommand(root, { root, file: input }))
  for (const extra of [
    { root: root + '/' },
    { line: null },
    { line: 0 },
    { line: 1.5 },
    { line: '1' },
    { endLine: 1 },
    { line: 2, endLine: 1 },
    { line: 1, endLine: Number.MAX_SAFE_INTEGER + 1 },
  ])
    assert.throws(() => citationCommand(root, { root, file, ...extra }))
  assert.equal(isCodeFile('src/foo.d.ts'), true)
  assert.equal(isCodeFile('foo.cs.png'), false)
})

test('owner RPC binds the resolved session root and waits for a cold bridge', async (t) => {
  const { repo, root, file } = fixture(t)
  const queue = path.join(repo, 'queue')
  fs.mkdirSync(queue)
  type Host = Parameters<typeof apply>[0]
  let handler!: Parameters<Host['connection']['rpc']['handle']>[1]
  apply({
    effect: (setup) => {
      setup()
    },
    tools: { register: () => () => {} },
    sessions: { get: (id) => (id === 'current' ? {} : undefined) },
    workingDirectory: { get: () => root },
    connection: {
      rpc: {
        handle: (_, h) => {
          handler = h
          return () => {}
        },
      },
    },
  })
  const call = (kind: string, expected: string) =>
    handler(
      'citation',
      {
        sessionId: 'current',
        root: expected,
        file,
        line: 2,
        endLine: 3,
      },
      AbortSignal.timeout(3000),
      { principal: { kind } },
    )
  const url = t.mock.method(ServerManager.prototype, 'url', async () => null)
  const prepare = (file: string) =>
    handler('citation-url', { sessionId: 'current', file }, AbortSignal.timeout(3000), {
      principal: { kind: 'owner' },
    })
  assert.match(JSON.stringify(await prepare('other.md')), /source code/)
  assert.equal(url.mock.callCount(), 0)
  assert.deepEqual(await prepare(file), {
    ok: true,
    value: { root, url: null, links: true, drop: true, generation: undefined },
  })
  const status = t.mock.method(ServerManager.prototype, 'status', async function (this: ServerManager) {
    Object.assign(this.paths, { queue })
    return { running: true, origin: 'http://127.0.0.1' }
  })
  assert.match(JSON.stringify(await call('guest', root)), /requires an owner/)
  assert.match(JSON.stringify(await call('owner', repo)), /workspace has changed/)
  assert.equal(status.mock.callCount(), 0)
  const pending = call('owner', root)
  const watcher = listen(queue, async ({ expires, ...request }) => ({
    request,
    ttl: expires - Date.now(),
  }))
  t.after(() => watcher.dispose())
  const result = (await pending) as { ok: boolean; value: { ttl: number; request: unknown } }
  assert.equal(result.ok, true)
  assert.ok(result.value.ttl > 30_000)
  assert.deepEqual(result.value.request, { root, action: 'open', file, line: 2, endLine: 3 })
  assert.deepEqual(fs.readdirSync(queue), [])
})
