import type { WorkspaceApi } from './api.ts'
import { packetReference } from './references.ts'
import type { Input } from './types.ts'

export function canReceive(input: Input) {
  return input.state.getSnapshot().phase === 'plain' && input.canInsertReferences()
}

// Keep the insertion distinct from its acknowledgement. A failed RPC response
// must not append a second chip on the next poll, even after a component remount.
export function selectionReceiver() {
  const delivered = new Map<string, number>()
  return async function receive(
    api: Pick<WorkspaceApi, 'pending' | 'ack'>,
    root: string,
    input: Input,
    current: () => boolean,
    added: () => void,
  ) {
    if (!current() || !canReceive(input)) return
    const { packet } = await api.pending()
    const now = Date.now()
    for (const [id, expiry] of delivered) if (expiry <= now) delivered.delete(id)
    if (
      !packet ||
      !packet.lease ||
      packet.root !== root ||
      !(packet.expires > now && packet.claimUntil > now)
    )
      return
    if (delivered.has(packet.id)) return api.ack(packet, 'accepted')
    let applied = false
    try {
      if (current() && canReceive(input)) applied = input.addReferences([packetReference(packet)])
      if (applied) {
        delivered.set(packet.id, packet.expires)
        added()
        input.focus()
      }
    } finally {
      await api.ack(packet, applied ? 'accepted' : 'failed')
    }
  }
}
