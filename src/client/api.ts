import type { Packet, WorkspaceFile } from './references.ts'
import type { Citation } from './citations.ts'
import { rpcChannel, type FolderMemory } from '../shared/protocol.ts'
import type { Settings, SettingsView } from '../shared/settings.ts'

// Sidebar scopes keys by session and kind. Each workspace server owns a loopback port.
export function workspaceTabKey(url: string) {
  return `dsh-vscode-workspace:${new URL(url).origin}`
}

export interface State {
  running: boolean
  root: string
  origin?: string
  links?: boolean
  drop?: boolean
  generation?: string
}

export interface Rpc {
  call(
    endpoint: string,
    method: string,
    payload: object,
    signal: AbortSignal,
  ): Promise<{ ok: true; value: unknown } | { ok: false; error: { message: string } }>
}

export function settingsApi(rpc: Rpc, workspaceId: string, signal: AbortSignal) {
  async function request(operation: string, draft?: Partial<Settings>, view?: SettingsView) {
    const expected = view && {
      workspace: view.workspace,
      revision: view.revision,
      root: view.root,
      boundPreset: view.boundPreset,
      generation: view.generation,
    }
    const response = await rpc.call(
      rpcChannel,
      operation,
      { workspaceId, draft, expected },
      AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    )
    if (!response.ok) throw Error(response.error.message)
    return response.value as SettingsView
  }
  return {
    async subfolders(prefix: string) {
      const response = await rpc.call(
        rpcChannel,
        'settings-folders',
        { workspaceId, prefix },
        AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      )
      return response.ok ? (response.value as string[]) : []
    },
    preview: (draft?: Partial<Settings>) => request('settings', draft),
    save: (view: SettingsView) => request('settings-save', view.settings, view),
    stop: (view: SettingsView) => request('settings-stop', view.settings, view),
  }
}

export function workspaceApi(rpc: Rpc, sessionId: string, signal: AbortSignal) {
  async function call<T>(operation: string, body?: object): Promise<T> {
    const timeout = AbortSignal.any([
      signal,
      AbortSignal.timeout(
        operation === 'open' ? 360_000 : ['citation', 'attach'].includes(operation) ? 60_000 : 15_000,
      ),
    ])
    const response = await rpc.call(rpcChannel, operation, { sessionId, ...body }, timeout)
    if (!response.ok) throw Error(response.error.message)
    return response.value as T
  }
  return {
    state: () => call<State>('state'),
    attach: (expectedRoot: string, origin: string, account?: string, generation?: string) =>
      call<{ url: string; memory?: FolderMemory; generation?: string; autoStop?: boolean }>('attach', {
        expectedRoot,
        origin,
        account,
        generation,
      }),
    release: (expectedRoot: string, account: string, generation: string) =>
      call('release', { expectedRoot, account, generation }),
    remember: (
      expectedRoot: string,
      account: string,
      generation: string,
      trusted: boolean,
      parentTrusted: boolean,
    ) => call('remember-folders', { expectedRoot, account, generation, trusted, parentTrusted }),
    open: () =>
      call<{ root: string; url: string; links?: boolean; drop?: boolean; generation?: string }>('open'),
    url: (target?: Citation) =>
      call<{ root: string; url: string | null; links?: boolean; drop?: boolean; generation?: string }>(
        target ? 'citation-url' : 'url',
        target,
      ),
    citation: (root: string, target: Citation) => call('citation', { root, ...target }),
    files: (paths: string[]) =>
      call<{ files: WorkspaceFile[]; root: string }>('workspace-files', { paths }),
    pending: () => call<{ packet: Packet | null }>('pending'),
    ack: ({ id, lease }: Packet, result: 'accepted' | 'failed') => call('ack', { id, lease, result }),
  }
}
export type WorkspaceApi = ReturnType<typeof workspaceApi>
