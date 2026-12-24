import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { settingsApi, workspaceApi, type Rpc } from '../src/client/api.ts'
import { apply } from '../src/host/index.ts'
import type { ToolArgs } from '../src/host/commands.ts'
import { instance, ServerManager } from '../src/host/server/index.ts'
import { folderMemory } from '../src/host/server/folders.ts'
import { serverPlatform } from '../src/host/server/platform.ts'
import { workspaceSettings } from '../src/host/settings.ts'
import { defaults } from '../src/shared/settings.ts'
import bridge from '../src/bridge/package.json' with { type: 'json' }

test('selected code shortcut accepts both Control and Command on macOS', () => {
  const entries = bridge.contributes.keybindings.filter(
    (entry) => entry.command === 'dshWorkspace.addSelection',
  )
  assert.deepEqual(
    entries.map((entry) => entry.key),
    ['ctrl+l', 'cmd+l'],
  )
  assert.ok(entries.every((entry) => entry.when.includes('dshWorkspace.selectionReady')))
})

async function fixture(t: TestContext) {
  const base = await realpath(tmpdir())
  const dir = await mkdtemp(path.join(base, 'vscode-prefs-'))
  t.after(async () => {
    assert.equal(await realpath(dir), dir)
    assert.equal(path.dirname(dir), base)
    assert.ok(path.basename(dir).startsWith('vscode-prefs-'))
    await rm(dir, { recursive: true })
  })
  const repo = path.join(dir, 'project')
  const client = path.join(repo, 'Client')
  const web = path.join(repo, 'apps', '前端 Web')
  await mkdir(path.join(client, 'ProjectSettings'), { recursive: true })
  await writeFile(path.join(client, 'ProjectSettings/ProjectVersion.txt'), '')
  await mkdir(web, { recursive: true })
  await writeFile(path.join(web, 'package.json'), '{}')
  const store = workspaceSettings(repo, dir)
  return { repo, dir, client, web, store }
}

test('new workspaces open their root; existing Unity Client bindings remain compatible', async (t) => {
  const { repo, client, dir, store } = await fixture(t)
  const first = await store.preview()
  assert.equal(first.root, repo)
  assert.equal(first.name, 'review')
  assert.equal(existsSync(instance(repo, dir).home), false)
  await new ServerManager(instance(client, dir)).profile('unity')
  const old = await store.preview()
  assert.equal(old.root, client)
  assert.equal(old.settings.preset, 'unity')
  assert.equal(old.settings.mode, 'auto')
  const root = await store.preview(defaults)
  await store.save(defaults, root)
  assert.equal((await workspaceSettings(repo, dir).resolve()).root, repo)
  assert.equal((await workspaceSettings(client, dir).preview()).settings.preset, 'unity')
})

test('mapping, profile, and chat options persist independently; stale writes fail', async (t) => {
  const { repo, dir, web, store } = await fixture(t)
  const stale = await store.preview()
  const next = {
    ...defaults,
    mode: 'custom' as const,
    directory: 'apps\\前端 Web',
    drop: false,
    links: false,
  }
  const preview = await store.preview(next)
  assert.equal(preview.root, web)
  assert.equal(preview.name, 'web')
  assert.equal((await store.resolve()).root, repo)
  const saved = await store.save({ ...next, preset: 'python' }, preview)
  assert.equal(saved.name, 'python')
  assert.deepEqual(await workspaceSettings(repo, dir).resolve(), {
    root: web,
    links: false,
    drop: false,
  })
  assert.deepEqual(await workspaceSettings(web, dir).resolve(), { root: web, links: true, drop: true })
  await assert.rejects(store.save(defaults, stale), /settingsChanged/)
  await assert.rejects(store.save({ ...next, preset: 'missing' }, saved), /Unknown preset/)
  assert.equal((await store.preview()).name, 'python')
  await rename(web, web + ' moved')
  await assert.rejects(store.resolve())
  assert.equal((await store.preview()).error, 'invalidDirectory')
  await store.save(defaults, await store.preview(defaults))
  assert.equal((await store.resolve()).root, repo)
})

test('rejects files, external links, traversal, malformed options and stale targets', async (t) => {
  const { store, repo, dir, web } = await fixture(t)
  await symlink(dir, path.join(repo, 'escape'), 'junction')
  for (const directory of [
    '',
    '..',
    '../project/apps',
    'apps/../Client',
    '/tmp',
    'C:\\tmp',
    web,
    'escape',
    'apps/前端 Web/package.json',
  ]) {
    const draft = { ...defaults, mode: 'custom', directory }
    assert.equal((await store.preview(draft)).error, 'invalidDirectory')
    await assert.rejects(store.save(draft, {}))
  }
  await assert.rejects(store.preview({ ...defaults, links: 1 }))
  const view = await store.preview(defaults)
  await assert.rejects(
    store.save({ ...defaults, mode: 'custom', directory: 'Client' }, view),
    /settingsChanged/,
  )
  assert.equal((await store.resolve()).root, repo)
})

