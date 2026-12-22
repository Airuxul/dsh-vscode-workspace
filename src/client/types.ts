import type { Rpc } from './api.ts'

// The dynamic loader supplies these services and React, not npm modules.
export type Dispose = () => void
export type Translate = (key: string) => string
interface Snapshot<T> {
  getSnapshot(): T
  subscribe(listener: () => void): Dispose
}
export interface Reference {
  source: string
  label: string
  ref: string
  appearance: 'file' | 'folder'
  clipboardText: string
}
export interface Input {
  state: Snapshot<{ phase: string }>
  canInsertReferences(): boolean
  addReferences(references: Reference[]): boolean
  focus(): void
  notify(level: 'error', text: string): void
}
interface SessionScope {
  get(key: 'conversation'): { input: { for(scope: SessionScope): Input } } | undefined
}
export interface ReactApi {
  createElement(type: string, props: object, ...children: unknown[]): unknown
  useEffect(effect: () => Dispose, dependencies: readonly unknown[]): void
  useLayoutEffect(effect: () => Dispose | void, dependencies: readonly unknown[]): void
  useState<T>(initial: T): [T, (value: T) => void]
  useRef<T>(initial: T): { current: T }
}
export interface Shortcuts {
  runtime: string
  platform: string
  config: Snapshot<{
    status: string
    revision: unknown
    document?: { profiles?: Record<string, Record<string, unknown>> }
  }>
  edit(
    change: { type: 'reset' | 'set'; id: string; binding?: object | null },
    revision: unknown,
  ): Promise<{ status: string }>
}
export interface EditorShortcuts extends Shortcuts {
  catalog: Snapshot<readonly {
    id: string
    binding: { code: string; secondCode?: string; modifiers: readonly string[] } | null
  }[]>
}
interface Effects {
  effect(register: () => Dispose, description: string): void
}
export interface Context extends Effects {
  connection: { rpc: Rpc }
  sidebarRight: {
    mounted: Snapshot<string | null>
    openContent(
      tab: 'vscode-workspace',
      content: { url: string; account: string },
      options: { key: string },
    ): void
    openTab(tab: 'browser', options: { params: { url: string } }): void
  }
  sidebarRightTabs: { register(definition: object): Dispose }
  workspaces: {
    list: Snapshot<{ phase: string; items: readonly { path: string; sessionIds: readonly string[] }[] }>
  }
  sessions: { scope(id: string): SessionScope | undefined; binding(id: string): unknown }
  locale: { bind(namespace: string): Translate; register(namespace: string, copy: object): Dispose }
  slots: {
    inject(name: string, register: () => Dispose): void
    register<P>(options: object, view: (props: P) => unknown): Dispose
  }
  inject(keys: ['shortcuts'], run: (scope: Effects & { shortcuts: EditorShortcuts }) => void): void
  inject(
    keys: ['inputTriggers'],
    run: (scope: Effects & { inputTriggers: { registerSource(source: object): Dispose } }) => void,
  ): void
}

export function composer(ctx: Context, id: string) {
  const binding = ctx.sessions.binding(id)
  const scope = ctx.sessions.scope(id)
  if (!scope || !binding) return
  const input = scope.get('conversation')?.input.for(scope)
  if (!input) return
  const current = () =>
    ctx.sidebarRight.mounted.getSnapshot() === id &&
    ctx.sessions.binding(id) === binding &&
    ctx.sessions.scope(id) === scope
  if (current()) return { input, current }
}
