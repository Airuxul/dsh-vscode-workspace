import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { windowsPaths } from '../../../shared/path-style.ts'
import type { ServerPlatformStrategy } from '../platform.ts'

const run = promisify(execFile)

export const windows: ServerPlatformStrategy = {
  id: 'windows',
  windowsHide: true,
  dataRoot(env, home) {
    return env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  },
  identity: windowsPaths.identity,
  workspaceFolder: (root) => '/' + root.replaceAll('\\', '/'),
  findCli(env) {
    const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean)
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
  },
  nodeExecutable: (build) => path.join(build, 'node.exe'),
  async command({ cli }) {
    return cli()
  },
  async ownsProcess(paths, pid) {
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
  },
  async stopProcess(pid) {
    await run('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 15_000,
    })
  },
}