test('a running project never silently switches presets or stops when saving settings', async (t) => {
  const { store } = await fixture(t)
  t.mock.method(ServerManager.prototype, 'status', async () => ({ running: true, generation: 'A' }))
  const stop = t.mock.method(ServerManager.prototype, 'stop', async () => {})
  const view = await store.preview({ ...defaults, preset: 'web' })
  assert.equal(view.needsStop, true)
  await assert.rejects(store.save(view.settings, view), /stopRequired/)
  assert.equal(stop.mock.callCount(), 0)
  await assert.rejects(store.stop(view.settings, { ...view, root: 'stale' }, AbortSignal.timeout(1000)))
  assert.equal(stop.mock.callCount(), 0)
  await store.stop(view.settings, view, AbortSignal.timeout(1000))
  assert.equal(stop.mock.callCount(), 1)
})

test('stop confirmation belongs to the previewed server, not its replacement', async (t) => {
  const { store } = await fixture(t)
  let generation = 'A'
  t.mock.method(ServerManager.prototype, 'status', async () => ({ running: true, generation }))
  const stop = t.mock.method(ServerManager.prototype, 'stop', async () => {})
  const signal = AbortSignal.timeout(3000)
  const view = await store.preview()
  assert.equal(view.generation, 'A')
  generation = 'B'
  await assert.rejects(store.stop(view.settings, view, signal), /settingsChanged/)
  const current = await store.preview()
  await assert.rejects(
    store.stop(current.settings, { ...current, generation: undefined }, signal),
    /settingsChanged/,
  )
  assert.equal(stop.mock.callCount(), 0)
  const api = settingsApi(
    {
      async call(_, op, body, requestSignal) {
        assert.equal(op, 'settings-stop')
        const { expected } = body as { expected: typeof current }
        return { ok: true, value: await store.stop(current.settings, expected, requestSignal) }
      },
    },
    'project',
    signal,
  )
  await api.stop(current)
  assert.equal(stop.mock.callCount(), 1)
})

test('settings API uses registry IDs and shares mapped state and validation with the tool', async (t) => {
  const { repo, web, dir } = await fixture(t)
  t.mock.method(serverPlatform(), 'dataRoot', () => dir)
  type Host = Parameters<typeof apply>[0]
  let handler!: Parameters<Host['connection']['rpc']['handle']>[1]
  let tool!: { execute(args: ToolArgs, exec: object): Promise<{ root: string; message: string }> }
  apply({
    effect: (setup) => {
      setup()
    },
    connection: {
      rpc: {
        handle: (_, h) => {
          handler = h
          return () => {}
        },
      },
    },
    sessions: { get: () => ({}) },
    workingDirectory: { get: () => repo },
    workspaceRegistry: { get: (id) => (id === 'known' ? { path: repo } : undefined) },
    tools: {
      register: (registered) => {
        tool = registered as typeof tool
        return () => {}
      },
    },
  })
  const signal = AbortSignal.timeout(3000)
  const rpc = (kind: string): Rpc => ({
    call: (_, op, body, signal) =>
      handler(op, body, signal, { principal: { kind } }) as ReturnType<Rpc['call']>,
  })
  await assert.rejects(settingsApi(rpc('guest'), 'known', signal).preview(), /owner/)
  await assert.rejects(settingsApi(rpc('owner'), 'unknown', signal).preview(), /available/)
  const api = settingsApi(rpc('owner'), 'known', signal)
  assert.deepEqual(await api.subfolders('apps/'), ['apps/前端 Web'])
  assert.deepEqual(await api.subfolders('../'), [])
  const session = workspaceApi(rpc('owner'), 'session', signal)
  const next = await api.preview({
    ...defaults,
    mode: 'custom',
    directory: 'apps/前端 Web',
    links: false,
    drop: false,
  })
  assert.equal((await api.save(next)).root, web)
  assert.equal((await session.state()).root, web)
  assert.equal((await tool.execute({ action: 'status', root: repo }, {})).root, web)
  await assert.rejects(session.files(['package.json']), /disabled/)
  await assert.rejects(session.url({ file: 'file.ts' }), /disabled/)
  const change = (settings: ToolArgs['settings']) =>
    tool.execute({ action: 'settings', root: repo, settings }, {})
  await assert.rejects(change({ mode: 'custom', directory: '../escape' }), /invalidDirectory/)
  const paths = instance(web, dir)
  await writeFile(paths.token, 'test-generation')
  const memory = await folderMemory(paths, 'session:session')
  const { generation } = await memory.read()
  await session.remember(web, 'session:session', generation, true, false)
  assert.equal((await change(defaults)).root, repo)
  assert.deepEqual((await api.preview()).settings, defaults)
  await session.remember(web, 'session:session', generation, false, false)
  assert.equal((await memory.read()).trusted, false)
  await assert.rejects(session.remember(web, 'session:other', generation, true, false), /expired/)
  await assert.rejects(session.remember(dir, 'session:session', generation, true, false), /inside/)
})
