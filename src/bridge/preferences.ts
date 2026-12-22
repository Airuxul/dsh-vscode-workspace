import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { WorkspaceConfiguration, ConfigurationChangeEvent } from 'vscode'

const keys = [
  'workbench.colorTheme',
  'workbench.iconTheme',
  'workbench.sideBar.location',
  'editor.fontFamily',
  'editor.fontSize',
  'editor.wordWrap',
  'editor.minimap.enabled',
  'editor.lineNumbers',
  'editor.tabSize',
  'editor.indentSize',
  'editor.insertSpaces',
  'editor.detectIndentation',
]

type Preferences = Record<string, string | number | boolean | null>
type Config = Pick<WorkspaceConfiguration, 'inspect' | 'update'>

export function editorPreferences(queue: string, configuration: () => Config) {
  const file = path.join(path.dirname(queue), 'editor-preferences.json')
  let saved: Preferences = {}
  const previous = new Map<string, unknown>()

  function save(event?: ConfigurationChangeEvent) {
    const config = configuration()
    let changed = false
    for (const key of keys) {
      if (event && !event.affectsConfiguration(key)) continue
      // Never promote a project override or a preset default to a user setting.
      const value = config.inspect<Preferences[string]>(key)?.globalValue
      if (previous.get(key) === value) continue
      previous.set(key, value)
      if (saved[key] === value) continue
      if (value === undefined) delete saved[key]
      else saved[key] = value
      changed = true
    }
    if (!changed) return
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(temp, JSON.stringify(saved, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      fs.renameSync(temp, file)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }

  async function restore() {
    if (fs.existsSync(file)) saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    save()
    for (const key of keys) {
      const config = configuration()
      if (Object.hasOwn(saved, key) && config.inspect(key)?.globalValue === undefined) {
        await config.update(key, saved[key], true)
        previous.set(key, configuration().inspect(key)?.globalValue)
      }
    }
  }
  return { save, restore }
}
