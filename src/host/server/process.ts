import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { latestBuild } from './install.ts'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { open, rm } from 'node:fs/promises'
import net from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { readOptional, writeAtomic, type WorkspacePaths } from './paths.ts'
import type { Profile } from './profiles.ts'
import { serverPlatform } from './platform.ts'
import { whenIdle } from '../lock.ts'

export interface ServerState {
  pid: number
  generation?: string
  set?: string
  port?: number
  attached?: boolean
  autoStop?: boolean
}

async function owned(paths: WorkspacePaths, pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('Invalid VS Code server PID.')
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
  return paths.strategy.ownsProcess(paths, pid)
}

function validPort(port: number) {
  return Number.isInteger(port) && port > 0 && port <= 65535
}

export async function discoverPort(paths: WorkspacePaths) {
  for (const file of [paths.stdout, paths.stderr]) {
    // Startup announces the port at the beginning. A stale state must never
    // cause an entire growing server log to be read on every status request.
    const handle = await open(file, 'r').catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!handle) continue
    const block = Buffer.alloc(65536)
    const { bytesRead } = await handle.read(block, 0, block.length, 0).finally(() => handle.close())
    const logs = block.toString('utf8', 0, bytesRead)
    const port = Number(
      logs?.match(/(?:Web UI available at http:\/\/|Server bound to )127\.0\.0\.1:(\d+)/)?.[1],
    )
    if (validPort(port)) return port
  }
  return undefined
}

