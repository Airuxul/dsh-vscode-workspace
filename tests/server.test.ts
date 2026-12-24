import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { instance, resolveRoot, ServerManager } from '../src/host/server/index.ts'
import { installBridge } from '../src/host/server/install.ts'
import { serverPlatform, tryServerPlatform } from '../src/host/server/platform.ts'
import { isMacWorkspaceServer } from '../src/host/server/platform/macos.ts'
import { discoverPort, serverEnvironment, stopGeneration } from '../src/host/server/process.ts'
import { execute, exclusive } from '../src/host/workspace.ts'
import { assertBuildSafe } from '../scripts/build-guard.ts'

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

test('only Unity Dev Kit servers restrict MSBuild implicit globs to their own project', async (t) => {
  const manager = await fixture(t)
  const { root } = manager.paths
  const env = Object.freeze({ PATH: '/bin', DefaultItemExcludes: 'existing/**' })
  assert.equal(serverEnvironment(root, await manager.profile('unity'), env), env)
  await mkdir(path.join(root, 'ProjectSettings'))
  await writeFile(path.join(root, 'ProjectSettings', 'ProjectVersion.txt'), '')
  const profile = await manager.profile('auto')
  const child = serverEnvironment(root, profile, env)
  assert.equal(child.PATH, env.PATH)
  assert.equal(env.DefaultItemExcludes, 'existing/**')
  const patterns = child.DefaultItemExcludes!.split(';')
  assert.equal(patterns.shift(), 'existing/**')
  for (const dir of ['Assets', 'Library', 'Packages', 'Temp'])
    assert.ok(patterns.includes(`${root}/${dir}/**`))
  assert.ok(patterns.every((glob) => glob.startsWith(root + '/')))
  assert.equal(serverEnvironment(root, await manager.profile('review'), env), env)
  assert.equal(serverEnvironment(root, await manager.profile('dotnet'), env), env)
  assert.equal(serverEnvironment(root + ';other', profile, env), env)
  const empty = serverEnvironment(root, profile, {})
  assert.equal(empty.DefaultItemExcludes, patterns.join(';'))
  assert.equal(empty.Configuration, 'Debug')
  const release = serverEnvironment(root, profile, {
    configuration: 'Release',
    DEFAULTITEMEXCLUDES: 'x',
  })
  assert.equal(release.configuration, 'Release')
  assert.ok(!('Configuration' in release))
  assert.equal(release.DEFAULTITEMEXCLUDES, 'x;' + patterns.join(';'))
})

test('workspace data and port seed follow one platform-specific path identity', () => {
  const dir = path.join(tmpdir(), 'Dsh-Mac-Case')
  const local = path.join(tmpdir(), 'Library', 'Application Support')
  const paths = instance(dir, local, 'darwin')
  assert.equal(paths.home, path.join(local, 'DshVscodeWorkspace'))
  const lower = instance(dir.toLowerCase(), local, 'darwin')
  assert.notEqual(paths.dir, lower.dir)
  assert.notEqual(paths.portSeed, lower.portSeed)
  const win = instance(dir, local, 'win32')
  assert.equal(win.dir, lower.dir)
  assert.equal(win.portSeed, lower.portSeed)
  assert.equal(win.strategy, serverPlatform('win32'))
  assert.equal(paths.strategy, serverPlatform('darwin'))
})

test('server platform strategies own host-specific paths and executable details', () => {
  const mac = serverPlatform('darwin')
  const win = serverPlatform('win32')
  const root = path.join(tmpdir(), 'Dsh-Mac-Case')
  assert.equal(mac.id, 'macos')
  assert.equal(mac.dataRoot({}, root), path.join(root, 'Library', 'Application Support'))
  assert.equal(mac.identity(root), root)
  assert.equal(mac.nodeExecutable(root), path.join(root, 'node'))
  assert.equal(win.id, 'windows')
  assert.equal(win.dataRoot({}, root), path.join(root, 'AppData', 'Local'))
  assert.equal(win.identity(root), root.toLowerCase())
  assert.equal(win.nodeExecutable(root), path.join(root, 'node.exe'))
  assert.equal(tryServerPlatform('linux'), undefined)
  assert.throws(() => serverPlatform('linux'), /does not support linux/)
})

test('macOS finds an explicitly configured VS Code CLI', async (t) => {
  const dir = path.join(tmpdir(), `vscode-cli-${process.pid}-${Date.now()}`)
  const cli = path.join(dir, 'code')
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(dir, { recursive: true })
  await writeFile(cli, '')
  assert.equal(serverPlatform('darwin').findCli({ VSCODE_CLI: cli, PATH: '' }, dir), cli)
})

test('workspace URL folder uses one leading slash on each platform', () => {
  assert.equal(serverPlatform('darwin').workspaceFolder('/Users/alice/Project'), '/Users/alice/Project')
  assert.equal(serverPlatform('win32').workspaceFolder('C:\\Project'), '/C:/Project')
})

