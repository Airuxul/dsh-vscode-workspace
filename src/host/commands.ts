import path from 'node:path'
import { workspaceEntry, lineNumber } from '../shared/paths.ts'
import { editorActions, type EditorCommand } from '../shared/protocol.ts'

export const actions = [...editorActions, 'start', 'stop', 'status', 'profile', 'settings'] as const
export type ToolArgs = {
  action: (typeof actions)[number]
  root?: string
  acceptLicense?: boolean
  choice?: string
  settings?: Partial<import('../shared/settings.ts').Settings>
  file?: string
  other?: string
  query?: string
  line?: number
  column?: number
  items?: { file: string; line: number }[]
}

export function editorCommand(root: string, args: ToolArgs): EditorCommand {
  const file = (value?: string) => {
    if (!value || path.isAbsolute(value)) throw Error('Expected a project-relative file.')
    const entry = workspaceEntry(root, value)
    if (entry.isDirectory) throw Error('Expected a file.')
    return entry.relative
  }
  const { action } = args
  switch (action) {
    case 'open':
      return { action, file: file(args.file), line: lineNumber(args.line ?? 1) }
    case 'definition':
      return {
        action,
        file: file(args.file),
        line: lineNumber(args.line),
        column: lineNumber(args.column),
      }
    case 'diff':
      return { action, file: file(args.file), other: file(args.other) }
    case 'search':
      if (!args.query?.trim()) throw Error('Expected nonempty search text.')
      return { action, query: args.query }
    case 'locations':
      if (!Array.isArray(args.items) || !args.items.length || args.items.length > 30)
        throw Error('Expected 1–30 locations.')
      return {
        action,
        items: args.items.map((item) => ({ file: file(item.file), line: lineNumber(item.line) })),
      }
    case 'active':
    case 'selection':
    case 'changes':
    case 'context':
    case 'layout':
    case 'unity':
      return { action }
    default:
      throw Error('Unsupported editor command.')
  }
}
