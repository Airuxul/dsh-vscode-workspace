import fs from 'node:fs'
import path from 'node:path'
import { isCodeFile } from '../shared/citation.ts'
import { lineNumber, workspaceEntry } from '../shared/paths.ts'
import type { EditorCommand } from '../shared/protocol.ts'

function citationEntry(root: string, file: string) {
  try {
    return workspaceEntry(root, file)
  } catch (error) {
    if (path.isAbsolute(file) || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // A session may open a subdirectory of a repository (e.g. Unity's Client).
    // Resolve repo-relative links without ever expanding the allowed root.
    for (let dir = root; ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, '.git'))) {
        if (dir === root) throw error
        return workspaceEntry(root, path.resolve(dir, file))
      }
      if (path.dirname(dir) === dir) throw error
    }
  }
}

export function citationCommand(root: string, body: Record<string, unknown>): EditorCommand {
  if (body.root !== root) throw Error('The citation workspace has changed.')
  const { file } = body
  if (typeof file !== 'string' || file.length > 4096 || !isCodeFile(file))
    throw Error('Expected a source code file.')
  const local = file.replaceAll('\\', '/')
  if (
    local.startsWith('//') ||
    local.replace(/^[a-z]:\//i, '').includes(':') ||
    local.split('/').includes('..')
  )
    throw Error('Invalid local path.')
  const entry = citationEntry(root, local)
  if (entry.isDirectory || !isCodeFile(entry.relative)) throw Error('Expected a source code file.')
  const target = { action: 'open' as const, file: entry.relative }
  if (body.line === undefined && body.endLine === undefined) return target
  const line = lineNumber(body.line)
  if (body.endLine === undefined) return { ...target, line }
  const endLine = lineNumber(body.endLine)
  if (endLine < line) throw Error('Invalid citation range.')
  return { ...target, line, endLine }
}
