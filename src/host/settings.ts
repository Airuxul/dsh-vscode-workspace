import { existsSync } from 'node:fs'
import { opendir, rm } from 'node:fs/promises'
import path from 'node:path'
import { defaults, directoryModes, type Settings, type SettingsView } from '../shared/settings.ts'
import { workspaceEntry } from '../shared/paths.ts'
import { instance, readOptional, resolveRoot, workspaceRoot, writeAtomic } from './server/paths.ts'
import { resolveProfile, saveProfile } from './server/profiles.ts'
import { ServerManager } from './server/index.ts'
import { exclusive } from './workspace.ts'

type Mapping = Omit<Settings, 'preset'>

function parse(value: unknown): Mapping {
  if (!value || typeof value !== 'object') throw Error('Invalid workspace settings.')
  const { mode, directory, links, drop } = value as Settings
  if (
    !directoryModes.includes(mode) ||
    typeof directory !== 'string' ||
    typeof links !== 'boolean' ||
    typeof drop !== 'boolean'
  )
    throw Error('Invalid workspace settings.')
  return { mode, directory: mode === 'custom' ? directory : '', links, drop }
}

function target(base: string, { mode, directory }: Mapping) {
  if (mode === 'root') return base
  if (mode === 'auto') return resolveRoot(base)
  const relative = directory.replaceAll('\\', '/')
  if (
    !relative.trim() ||
    relative.startsWith('/') ||
    relative.includes(':') ||
    relative.split('/').includes('..')
  )
    throw Error('Invalid subdirectory.')
  const entry = workspaceEntry(base, relative)
  if (!entry.isDirectory) throw Error('Expected a directory.')
  return entry.absolute
}

// Bind a DSH cwd to one folder, independently of that folder's shared extension set.
// Never follow a second mapping when the selected folder is itself a DSH workspace.
export function workspaceSettings(input: string, local?: string) {
  const base = workspaceRoot(input)
  const source = instance(base, local)
  async function load() {
    const raw = await readOptional(source.preferences)
    if (raw !== undefined) return { mapping: parse(JSON.parse(raw)), revision: raw }
    // Before directory mapping, opening a Unity Client created a profile binding there.
    // Preserve those existing projects, but don't assume new repositories are Unity.
    const legacy = resolveRoot(base)
    const mode =
      legacy !== base && !existsSync(source.binding) && existsSync(instance(legacy, local).binding)
        ? 'auto'
        : 'root'
    return { mapping: parse({ ...defaults, mode }), revision: '' }
  }

  async function resolve() {
    const { mapping } = await load()
    return { root: target(base, mapping), links: mapping.links, drop: mapping.drop }
  }

  async function preview(draft?: unknown): Promise<SettingsView> {
    const { mapping, revision } = await load()
    const candidate = draft === undefined ? mapping : parse(draft)
    const requested = (draft as Partial<Settings> | undefined)?.preset
    if (requested !== undefined && (typeof requested !== 'string' || !/^[\w-]+$/.test(requested)))
      throw Error('Invalid preset.')
    const view: SettingsView = {
      workspace: base,
      revision,
      settings: { ...candidate, preset: requested ?? 'auto' },
      available: [],
      extensions: [],
      running: false,
      needsStop: false,
    }
    try {
      view.root = target(base, candidate)
    } catch {
      return { ...view, error: 'invalidDirectory' }
    }
    const project = instance(view.root, local)
    try {
      const profile = await resolveProfile(project, requested)
      view.settings.preset = profile.choice
      view.boundPreset = profile.boundPreset
      view.name = profile.name
      view.available = profile.available
      view.extensions = profile.extensions
    } catch {
      return { ...view, error: 'invalidPreset' }
    }
    const state = await new ServerManager(project).status()
    view.running = state.running
    view.generation = state.generation
    view.needsStop = view.running && view.settings.preset !== view.boundPreset
    return view
  }

  async function save(draft: unknown, expected: Partial<SettingsView>, signal?: AbortSignal) {
    const mapping = parse(draft)
    if (typeof (draft as Settings).preset !== 'string') throw Error('Invalid preset.')
    const root = target(base, mapping)
    const project = instance(root, local)
    const commit = async () => {
      signal?.throwIfAborted()
      const { revision } = await load()
      const profile = await resolveProfile(project, (draft as Settings).preset)
      if (
        revision !== expected.revision ||
        root !== expected.root ||
        base !== expected.workspace ||
        profile.boundPreset !== expected.boundPreset ||
        target(base, mapping) !== root
      )
        throw Error('settingsChanged')
      const changed = profile.choice !== profile.boundPreset
      if (changed && (await new ServerManager(project).status()).running) throw Error('stopRequired')
      const old = changed && (await readOptional(project.binding))
      signal?.throwIfAborted()
      if (changed) await saveProfile(project, profile)
      try {
        await writeAtomic(source.preferences, JSON.stringify(mapping) + '\n')
      } catch (error) {
        if (changed) {
          if (typeof old === 'string') await writeAtomic(project.binding, old)
          else await rm(project.binding, { force: true })
        }
        throw error
      }
    }
    await exclusive(source.dir, () =>
      source.dir === project.dir ? commit() : exclusive(project.dir, commit),
    )
    return preview()
  }
  async function stop(draft: unknown, expected: Partial<SettingsView>, signal: AbortSignal) {
    const root = target(base, parse(draft))
    const project = instance(root, local)
    return exclusive(project.dir, async () => {
      const view = await preview(draft)
      if (
        view.error ||
        view.workspace !== expected.workspace ||
        view.revision !== expected.revision ||
        root !== expected.root ||
        view.root !== root ||
        !expected.generation ||
        view.generation !== expected.generation ||
        view.boundPreset !== expected.boundPreset
      )
        throw Error('settingsChanged')
      signal.throwIfAborted()
      if (view.running) await new ServerManager(project).stop()
      return preview(draft)
    })
  }
  async function subfolders(prefix: unknown) {
    if (typeof prefix !== 'string' || prefix.length > 4096) throw Error('Invalid subdirectory.')
    const value = prefix.replaceAll('\\', '/')
    const parent = value.slice(0, value.lastIndexOf('/') + 1)
    const dir =
      !parent || parent === './'
        ? base
        : target(base, { ...defaults, mode: 'custom', directory: parent })
    const search = path.basename(value.slice(parent.length)).toLowerCase()
    const folders: string[] = []
    for await (const entry of await opendir(dir)) {
      if (
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        entry.name.toLowerCase().startsWith(search)
      )
        folders.push(parent + entry.name)
      if (folders.length >= 60) break
    }
    return folders.sort()
  }
  return { resolve, preview, save, stop, subfolders }
}
