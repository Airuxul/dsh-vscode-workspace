import type { Packet, WorkspaceFile } from './references.ts'
import type { Citation } from './citations.ts'
import { rpcChannel } from '../shared/protocol.ts'

// Sidebar scopes keys by session and kind. Each workspace server owns a loopback port.
export function workspaceTabKey(url: string) {
  return `dsh-vscode-workspace:${new URL(url).origin}`
}

export interface State {
  running: boolean
  root: string
  origin?: string
}

export interface Rpc {
  call(
    endpoint: string,
    method: string,
    payload: object,
    signal: AbortSignal,
  ): Promise<{ ok: true; value: unknown } | { ok: false; error: { message: string } }>
}

export function workspaceApi(rpc: Rpc, sessionId: string, signal: AbortSignal) {
  async function call<T>(operation: string, body?: object): Promise<T> {
    const timeout = AbortSignal.any([
      signal,
      AbortSignal.timeout(operation === 'open' ? 360_000 : operation === 'citation' ? 60_000 : 15_000),
    ])
    const response = await rpc.call(rpcChannel, operation, { sessionId, ...body }, timeout)
    if (!response.ok) throw Error(response.error.message)
    return response.value as T
  }
  return {
    state: () => call<State>('state'),
    open: () => call<{ root: string; url: string }>('open'),
    url: (target?: Citation) => call<{ root: string; url: string | null }>(target ? 'citation-url' : 'url', target),
    citation: (root: string, target: Citation) => call('citation', { root, ...target }),
    files: (paths: string[]) =>
      call<{ files: WorkspaceFile[]; root: string }>('workspace-files', { paths }),
    pending: () => call<{ packet: Packet | null }>('pending'),
    ack: ({ id, lease }: Packet, result: 'accepted' | 'failed') => call('ack', { id, lease, result }),
  }
}
export type WorkspaceApi = ReturnType<typeof workspaceApi>
