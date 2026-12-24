import { createHash, randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export function isUnity(root: string): boolean {
  return existsSync(path.join(root, 'ProjectSettings', 'ProjectVersion.txt'))
}

export function resolveRoot(input: string): string {
  if (!path.isAbsolute(input)) throw new Error('Expected an absolute workspace path.')
  const root = realpathSync.native(input)
  if (!statSync(root).isDirectory()) throw new Error('Expected a workspace directory.')
  const client = path.join(root, 'Client')
  return !isUnity(root) && isUnity(client) ? realpathSync.native(client) : root
}

export function instance(
  root: string,
  local =
    process.env.LOCALAPPDATA ||
    (process.platform === 'win32'
      ? path.join(homedir(), 'AppData', 'Local')
      : path.join(homedir(), 'Library', 'Application Support')),
) {
  const identity = process.platform === 'win32' ? root.toLowerCase() : root
  const id = createHash('sha256').update(identity).digest('hex').slice(0, 24)
  const home = path.join(local, 'DshVscodeWorkspace')
  const dir = path.join(home, id)
  return {
    root,
    home,
    dir,
    license: path.join(home, 'accepted-vscode-server-license'),
    queue: path.join(dir, 'requests'),
    port: path.join(dir, 'web-port'),
    token: path.join(dir, 'token'),
    state: path.join(dir, 'state.json'),
    binding: path.join(dir, 'profile.json'),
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
