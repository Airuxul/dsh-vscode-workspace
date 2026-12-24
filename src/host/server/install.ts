import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, utimes } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { readOptional, writeAtomic, type WorkspacePaths } from './paths.ts'
import type { ServerPlatformStrategy } from './platform.ts'
import { missingExtensions, type Profile } from './profiles.ts'
import { parentRepository } from './folders.ts'

function workspaceTitle(root: string, preset: string) {
  const parent = path.basename(path.dirname(root))
  const prefix =
    preset === 'unity' && /^client$/i.test(path.basename(root)) && parent
      ? parent.replace(/[{}$\x00-\x1f]/g, '_') + '/'
      : ''
  return 'VS Code · ' + prefix + '${rootName}${separator}${dirty}${activeEditorShort}'
}

export async function installBridge(
  paths: WorkspacePaths,
  profile: Profile,
  source = fileURLToPath(new URL('./bridge/', import.meta.url)),
) {
  const pkg = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'))
  const extensions = path.join(profile.server, 'extensions')
  const target = path.join(extensions, `${pkg.publisher}.${pkg.name}-${pkg.version}`)
  await mkdir(target, { recursive: true })
  pkg.dshWorkspaceQueue = paths.queue
  pkg.contributes.configurationDefaults = {
    ...pkg.contributes.configurationDefaults,
    'window.title': workspaceTitle(paths.root, profile.name),
    ...(parentRepository(paths.root) ? { 'git.openRepositoryInParentFolders': 'always' } : {}),
    ...profile.settings,
  }
  const files = {
    'extension.cjs': await readFile(path.join(source, 'extension.cjs'), 'utf8'),
    'package.json': JSON.stringify(pkg, null, 2) + '\n',
  }
  let changed = false
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(target, name)
    if ((await readOptional(file)) === content) continue
    await writeAtomic(file, content)
    changed = true
  }
  // VS Code's scan caches key off both the extension directory and registry mtimes.
  if (changed) {
    const now = new Date()
    const registry = path.join(extensions, 'extensions.json')
    await utimes(extensions, now, now)
    if (existsSync(registry)) await utimes(registry, now, now)
  }
  return changed
}

export async function latestBuild(strategy: ServerPlatformStrategy) {
  const cache = path.join(homedir(), '.vscode', 'cli', 'serve-web')
  const builds = []
  for (const name of await readdir(cache)) {
    if (!/^[a-f0-9]{40}$/.test(name)) continue
    const dir = path.join(cache, name)
    const node = strategy.nodeExecutable(dir)
    const script = path.join(dir, 'out', 'server-main.js')
    if (existsSync(node) && existsSync(script))
      builds.push({ node, script, time: (await stat(dir)).mtimeMs })
  }
  if (!builds.length) throw new Error('VS Code Web build unavailable. Retry start after server setup.')
  return builds.sort((a, b) => b.time - a.time)[0]
}

export async function installExtensions({ server, missing }: Profile, strategy: ServerPlatformStrategy) {
  if (!missing.length) return []
  const { node, script } = await latestBuild(strategy)
  await promisify(execFile)(
    node,
    [
      script,
      '--server-data-dir',
      server,
      '--extensions-dir',
      path.join(server, 'extensions'),
      ...missing.flatMap((id) => ['--install-extension', id]),
    ],
    { windowsHide: strategy.windowsHide, timeout: 240_000, maxBuffer: 8 * 1024 * 1024 },
  )
  const absent = await missingExtensions(server, missing)
  if (absent.length) throw new Error('Extensions missing after install: ' + absent.join(', '))
  return missing
}
