import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { instance, resolveRoot, ServerManager } from '../src/host/server/index.ts'
import { installBridge } from '../src/host/server/install.ts'
import { discoverPort } from '../src/host/server/process.ts'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-server-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'Project with spaces')
  await mkdir(root)
  return new ServerManager(instance(resolveRoot(root), dir))
}

test('Unity parent and Client resolve to the same workspace', async (t) => {
  const { paths } = await fixture(t)
  const client = path.join(paths.root, 'Client')
  const settings = path.join(client, 'ProjectSettings')
  await mkdir(settings, { recursive: true })
  await writeFile(path.join(settings, 'ProjectVersion.txt'), '')
  assert.equal(resolveRoot(paths.root), resolveRoot(client))
  assert.throws(() => resolveRoot('.'), /absolute/)
})

test('first start requires consent before writing data or launching anything', async (t) => {
  const manager = await fixture(t)
  await assert.rejects(manager.start(false), /vscode-server-license/)
  assert.equal(existsSync(manager.paths.home), false)
  assert.deepEqual(await manager.status(), { running: false })
  await assert.rejects(manager.url(), /No listener/)
})

test('switching extension sets preserves one IPC queue and workspace log directory', async (t) => {
  const manager = await fixture(t)
  const { paths } = manager
  const base = await manager.profile('auto')
  assert.equal(base.name, 'review')
  const web = await manager.profile('web')
  assert.equal(web.server, path.join(paths.dir, 'sets', web.key, 'server'))
  assert.equal((await manager.profile()).key, web.key)
  const source = path.join(paths.dir, 'bridge')
  await mkdir(source)
  await writeFile(
    path.join(source, 'package.json'),
    JSON.stringify({
      publisher: 'dsh',
      name: 'bridge',
      version: '1.0.0',
      contributes: { configurationDefaults: {} },
    }),
  )
  await writeFile(path.join(source, 'extension.cjs'), '// test')
  assert.equal(await installBridge(paths, web, source), true)
  assert.equal(await installBridge(paths, web, source), false)
  const file = path.join(web.server, 'extensions', 'dsh.bridge-1.0.0', 'package.json')
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(manifest.dshWorkspaceQueue, path.join(paths.dir, 'requests'))
  assert.equal(manifest.contributes.configurationDefaults['editor.tabSize'], 2)
  await writeFile(paths.stderr, 'Web UI available at http://127.0.0.1:90000/')
  assert.equal(await discoverPort(paths), undefined)
  await writeFile(paths.stdout, 'Web UI available at http://127.0.0.1:54321/')
  assert.equal(await discoverPort(paths), 54321)
  assert.equal((await manager.profile('review')).server, base.server)
})

test('custom extension groups normalize and deduplicate IDs without changing invalid bindings', async (t) => {
  const manager = await fixture(t)
  const base = await manager.profile('web')
  await writeFile(
    base.config,
    JSON.stringify({
      groups: { extra: ['DbAeumer.vscode-eslint'], invalid: ['--bad'] },
      presets: { duplicate: { groups: ['web', 'extra'] }, bad: { groups: ['invalid'] } },
    }),
  )
  assert.equal((await manager.profile('duplicate')).key, base.key)
  await assert.rejects(manager.profile('bad'), /Invalid extension/)
  assert.equal((await manager.profile()).choice, 'duplicate')
})

test('invalid PID is rejected before checking or killing processes', async (t) => {
  const manager = await fixture(t)
  await mkdir(manager.paths.dir, { recursive: true })
  await writeFile(manager.paths.state, '{"pid":0}')
  await assert.rejects(manager.stop(), /Invalid VS Code server PID/)
})
