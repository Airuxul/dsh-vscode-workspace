import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { open, rm } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { readOptional, writeAtomic, type WorkspacePaths } from './paths.ts'
import type { Profile } from './profiles.ts'

const run = promisify(execFile)
export interface ServerState {
  pid: number
  set?: string
  port?: number
}

export function findCli(platform = process.platform, env = process.env) {
  const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean)
  if (platform === 'win32') {
    for (const dir of dirs) {
      const bin = path.join(dir, 'code-tunnel.exe')
      if (
        existsSync(bin) &&
        existsSync(path.join(dir, 'code.cmd')) &&
        existsSync(path.resolve(dir, '../Code.exe'))
      )
        return bin
    }
    throw new Error('Add the Microsoft VS Code bin directory to PATH.')
  }
  if (platform === 'darwin') {
    const candidates = [
      env.VSCODE_CLI,
      ...dirs.map((dir) => path.join(dir, 'code')),
      path.join(homedir(), '.vscode', 'cli', 'code'),
      path.join(homedir(), 'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'),
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    ].filter((candidate): candidate is string => !!candidate)
    const cli = candidates.find((candidate) => path.isAbsolute(candidate) && existsSync(candidate))
    if (cli) return cli
    throw new Error(
      'Install Microsoft Visual Studio Code and add its code CLI to PATH, or set VSCODE_CLI.',
    )
  }
  throw new Error(`This version does not support ${platform}.`)
}

async function owned(paths: WorkspacePaths, pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid VS Code server PID.')
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
  if (process.platform === 'win32') {
    // Paths and PID are data, never PowerShell source. Match the entire token-file argument.
    const script = [
      "$ErrorActionPreference='Stop'",
      "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:DSH_WORKSPACE_PID)",
      '$token=[regex]::Escape($env:DSH_WORKSPACE_TOKEN_FILE)',
      `if ($p.Name -eq 'code-tunnel.exe' -and $p.CommandLine -match '\\sserve-web\\s' -and`,
      `    $p.CommandLine -match ('\\s--connection-token-file\\s+"?' + $token + '"?(\\s|$)')) { 'owned' }`,
    ].join('\n')
    const { stdout } = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        windowsHide: true,
        timeout: 10_000,
        env: { ...process.env, DSH_WORKSPACE_PID: String(pid), DSH_WORKSPACE_TOKEN_FILE: paths.token },
      },
    )
    return stdout.trim() === 'owned'
  }
  if (process.platform === 'darwin') {
    const { stdout } = await run('ps', ['-p', String(pid), '-o', 'command='], { timeout: 10_000 })
    const args = stdout.trim()
    return /(?:^|\s)serve-web(?:\s|$)/.test(args) && args.includes(paths.token)
  }
  return false
}

function validPort(port: number) {
  return Number.isInteger(port) && port > 0 && port <= 65535
}

export async function discoverPort(paths: WorkspacePaths) {
  for (const file of [paths.stdout, paths.stderr]) {
    const logs = await readOptional(file)
    const port = Number(logs?.match(/Web UI available at http:\/\/127\.0\.0\.1:(\d+)/)?.[1])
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
  const start = validPort(configured)
    ? configured
    : 40_000 + (createHash('sha256').update(paths.root.toLowerCase()).digest().readUInt32BE(0) % 20_000)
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
  return state
}

export async function stopServer(paths: WorkspacePaths) {
  const state = await runningState(paths)
  if (state && (await owned(paths, state.pid))) {
    if (process.platform === 'win32') {
      await run('taskkill.exe', ['/PID', String(state.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 15_000,
      })
    } else if (process.platform === 'darwin') {
      try {
        process.kill(-state.pid, 'SIGTERM')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
  }
  for (const file of [paths.token, paths.state, paths.stdout, paths.stderr])
    await rm(file, { force: true })
}

async function spawnServer(paths: WorkspacePaths, profile: Profile, port: number) {
  const bin = findCli()
  await writeAtomic(paths.token, randomBytes(32).toString('hex'))
  const out = await open(paths.stdout, 'w')
  try {
    const err = await open(paths.stderr, 'w')
    try {
      const child = spawn(
        bin,
        [
          'serve-web',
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
          windowsHide: process.platform === 'win32',
          cwd: paths.dir,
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

export async function launch(paths: WorkspacePaths, profile: Profile): Promise<ServerState> {
  const port = await stablePort(paths)
  const child = await spawnServer(paths, profile, port)
  if (!child.pid) throw new Error('VS Code Web did not start.')
  const state: ServerState = { pid: child.pid, set: profile.key }
  try {
    await writeAtomic(paths.state, JSON.stringify(state))
  } catch (error) {
    child.kill()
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
  throw new Error('VS Code Web is still starting. Run status or retry start.')
}
