import fs from 'node:fs'
import path from 'node:path'

export function workspaceEntry(root: string, value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\x00-\x1f]/.test(value))
    throw Error('Invalid path.')
  const base = fs.realpathSync.native(root)
  function relativeToRoot(full: string) {
    const relative = path.relative(base, full)
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative)
    )
      throw Error('Expected a path inside the workspace.')
    return relative
  }
  const resolved = path.resolve(base, value)
  relativeToRoot(resolved)
  const absolute = fs.realpathSync.native(resolved)
  const relative = relativeToRoot(absolute)
  const stat = fs.statSync(absolute)
  if (!stat.isFile() && !stat.isDirectory()) throw Error('Expected a file or directory.')
  return {
    absolute,
    relative: relative.replaceAll('\\', '/'),
    name: path.basename(absolute),
    isDirectory: stat.isDirectory(),
  }
}
export function inside(root: string, file: string) {
  const entry = workspaceEntry(root, file)
  if (entry.isDirectory) throw Error('Expected a file.')
  return entry.absolute
}
export function lineNumber(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw Error('Expected a positive integer position.')
  return value
}
