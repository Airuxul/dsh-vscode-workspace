import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { FolderMemory } from '../../shared/protocol.ts'
import { whenIdle } from '../lock.ts'
import { isUnity, readOptional, writeAtomic, type WorkspacePaths } from './paths.ts'

// Unity opens Client, not the DSH project root. Don't search arbitrary ancestors.
export function parentRepository(root: string) {
  const parent = path.dirname(root)
  if (
    /^client$/i.test(path.basename(root)) &&
    isUnity(root) &&
    !existsSync(path.join(root, '.git')) &&
    parent !== path.parse(parent).root &&
    existsSync(path.join(parent, '.git'))
  )
    return parent
}

// Reading a new generation and saving a decision must serialize with each other,
// not with long-running editor commands. Read the token only after taking this lock.
export function withFolderMemory<T>(
  paths: WorkspacePaths,
  account: string,
  run: (store: Awaited<ReturnType<typeof folderMemory>>) => Promise<T>,
) {
  return whenIdle(path.join(paths.dir, 'folder-decisions'), async () =>
    run(await folderMemory(paths, account)),
  )
}

export async function folderMemory(paths: WorkspacePaths, account: string) {
  const folder = paths.strategy.workspaceFolder(paths.root)
  const repo = parentRepository(paths.root)
  const parent = repo && paths.strategy.workspaceFolder(repo)
  const scope = createHash('sha256')
    .update(JSON.stringify([paths.root, account]))
    .digest('hex')
  const file = path.join(paths.dir, `folders-${scope}.json`)
  // Every server takeover rotates the token. An old guest must never undo a revocation.
  const token = await readOptional(paths.token)
  if (!token) throw Error('VS Code Web is not running.')
  const generation = createHash('sha256').update(scope).update(token).digest('hex')
  return {
    async read(): Promise<FolderMemory> {
      const raw = await readOptional(file)
      let saved
      try {
        saved = raw && JSON.parse(raw)
      } catch {
        // Unknown or damaged backup: let VS Code ask again.
      }
      return {
        scope,
        generation,
        folder,
        parent,
        trusted: saved?.folder === folder,
        parentTrusted: !!parent && saved?.parent === parent,
      }
    },
    async save(body: Record<string, unknown>) {
      if (
        body.generation !== generation ||
        typeof body.trusted !== 'boolean' ||
        typeof body.parentTrusted !== 'boolean' ||
        (body.parentTrusted && !parent)
      )
        throw Error('Invalid or expired VS Code folder state.')
      await writeAtomic(
        file,
        JSON.stringify({
          folder: body.trusted ? folder : undefined,
          parent: body.parentTrusted ? parent : undefined,
        }) + '\n',
      )
    },
  }
}
