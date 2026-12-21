import type { Packet, WorkspaceFile } from './references.ts'
import { rpcPrefix } from '../shared/protocol.ts'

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
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
    const response = await rpc.call('/api', rpcPrefix + operation, { sessionId, ...body }, timeout)
    if (!response.ok) throw Error(response.error.message)
    return response.value as T
  }
  return {
    state: () => call<State>('state'),
    url: () => call<{ url: string }>('url'),
    files: (paths: string[]) =>
      call<{ files: WorkspaceFile[]; root: string }>('workspace-files', { paths }),
    pending: () => call<{ packet: Packet | null }>('pending'),
    ack: ({ id, lease }: Packet, result: 'accepted' | 'failed') => call('ack', { id, lease, result }),
  }
}
export type WorkspaceApi = ReturnType<typeof workspaceApi>
