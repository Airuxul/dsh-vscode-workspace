import { createHash, randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { serverPlatform } from './platform.ts'
import { workspaceEntry } from '../../shared/paths.ts'

export function isUnity(root: string): boolean {
  return existsSync(path.join(root, 'ProjectSettings', 'ProjectVersion.txt'))
}

export function workspaceRoot(input: string): string {
  if (!path.isAbsolute(input)) throw new Error('Expected an absolute workspace path.')
  const root = realpathSync.native(input)
  if (!statSync(root).isDirectory()) throw new Error('Expected a workspace directory.')
  return root
}

// Compatibility mode only. A symlink named Client must not expand the workspace.
export function resolveRoot(input: string): string {
  const root = workspaceRoot(input)
  if (!isUnity(root) && isUnity(path.join(root, 'Client'))) {
    try {
      return workspaceEntry(root, 'Client').absolute
    } catch {
      // Ignore inaccessible or external projects in automatic mode.
    }
  }
  return root
}

export function workspaceHome(dataRoot: string) {
  return path.join(dataRoot, 'DshVscodeWorkspace')
}

export function instance(root: string, local?: string, platform = process.platform) {
  const strategy = serverPlatform(platform)
  const home = workspaceHome(local ?? strategy.dataRoot(process.env, homedir()))
  const hash = createHash('sha256').update(strategy.identity(root)).digest()
  const id = hash.toString('hex', 0, 12)
  const dir = path.join(home, id)
  return {
    strategy,
    portSeed: hash.readUInt32BE(0),
    root,
    home,
    dir,
    license: path.join(home, 'accepted-vscode-server-license'),
    queue: path.join(dir, 'requests'),
    port: path.join(dir, 'web-port'),
    token: path.join(dir, 'token'),
    state: path.join(dir, 'state.json'),
    binding: path.join(dir, 'profile.json'),
    preferences: path.join(dir, 'workspace.json'),
    stdout: path.join(dir, 'out.log'),
    stderr: path.join(dir, 'err.log'),
  } as const
}

export type WorkspacePaths = ReturnType<typeof instance>

export async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

export async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, data, { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}
