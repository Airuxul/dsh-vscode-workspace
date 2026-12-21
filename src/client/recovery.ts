import type { Shortcuts } from './types.ts'

const leaseKey = 'dshVscodeWorkspace.shortcutLease.v1'

// Only repair bindings parked by v1. Never infer ownership from a shortcut's
// value, reset a user's newer binding, or discard a lease on a failed write.
type LeaseStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export async function recoverLease(shortcuts: Shortcuts, storage: LeaseStorage, signal: AbortSignal) {
  let raw = storage.getItem(leaseKey)
  if (!raw) return
  const lease = JSON.parse(raw)
  if (
    lease?.version !== 1 ||
    typeof lease.owner !== 'string' ||
    !lease.entries ||
    typeof lease.entries !== 'object' ||
    Array.isArray(lease.entries)
  )
    return
  for (const id of Object.keys(lease.entries)) {
    const snapshot = shortcuts.config.getSnapshot()
    if (signal.aborted || snapshot.status !== 'ready' || storage.getItem(leaseKey) !== raw) return
    const overrides = snapshot.document?.profiles?.['desktop:windows']
    const entry = lease.entries[id]
    if (overrides?.[id] === null) {
      if (typeof entry?.hadOverride !== 'boolean') continue
      if (
        entry.hadOverride &&
        (typeof entry.binding?.code !== 'string' || !Array.isArray(entry.binding.modifiers))
      )
        continue
      const change = entry.hadOverride
        ? { type: 'set' as const, id, binding: entry.binding }
        : { type: 'reset' as const, id }
      const result = await shortcuts.edit(change, snapshot.revision)
      if (result.status !== 'saved' || storage.getItem(leaseKey) !== raw) return
    }
    delete lease.entries[id]
    if (!Object.keys(lease.entries).length) return storage.removeItem(leaseKey)
    raw = JSON.stringify(lease)
    storage.setItem(leaseKey, raw)
  }
}

export function installRecovery(shortcuts: Shortcuts) {
  if (shortcuts.runtime !== 'desktop' || shortcuts.platform !== 'windows') return () => {}
  const controller = new AbortController()
  const start = () => {
    if (shortcuts.config.getSnapshot().status !== 'ready') return
    unsubscribe()
    void Promise.resolve()
      .then(() => recoverLease(shortcuts, window.localStorage, controller.signal))
      .catch(() => {
        console.warn('[dsh-vscode-workspace] Legacy shortcut recovery deferred')
      })
  }
  const unsubscribe = shortcuts.config.subscribe(start)
  start()
  return () => {
    controller.abort()
    unsubscribe()
  }
}
