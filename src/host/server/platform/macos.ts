import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { posixPaths } from '../../../shared/path-style.ts'
import type { ServerPlatformStrategy } from '../platform.ts'

const run = promisify(execFile)

// Extension hosts and their children can create separate process groups. Only
// accept the actual executable inside this project's private extension install,
// never a substring of argv, an arbitrary dotnet process, or the VS Code app.
export function languageService(executable: string, tokenFile: string) {
  const prefix = path.dirname(tokenFile) + '/'
  if (!executable.startsWith(prefix)) return
  const relative = executable.slice(prefix.length).replace(/^sets\/[a-f0-9]{16}\//, '')
  if (
    /^server\/extensions\/ms-dotnettools\.csharp-[\w.-]+\/\.roslyn\/Microsoft\.CodeAnalysis\.LanguageServer$/.test(
      relative,
    )
  )
    return 'Roslyn'
  if (
    /^server\/extensions\/ms-dotnettools\.csdevkit-[\w.-]+\/components\/server\/CSDevKit$/.test(relative)
  )
    return 'CSDevKit'
}

async function languages(token: string) {
  const { stdout } = await run('/bin/ps', ['-axww', '-o', 'pid=,comm='], { timeout: 5000 })
  const found = new Map<number, string>()
  for (const row of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(row)
    if (!match || Number(match[1]) <= 1) continue
    const service = languageService(match[2].trim(), token)
    if (service) found.set(Number(match[1]), service)
  }
  return found
}

async function retireLanguages(token: string) {
  // Give Roslyn time to notice the lost extension host and shut itself down.
  for (let attempt = 0; attempt <= 24; attempt++) {
    const pending = await languages(token)
    if (!pending.size) return
    if (attempt === 24)
      throw Error('Previous C# services are still running. Refusing to launch a duplicate.')
    if (attempt === 4 || attempt === 20) {
      for (const [pid, service] of pending) {
        if ((await languages(token)).get(pid) !== service) continue
        try {
          process.kill(pid, attempt === 4 ? 'SIGTERM' : 'SIGKILL')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      }
    }
    await sleep(250)
  }
}

export function isMacWorkspaceServer(command: string, tokenFile: string) {
  const options = ` --connection-token-file ${tokenFile} --server-data-dir `
  if (!command.includes(options)) return false
  return (
    /^.*\/code(?:-tunnel)? serve-web --host 127\.0\.0\.1 /.test(command) ||
    /^(.+\/\.vscode\/cli\/serve-web\/[a-f0-9]{40})\/node \1\/out\/server-main\.js --reconnection-grace-time \d+ --host 127\.0\.0\.1 /.test(
      command,
    )
  )
}

export const macos: ServerPlatformStrategy = {
  id: 'macos',
  windowsHide: false,
  dataRoot: (_env, home) => path.join(home, 'Library', 'Application Support'),
  identity: posixPaths.identity,
  workspaceFolder: (root) => root.replaceAll('\\', '/'),
  findCli(env, home) {
    const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean)
    const candidates = [
      env.VSCODE_CLI,
      ...dirs.map((dir) => path.join(dir, 'code')),
      path.join(home, '.vscode', 'cli', 'code'),
      path.join(home, 'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'),
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    ].filter((candidate): candidate is string => !!candidate)
    const cli = candidates.find((candidate) => path.isAbsolute(candidate) && existsSync(candidate))
    if (cli) return cli
    throw new Error(
      'Install Microsoft Visual Studio Code and add its code CLI to PATH, or set VSCODE_CLI.',
    )
  },
  nodeExecutable: (build) => path.join(build, 'node'),
  async command({ cached, help, cli }) {
    // The wrapper doesn't forward this flag. Probe before spawning, never retry a live server.
    try {
      const { node, script } = await cached()
      if ((await help(node, script)).includes('--reconnection-grace-time')) {
        return { bin: node, args: [script, '--reconnection-grace-time', '15'] }
      }
    } catch {
      // First launch, unavailable cache or unsupported probe: use the CLI's own policy.
    }
    return cli()
  },
  async ownsProcess(paths, pid) {
    try {
      const { stdout } = await run('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], {
        timeout: 5000,
      })
      return isMacWorkspaceServer(stdout.trim(), paths.token)
    } catch (error) {
      if ((error as { code?: number }).code === 1 && !(error as { stdout?: string }).stdout?.trim())
        return false // process exited between the two observations
      throw error
    }
  },
  async retireOrphans(paths) {
    // A crash can leave a detached server alive with no state file. Only inspect
    // candidate group leaders, and require this workspace's exact token-file path.
    const { stdout } = await run('/bin/ps', ['-axww', '-o', 'pid=,pgid=,comm='], { timeout: 5000 })
    for (const row of stdout.split('\n')) {
      const match = row.match(/^\s*(\d+)\s+(\d+)\s+.*\/(?:code|code-tunnel|node)$/)
      if (!match || match[1] !== match[2]) continue
      const pid = Number(match[1])
      if (pid > 1 && (await this.ownsProcess(paths, pid))) await this.stopProcess(pid)
    }
    await retireLanguages(paths.token)
  },
  async stopProcess(pid) {
    // Only detached servers launched by this plugin lead their own process group.
    const { stdout } = await run('/bin/ps', ['-p', String(pid), '-o', 'pgid='], { timeout: 5000 })
    if (Number(stdout) !== pid) throw Error('Refusing to stop an unverified VS Code process group.')
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        process.kill(-pid, attempt === 0 ? 'SIGTERM' : 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
        throw error
      }
      await sleep(50)
    }
    throw Error('Previous VS Code process group is still running. Refusing to launch a duplicate.')
  },
}
