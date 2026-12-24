import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { readOptional, workspaceHome } from '../src/host/server/paths.ts'
import { tryServerPlatform } from '../src/host/server/platform.ts'

// A linked plugin's dist is watched by DSH. Even a successful build can tear
// down an active editor. Do not publish until all workspaces are stopped.
export async function assertBuildSafe(home?: string) {
  if (!home) {
    const strategy = tryServerPlatform()
    if (!strategy) return // Cross-build on a host with no local server support.
    home = workspaceHome(strategy.dataRoot(process.env, homedir()))
  }
  const entries = await readdir(home).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of entries) {
    if (!/^[a-f0-9]{24}$/.test(entry)) continue
    for (const name of ['operation.lock', 'state.json']) {
      const raw = await readOptional(path.join(home, entry, name))
      if (raw === undefined) continue
      const pid = name === 'operation.lock' ? Number(raw) : JSON.parse(raw).pid
      if (Number.isSafeInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue
          throw error
        }
      }
      throw Error(`Build paused: save work and stop VS Code Web (${entry}) before updating dist.`)
    }
  }
}
