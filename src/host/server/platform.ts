import { macos } from './platform/macos.ts'
import { windows } from './platform/windows.ts'

interface Command {
  bin: string
  args: string[]
}

// Lazy inputs: CLI discovery is unnecessary on a cache hit, and not every
// platform needs to probe the cached server before starting it.
interface LaunchSources {
  cached(): Promise<{ node: string; script: string }>
  help(node: string, script: string): Promise<string>
  cli(): Command
}

export interface ServerPlatformStrategy {
  readonly id: 'windows' | 'macos'
  readonly windowsHide: boolean
  dataRoot(env: NodeJS.ProcessEnv, home: string): string
  identity(root: string): string
  workspaceFolder(root: string): string
  findCli(env: NodeJS.ProcessEnv, home: string): string
  nodeExecutable(build: string): string
  command(sources: LaunchSources): Promise<Command>
  ownsProcess(paths: { token: string }, pid: number): Promise<boolean>
  retireOrphans?(paths: { token: string }): Promise<void>
  stopProcess(pid: number): Promise<void>
}

const strategies = new Map<NodeJS.Platform, ServerPlatformStrategy>([
  ['win32', windows],
  ['darwin', macos],
])

export function tryServerPlatform(platform = process.platform) {
  return strategies.get(platform)
}

export function serverPlatform(platform = process.platform): ServerPlatformStrategy {
  const strategy = tryServerPlatform(platform)
  if (!strategy) throw new Error(`This version does not support ${platform}.`)
  return strategy
}
