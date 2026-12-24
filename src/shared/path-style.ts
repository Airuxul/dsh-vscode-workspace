// A browser may be on a different OS from the workspace. Select by the path
// received from the Host or VS Code, never by the browser's user agent.
export interface PathStyle {
  identity(path: string): string
  fromDrop(path: string): string | undefined
}

export const posixPaths: PathStyle = {
  identity: (path) => path,
  fromDrop: (path) => (path.startsWith('/') ? path : undefined),
}

export const windowsPaths: PathStyle = {
  identity: (path) => path.toLowerCase(),
  fromDrop(path) {
    const native = path.replace(/^\/(?=[a-z]:[\\/])/i, '').replaceAll('/', '\\')
    if (/^(?:[a-z]:\\|\\\\)/i.test(native)) return native
  },
}

export function pathStyle(path: string): PathStyle {
  return /^(?:\/?[a-z]:[\\/]|\/\/|\\\\)/i.test(path) ? windowsPaths : posixPaths
}
