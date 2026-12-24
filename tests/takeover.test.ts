import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { instance, ServerManager } from '../src/host/server/index.ts'
import { launch, runningState, serverCommand, stopGeneration } from '../src/host/server/process.ts'
import { exclusive } from '../src/host/workspace.ts'

// Opt-in only. Use a previously licensed cached server, no extension downloads,
// no editor clients and an isolated temporary project, never the user's project.
test(
  'real server: reuse on first attach, retire old group on replacement',
  {
    skip: process.env.DSH_TEST_WEB_TAKEOVER !== '1' || process.platform !== 'darwin',
  },
  async (t) => {
    const base = await realpath(tmpdir())
    assert.ok(existsSync(instance(base).license), 'Requires prior VS Code Server license acceptance')
    assert.ok((await serverCommand()).args.includes('--reconnection-grace-time'))
    const dir = await mkdtemp(path.join(base, 'dsh-single-project-'))
    const root = path.join(dir, 'Empty project')
    const paths = instance(root, path.join(dir, 'Test data'))
    const manager = new ServerManager(paths)
    const other = instance(path.join(dir, 'another'), path.join(dir, 'Test data'))
    const unrelated = new ServerManager(other)
    t.after(async () => {
      await unrelated.stop()
      await manager.stop()
      assert.equal(await realpath(dir), dir)
      assert.equal(path.dirname(dir), base)
      assert.ok(path.basename(dir).startsWith('dsh-single-project-'))
      await rm(dir, { recursive: true })
    })
    await mkdir(root)
    await mkdir(paths.dir, { recursive: true })
    const first = await launch(paths, await manager.profile('review'), true)
    const origin = `http://127.0.0.1:${first.port}`
    const attach = (generation?: string) =>
      exclusive(paths.dir, () => manager.attach(origin, generation))
    await assert.rejects(manager.attach('http://127.0.0.1:1'), /workspace changed/)
    const initial = await attach(first.generation)
    await stopGeneration(paths, first.generation!, true)
    assert.equal((await runningState(paths))?.pid, first.pid)
    assert.ok((await manager.url()) === initial.url)
    for (let i = 0; i < 6; i++) {
      const old = await runningState(paths)
      assert.ok(old?.attached)
      const { url, generation, autoStop } = await attach(old.generation)
      assert.equal(new URL(url).origin, origin)
      assert.ok(url !== initial.url)
      assert.equal(autoStop, true)
      assert.ok(old.generation && generation && old.generation !== generation)
      await assert.rejects(attach(old.generation), /workspace changed/)
      await stopGeneration(paths, old.generation)
      assert.equal((await runningState(paths))?.generation, generation)
      assert.notEqual((await runningState(paths))?.pid, old.pid)
      assert.throws(() => process.kill(-old.pid, 0), { code: 'ESRCH' })
    }
    const orphan = await runningState(paths)
    assert.ok(orphan)
    await mkdir(other.root)
    await mkdir(other.dir, { recursive: true })
    const independent = await launch(other, await unrelated.profile('review'))
    assert.equal(await realpath(paths.state), path.join(paths.dir, 'state.json'))
    await rm(paths.state)
    const replacement = await launch(paths, await manager.profile(), true)
    assert.throws(() => process.kill(-orphan.pid, 0), { code: 'ESRCH' })
    assert.equal((await runningState(other))?.pid, independent.pid)
    await stopGeneration(other, independent.generation!)
    assert.equal((await runningState(other))?.pid, independent.pid)
    await stopGeneration(paths, replacement.generation!)
    assert.deepEqual(await manager.status(), { running: false })

    // A detached language service is not part of the web server process group.
    // Use a harmless, tiny process at the exact project-specific executable path.
    async function standIn(dir: string) {
      const binary = path.join(
        dir,
        'server/extensions/ms-dotnettools.csdevkit-11.12.10-darwin-arm64/components/server/CSDevKit',
      )
      await mkdir(path.dirname(binary), { recursive: true })
      if (!existsSync(binary))
        execFileSync('/usr/bin/clang', ['-x', 'c', '-', '-o', binary], {
          input: '#include <unistd.h>\nint main(void) { sleep(60); return 0; }\n',
        })
      const child = spawn(binary, [], { detached: true, stdio: 'ignore' })
      await once(child, 'spawn')
      t.after(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      })
      return child
    }
    const peer = await standIn(other.dir)
    const leaked = await standIn(paths.dir)
    const manual = await launch(paths, await manager.profile())
    assert.equal(leaked.signalCode, 'SIGTERM')
    assert.throws(() => process.kill(leaked.pid!, 0), { code: 'ESRCH' })
    const worker = await standIn(paths.dir)
    await stopGeneration(paths, manual.generation!)
    assert.equal((await runningState(paths))?.pid, manual.pid)
    process.kill(worker.pid!, 0)
    await manager.stop()
    assert.equal((await manager.status()).running, false)
    assert.equal(worker.signalCode, 'SIGTERM')
    assert.throws(() => process.kill(worker.pid!, 0), { code: 'ESRCH' })
    process.kill(peer.pid!, 0)
    assert.equal((await runningState(other))?.pid, independent.pid)
    await unrelated.stop()
  },
)
