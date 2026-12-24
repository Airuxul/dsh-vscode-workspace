import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import defaults from './presets.json' with { type: 'json' }
import { isUnity, readOptional, writeAtomic, type WorkspacePaths } from './paths.ts'

async function detect(root: string) {
  if (isUnity(root)) return 'unity'
  const files = await readdir(root)
  if (files.some((name) => /\.(slnx?|csproj)$/i.test(name))) return 'dotnet'
  if (files.includes('package.json')) return 'web'
  if (files.includes('pyproject.toml') || files.includes('requirements.txt')) return 'python'
  return 'review'
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${label}.`)
  return value as Record<string, unknown>
}

async function configObject(file: string): Promise<Record<string, unknown>> {
  const raw = await readOptional(file)
  return raw === undefined ? {} : object(JSON.parse(raw.replace(/^\uFEFF/, '')), file)
}

function names(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    throw new Error(`Invalid ${label}.`)
  return value
}

export async function missingExtensions(server: string, extensions: string[]) {
  const raw = await readOptional(path.join(server, 'extensions', 'extensions.json'))
  if (!raw) return extensions
  const entries: unknown = JSON.parse(raw)
  if (!Array.isArray(entries)) throw new Error('Invalid VS Code extension registry.')
  const installed = new Set(entries.map((entry) => String(entry?.identifier?.id).toLowerCase()))
  return extensions.filter((id) => !installed.has(id))
}

export async function resolveProfile(paths: WorkspacePaths, requested?: string) {
  const config = path.join(paths.home, 'profiles.json')
  const custom = await configObject(config)
  const groups: Record<string, unknown> = {
    ...defaults.groups,
    ...object(custom.groups ?? {}, 'groups'),
  }
  const presets: Record<string, unknown> = {
    ...defaults.presets,
    ...object(custom.presets ?? {}, 'presets'),
  }
  const binding = await configObject(paths.binding)
  const detected = await detect(paths.root)
  const choice = requested ?? binding.choice ?? 'auto'
  if (typeof choice !== 'string') throw new Error('Invalid preset choice.')

  function expand(name: string) {
    if (!Object.hasOwn(presets, name) || !/^[\w-]+$/.test(name))
      throw new Error(`Unknown preset: ${name}`)
    const preset = object(presets[name], 'preset')
    const selected = names(preset.groups, 'preset groups')
    const ids = selected
      .flatMap((group) => names(groups[group], `group ${group}`))
      .map((id) => {
        if (!/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9_-]*$/i.test(id))
          throw new Error(`Invalid extension ID: ${id}`)
        return id.toLowerCase()
      })
    const extensions = [...new Set(ids)].sort()
    const key = createHash('sha256').update(JSON.stringify(extensions)).digest('hex').slice(0, 16)
    return {
      name,
      groups: selected,
      settings: object(preset.settings ?? {}, 'settings'),
      extensions,
      key,
    }
  }

  const preset = expand(choice === 'auto' ? detected : choice)
  const legacy = existsSync(path.join(paths.dir, 'server')) && choice !== 'auto'
  const base = binding.base ?? (legacy ? expand(detected).key : preset.key)
  if (typeof base !== 'string' || !/^[a-f0-9]{16}$/.test(base))
    throw new Error('Invalid base profile key.')
  const dir = base === preset.key ? paths.dir : path.join(paths.dir, 'sets', preset.key)
  const server = path.join(dir, 'server')
  const missing = await missingExtensions(server, preset.extensions)
  return {
    config,
    choice,
    boundPreset: typeof binding.choice === 'string' ? binding.choice : 'auto',
    detected,
    available: Object.keys(presets),
    ...preset,
    base,
    dir,
    server,
    missing,
  }
}

export type Profile = Awaited<ReturnType<typeof resolveProfile>>

export async function saveProfile(paths: WorkspacePaths, { choice, base }: Profile) {
  await writeAtomic(paths.binding, JSON.stringify({ root: paths.root, choice, base }, null, 2) + '\n')
}