test('macOS workspace status is available before accepting the server license', async (t) => {
  const { paths } = await fixture(t)
  assert.deepEqual(await execute(paths.root, { action: 'status' }), {
    root: paths.root,
    status: 'stopped',
    message: `VS Code Web is stopped for ${paths.root}. Policy: one server per project.`,
  })
})

test('first start requires consent before writing data or launching anything', async (t) => {
  const manager = await fixture(t)
  await assert.rejects(manager.start(false), /vscode-server-license/)
  assert.equal(existsSync(manager.paths.home), false)
  assert.deepEqual(await manager.status(), { running: false })
  assert.equal(await manager.url(), null)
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

test('idle cleanup waits for a busy project and rechecks ownership after acquiring the lock', async (t) => {
  const { paths } = await fixture(t)
  const stops: number[] = []
  const local = {
    ...paths,
    strategy: {
      ...paths.strategy,
      ownsProcess: async () => true,
      stopProcess: async (pid: number) => {
        stops.push(pid)
      },
      retireOrphans: async () => {},
    },
  }
  const state = { pid: process.pid, generation: 'A', port: 45000, autoStop: true }
  // Keep the test alive while the production backoff timer is unref'ed.
  const guard = setTimeout(() => assert.fail('idle release did not complete'), 5000)
  t.after(() => clearTimeout(guard))
  for (const generation of ['B', 'A']) {
    let release!: Promise<void>
    await exclusive(paths.dir, async () => {
      await writeFile(paths.state, JSON.stringify(state))
      release = stopGeneration(local, 'A')
      await new Promise((resolve) => setTimeout(resolve, 30))
      await writeFile(paths.state, JSON.stringify({ ...state, generation }))
      assert.deepEqual(stops, [])
    })
    await release
    assert.deepEqual(stops, generation === 'A' ? [process.pid] : [])
  }
})

test('only the correct workspace and launcher can be retired', () => {
  const token = '/Users/me/Library/Application Support/DshVscodeWorkspace/project/token'
  const cache = '/Users/me/.vscode/cli/serve-web/' + 'a'.repeat(40)
  const tail = ` --host 127.0.0.1 --port 45555 --connection-token-file ${token} --server-data-dir /data`
  const native = `${cache}/node ${cache}/out/server-main.js --reconnection-grace-time 15${tail}`
  assert.equal(isMacWorkspaceServer(native, token), true)
  assert.equal(isMacWorkspaceServer(`/local/code serve-web${tail}`, token), true)
  assert.equal(isMacWorkspaceServer(native, token + '-other'), false)
  assert.equal(isMacWorkspaceServer(native.replace(token, token + '-other'), token), false)
  assert.equal(isMacWorkspaceServer(`node /unrelated.js${tail}`, token), false)
})

test('short grace is used only for supported cached Web builds', async () => {
  const mac = serverPlatform('darwin')
  const fallback = { bin: '/code', args: ['serve-web'] }
  const sources = {
    cached: async () => ({ node: '/node', script: '/server-main.js' }),
    cli: () => fallback,
    help: async () => '--reconnection-grace-time <seconds>',
  }
  assert.deepEqual(await mac.command({ ...sources, cli: () => assert.fail('unnecessary CLI lookup') }), {
    bin: '/node',
    args: ['/server-main.js', '--reconnection-grace-time', '15'],
  })
  const unavailable = async () => {
    throw Error('unavailable')
  }
  assert.deepEqual(await mac.command({ ...sources, help: async () => '' }), fallback)
  assert.deepEqual(await mac.command({ ...sources, help: unavailable }), fallback)
  assert.deepEqual(await mac.command({ ...sources, cached: unavailable }), fallback)
})

test('Windows launches its CLI without probing the macOS Web build', async () => {
  const command = { bin: 'code-tunnel.exe', args: ['serve-web'] }
  const unexpected = async () => assert.fail('unexpected cache probe')
  const sources = { cli: () => command, cached: unexpected, help: unexpected }
  assert.deepEqual(await serverPlatform('win32').command(sources), command)
})

test('build guard and exclusive attachment do not disturb a running project', async (t) => {
  const { paths } = await fixture(t)
  await assertBuildSafe(paths.home)
  await exclusive(paths.dir, async () => {
    await assert.rejects(assertBuildSafe(paths.home), /Build paused/)
    await assert.rejects(
      exclusive(paths.dir, async () => assert.fail()),
      /in progress/,
    )
  })
  await writeFile(paths.state, JSON.stringify({ pid: process.pid }))
  await assert.rejects(assertBuildSafe(paths.home), /Build paused/)
  await writeFile(paths.stdout, 'Server bound to 127.0.0.1:55000 (IPv4)')
  assert.equal(await discoverPort(paths), 55000)
})
