import type { EditorShortcuts, Shortcuts } from './types.ts'

const leaseKey = 'dshVscodeWorkspace.shortcutLease.v1'

// Only repair bindings parked by v1. Never infer ownership from a shortcut's
// value, reset a user's newer binding, or discard a lease on a failed write.
type LeaseStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export async function recoverLease(shortcuts: Shortcuts, storage: LeaseStorage, signal?: AbortSignal) {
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
    if (signal?.aborted || snapshot.status !== 'ready' || storage.getItem(leaseKey) !== raw) return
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

export function editorShortcutLease(shortcuts: EditorShortcuts, storage: LeaseStorage) {
  const owner = crypto.randomUUID()
  let pending = Promise.resolve()
  // Serialize focus transitions: blur can arrive before Desktop acknowledges the edit.
  return (focused: boolean) => {
    pending = pending
      .then(async () => {
        if (!focused) return recoverLease(shortcuts, storage)
        if (storage.getItem(leaseKey)) return
        const entries: Record<string, { hadOverride: boolean; binding: unknown }> = {}
        const serialize = () => JSON.stringify({ version: 1, owner, entries })
        let raw: string | null = null
        for (const code of ['KeyB', 'KeyP']) {
          // Each edit publishes a new revision and effective catalog.
          const snapshot = shortcuts.config.getSnapshot()
          if (snapshot.status !== 'ready' || storage.getItem(leaseKey) !== raw) return
          const row = shortcuts.catalog
            .getSnapshot()
            .find(
              ({ binding }) =>
                binding?.code === code &&
                !binding.secondCode &&
                binding.modifiers.length === 1 &&
                binding.modifiers[0] === 'control',
            )
          if (!row) continue
          const binding = snapshot.document?.profiles?.['desktop:windows']?.[row.id]
          if (binding === null) continue
          entries[row.id] = { hadOverride: binding !== undefined, binding }
          raw = serialize()
          storage.setItem(leaseKey, raw)
          const result = await shortcuts.edit(
            { type: 'set', id: row.id, binding: null },
            snapshot.revision,
          )
          if (result.status !== 'saved' && storage.getItem(leaseKey) === raw) {
            delete entries[row.id]
            raw = Object.keys(entries).length ? serialize() : null
            if (raw) storage.setItem(leaseKey, raw)
            else storage.removeItem(leaseKey)
          }
        }
      })
      .catch(() => console.warn('[dsh-vscode-workspace] Shortcut update failed'))
    return pending
  }
}

export function installShortcuts(shortcuts: EditorShortcuts) {
  if (shortcuts.runtime !== 'desktop' || shortcuts.platform !== 'windows') return () => {}
  const update = editorShortcutLease(shortcuts, window.localStorage)
  const events = new AbortController()
  let focused = false
  const sync = () => {
    const view = document.activeElement as (HTMLElement & { getURL(): string }) | null
    const active =
      !!view?.matches('webview[data-vscode-origin]') &&
      !view.closest('[hidden]') &&
      view.getURL().startsWith(view.dataset.vscodeOrigin + '/')
    if (active === focused) return
    focused = active
    void update(active)
  }
  const start = () => {
    if (shortcuts.config.getSnapshot().status !== 'ready') return
    unsubscribe()
    void update(false)
    sync()
    for (const event of ['focus', 'blur'])
      document.addEventListener(event, sync, { capture: true, signal: events.signal })
  }
  const unsubscribe = shortcuts.config.subscribe(start)
  start()
  return () => {
    events.abort()
    unsubscribe()
    void update(false)
  }
}
