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

function editorFocused() {
  const view = document.activeElement as (HTMLElement & { getURL(): string }) | null
  if (!view?.matches('webview[data-vscode-origin]') || view.closest('[hidden]')) return false
  try {
    return view.getURL().startsWith(view.dataset.vscodeOrigin + '/')
  } catch {
    // Electron rejects getURL before dom-ready and during guest teardown.
    return false
  }
}

export function installShortcuts(shortcuts: EditorShortcuts) {
  if (shortcuts.runtime !== 'desktop' || shortcuts.platform !== 'windows') return () => {}
  const events = new AbortController()
  const { signal } = events
  let suspended = false
  const setSuspended = (active: boolean) => {
    if (active === suspended) return
    suspended = active
    // Use Desktop's temporary accelerator suppression, never rewrite user bindings on focus.
    void shortcuts.recording(active).catch((error) => {
      if (suspended === active) suspended = !active
      console.warn('[dsh-vscode-workspace] Shortcut focus update failed', error)
    })
  }
  const observer = new MutationObserver(() => sync())
  const sync = () => {
    observer.disconnect()
    const view = document.activeElement
    if (view?.matches('webview[data-vscode-origin]')) {
      // Watch only the guest's ancestry, not every streamed message in the chat.
      for (let node = view.parentElement; node; node = node.parentElement)
        observer.observe(node, { attributeFilter: ['hidden'], childList: true })
    }
    setSuspended(!signal.aborted && editorFocused())
  }
  const release = () => {
    observer.disconnect()
    setSuspended(false)
  }
  for (const event of ['focus', 'blur', 'dom-ready', 'did-navigate', 'did-navigate-in-page'])
    document.addEventListener(event, sync, { capture: true, signal })
  window.addEventListener('blur', release, { signal })
  window.addEventListener('focus', sync, { signal })
  window.addEventListener('pagehide', release, { signal })
  sync()

  const recover = () => {
    if (shortcuts.config.getSnapshot().status !== 'ready') return
    unsubscribe()
    void recoverLease(shortcuts, window.localStorage, signal).catch((error) =>
      console.warn('[dsh-vscode-workspace] Legacy shortcut recovery failed', error),
    )
  }
  const unsubscribe = shortcuts.config.subscribe(recover)
  recover()
  return () => {
    events.abort()
    unsubscribe()
    release()
  }
}
