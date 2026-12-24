export const selectionLifetimeMs = 15_000
export const maxSelection = 32_768
export const rpcChannel = '/dsh-vscode-workspace'
export interface FolderMemory {
  scope: string
  generation: string
  folder: string
  parent?: string
  trusted: boolean
  parentTrusted: boolean
}
export interface SelectionReference {
  title: string
  text: string
  file?: string
  language?: string
  startLine?: number
  endLine?: number
}
export interface Packet extends SelectionReference {
  id: string
  root: string
  expires: number
  claimUntil: number
  lease: string
}
export const editorActions = [
  'open',
  'search',
  'changes',
  'diff',
  'definition',
  'context',
  'selection',
  'active',
  'layout',
  'unity',
  'locations',
] as const
export type EditorAction = (typeof editorActions)[number]
export type Location = { file: string; line: number }
export type OpenTarget = { file: string; line?: number; endLine?: number }
type Parameters = {
  open: OpenTarget
  definition: Location & { column: number }
  search: { query: string }
  diff: { file: string; other: string }
  locations: { items: Location[] }
}
export type EditorCommand = {
  [A in EditorAction]: { action: A } & (A extends keyof Parameters ? Parameters[A] : {})
}[EditorAction]
export type EditorRequest = EditorCommand & { root: string; expires: number }