function canBind(port: number) {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

async function stablePort(paths: WorkspacePaths) {
  const configured = Number(await readOptional(paths.port))
  const start = validPort(configured) ? configured : 40_000 + (paths.portSeed % 20_000)
  for (let offset = 0; offset < 20_000; offset++) {
    const port = 40_000 + ((start - 40_000 + offset) % 20_000)
    if (!(await canBind(port))) continue
    await writeAtomic(paths.port, `${port}\n`)
    return port
  }
  throw new Error('No stable VS Code Web port is available in the configured range.')
}

export async function runningState(paths: WorkspacePaths): Promise<ServerState | undefined> {
  const raw = await readOptional(paths.state)
  if (raw === undefined) return undefined
  const state: ServerState = JSON.parse(raw)
  if (!(await owned(paths, state.pid))) return undefined
  if (state.port !== undefined && !validPort(state.port)) throw new Error('Invalid VS Code server port.')
  // A previous start may have timed out before the server announced its port.
  if (!state.port) state.port = await discoverPort(paths)
  // Older state files have no generation. PID remains stable for their lifetime.
  state.generation ??= String(state.pid)
  return state
}

export async function stopServer(paths: WorkspacePaths) {
  cancelRelease(paths)
  const state = await runningState(paths)
  if (state && (await owned(paths, state.pid))) await paths.strategy.stopProcess(state.pid)
  await paths.strategy.retireOrphans?.(paths)
  for (const file of [paths.token, paths.state, paths.stdout, paths.stderr])
    await rm(file, { force: true })
}

export function serverCommand(strategy = serverPlatform()) {
  return strategy.command({
    cached: () => latestBuild(strategy),
    cli: () => ({ bin: strategy.findCli(process.env, homedir()), args: ['serve-web'] }),
    help: async (node, script) =>
      (await promisify(execFile)(node, [script, '--help'], { timeout: 5000 })).stdout,
  })
}

// Dev Kit's `dotnet package list` evaluates SDK globs independently of VS Code's
// watcher excludes. Unity explicitly lists its sources, references and packages.
// Anchor the exclusions at this project, not at every child process's cwd.
export function serverEnvironment(root: string, profile: Profile, env = process.env) {
  if (profile.detected !== 'unity' || !profile.extensions.includes('ms-dotnettools.csdevkit'))
    return env
  // Don't turn a literal directory name into multiple patterns or a wildcard.
  if (/[;*?%\r\n]/.test(root)) return env
  const keys = Object.keys(env)
  const key = keys.find((k) => k.toLowerCase() === 'defaultitemexcludes') ?? 'DefaultItemExcludes'
  const dirs = ['Library', 'Temp', 'Assets', 'Packages', 'Logs', 'UserSettings', 'HybridCLRData']
  const globs = dirs.map((dir) => `${root}/${dir}/**`)
  // Unity computes Temp/obj/$(Configuration) before the SDK supplies its
  // Debug default. NuGet --no-restore otherwise misses the restored assets.
  return {
    ...env,
    ...(!keys.some((k) => k.toLowerCase() === 'configuration') && { Configuration: 'Debug' }),
    [key]: [env[key], ...globs].filter(Boolean).join(';'),
  }
}

async function spawnServer(paths: WorkspacePaths, profile: Profile, port: number) {
  const { bin, args } = await serverCommand(paths.strategy)
  await writeAtomic(paths.token, randomBytes(32).toString('hex'))
  const out = await open(paths.stdout, 'w')
  try {
    const err = await open(paths.stderr, 'w')
    try {
      const child = spawn(
        bin,
        [
          ...args,
          '--host',
          '127.0.0.1',
          '--port',
          String(port),
          '--connection-token-file',
          paths.token,
          '--server-data-dir',
          profile.server,
          '--accept-server-license-terms',
        ],
        {
          detached: true,
          windowsHide: paths.strategy.windowsHide,
          cwd: paths.dir,
          env: serverEnvironment(paths.root, profile),
          stdio: ['ignore', out.fd, err.fd],
        },
      )
      await once(child, 'spawn')
      child.unref()
      return child
    } finally {
      await err.close()
    }
  } finally {
    await out.close()
  }
}

export async function launch(
  paths: WorkspacePaths,
  profile: Profile,
  autoStop = false,
): Promise<ServerState> {
  await paths.strategy.retireOrphans?.(paths)
  const port = await stablePort(paths)
  const child = await spawnServer(paths, profile, port)
  if (!child.pid) throw new Error('VS Code Web did not start.')
  const state: ServerState = {
    pid: child.pid,
    generation: randomBytes(16).toString('hex'),
    set: profile.key,
    attached: false,
    autoStop,
  }
  try {
    await writeAtomic(paths.state, JSON.stringify(state))
  } catch (error) {
    await paths.strategy.stopProcess(child.pid)
    throw error
  }
  const deadline = Date.now() + 12_000
  while (Date.now() < deadline) {
    await sleep(200)
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`VS Code Web exited. Inspect logs in ${paths.dir}`)
    state.port = await discoverPort(paths)
    if (state.port) {
      await writeAtomic(paths.state, JSON.stringify(state))
      return state
    }
  }
  if (autoStop) {
    await stopServer(paths)
    throw new Error('VS Code Web startup timed out. Reopen to retry.')
  }
  throw new Error('VS Code Web is still starting. Run status or retry start.')
}

// One pending release per project, independent of the number of chat tabs.
const pendingStops = new Map<string, NodeJS.Timeout>()
export function cancelRelease(paths: WorkspacePaths) {
  const timer = pendingStops.get(paths.dir)
  if (timer) clearTimeout(timer)
  pendingStops.delete(paths.dir)
}
export function releaseLater(paths: WorkspacePaths, generation: string, unattached = false) {
  cancelRelease(paths)
  pendingStops.set(
    paths.dir,
    setTimeout(
      () => {
        pendingStops.delete(paths.dir)
        void stopGeneration(paths, generation, unattached).catch((error) =>
          console.warn('VS Code Web: idle shutdown failed', error),
        )
      },
      unattached ? 120000 : 30000,
    ).unref(),
  )
}

// Timers and late releases must never stop a replacement using the same port.
export async function stopGeneration(paths: WorkspacePaths, generation: string, unattached = false) {
  await whenIdle(paths.dir, async () => {
    const state = await runningState(paths)
    if (
      !state ||
      !generation ||
      state.generation !== generation ||
      !state.autoStop ||
      (unattached && state.attached !== false)
    )
      return
    await stopServer(paths)
  })
}
