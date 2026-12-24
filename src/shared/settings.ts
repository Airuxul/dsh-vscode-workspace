export const directoryModes = ['root', 'custom', 'auto'] as const
export type Settings = {
  mode: (typeof directoryModes)[number]
  directory: string
  preset: string
  links: boolean
  drop: boolean
}

export const defaults: Settings = {
  mode: 'root',
  directory: '',
  preset: 'auto',
  links: true,
  drop: true,
}
export type SettingsView = {
  workspace: string
  revision: string
  settings: Settings
  root?: string
  boundPreset?: string
  name?: string
  available: string[]
  extensions: string[]
  running: boolean
  generation?: string
  needsStop: boolean
  error?: string
}
