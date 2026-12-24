import type { FolderMemory } from '../shared/protocol.ts'

// Serialized into the loopback guest. Never copy the whole trust list or other
// IndexedDB data into DSH. Only exact remote URI matches leave as two booleans.
export function folderChoices(raw: unknown, authority: string, folder: string, parent?: string) {
  const entries = typeof raw === 'string' ? JSON.parse(raw)?.uriTrustInfo : undefined
  if (!Array.isArray(entries)) return
  const has = (path: string) =>
    entries.some(
      ({ trusted, uri }) =>
        trusted === true &&
        uri?.scheme === 'vscode-remote' &&
        uri.authority === authority &&
        uri.path === path &&
        !uri.query &&
        !uri.fragment,
    )
  return { trusted: has(folder), parentTrusted: !!parent && has(parent) }
}

export function trustRecord(authority: string, memory: FolderMemory) {
  const paths = []
  if (memory.trusted) paths.push(memory.folder)
  if (memory.parentTrusted && memory.parent) paths.push(memory.parent)
  return JSON.stringify({
    uriTrustInfo: paths.map((path) => ({
      uri: { scheme: 'vscode-remote', authority, path },
      trusted: true,
    })),
  })
}

// VS Code Web 1.151 stores trust in APPLICATION_SHARED. Its own writes are
// broadcast after commit. Only seed a brand-new DB, never overwrite revocations.
async function guestFolders(
  origin: string,
  memory: FolderMemory,
  marker: string,
  mode: 'seed' | 'watch' | 'read',
  parse: typeof folderChoices,
  encode: typeof trustRecord,
) {
  if (location.origin !== origin) return
  const seed = mode === 'seed'
  if (
    seed
      ? location.pathname !== '/version'
      : !document.getElementById('vscode-workbench-web-configuration') ||
        new URL(location.href).searchParams.get('folder') !== memory.folder
  )
    return
  const name = 'vscode-web-state-db-global-shared'
  const store = 'ItemTable'
  const key = 'content.trust.model.key'
  if (mode === 'watch') {
    const channel = new BroadcastChannel(name)
    channel.onmessage = ({ data }) => {
      if (data?.changed?.has?.(key) || data?.deleted?.has?.(key)) console.debug(marker)
    }
    window.addEventListener('pagehide', () => channel.close(), { once: true })
  }
  const raw = await new Promise<unknown>((resolve, reject) => {
    const request = indexedDB.open(name)
    request.onupgradeneeded = () => {
      const table = request.result.createObjectStore(store)
      if (seed) {
        table.put(encode(location.host, memory), key)
        table.put(JSON.stringify({ [key]: 1 }), '__$__targetStorageMarker')
      }
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      try {
        if (seed) return resolve(undefined)
        const get = db.transaction(store).objectStore(store).get(key)
        get.onsuccess = () => resolve(get.result)
        get.onerror = () => reject(get.error)
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
  if (!seed && raw === undefined) return { trusted: false, parentTrusted: false }
  return parse(raw, location.host, memory.folder, memory.parent)
}

type Guest = HTMLElement & { executeJavaScript(script: string): Promise<unknown> }

export function folderSession(
  guest: Guest,
  origin: string,
  memory: FolderMemory,
  signal: AbortSignal,
  remember: (trusted: boolean, parentTrusted: boolean) => Promise<unknown>,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
) {
  const marker = 'dsh-folder-change:' + crypto.randomUUID()
  // A close or disconnected RPC can interrupt a revocation. Never seed from a
  // backup with unacknowledged changes, even after a new server rotates its token.
  const dirtyKey = 'dsh-vscode-workspace:pending-trust:' + memory.scope
  const decisions = () => storage ?? window.localStorage
  function markPending() {
    try {
      decisions().setItem(dirtyKey, crypto.randomUUID())
    } catch {
      // Still forward the decision to the Host when storage is unavailable.
    }
  }
  function pendingId() {
    try {
      return decisions().getItem(dirtyKey)
    } catch {
      return 'unavailable'
    }
  }
  const run = (mode: 'seed' | 'watch' | 'read') => {
    // The Host identity and generation stay on the authenticated side of the webview.
    const args = JSON.stringify([origin, { ...memory, generation: '', scope: '' }, marker, mode])
    return guest.executeJavaScript(`(${guestFolders})(...${args},${folderChoices},${trustRecord})`)
  }
  let last = memory
  let pending = Promise.resolve()
  let retry: number | undefined
  signal.addEventListener('abort', () => clearTimeout(retry), { once: true })
  function capture(mode: 'watch' | 'read', attempt = 0) {
    pending = pending
      .then(async () => {
        if (signal.aborted) return
        let change = pendingId()
        const next = (await run(mode)) as Pick<FolderMemory, 'trusted' | 'parentTrusted'> | undefined
        if (!next || typeof next.trusted !== 'boolean' || typeof next.parentTrusted !== 'boolean') return
        if (!change && next.trusted === last.trusted && next.parentTrusted === last.parentTrusted) return
        if (
          !change &&
          !pendingId() &&
          ((last.trusted && !next.trusted) || (last.parentTrusted && !next.parentTrusted))
        ) {
          markPending()
          change = pendingId()
        }
        await remember(next.trusted, next.parentTrusted)
        last = { ...memory, ...next }
        if (change && change !== 'unavailable' && pendingId() === change)
          decisions().removeItem(dirtyKey)
      })
      .catch(() => {
        if (signal.aborted) return
        // An editor command can briefly hold the Host lock. Re-read the latest decision, never replay an old grant.
        if (retry !== undefined) return
        if (attempt >= 4) return console.warn('VS Code folder choice backup unavailable')
        retry = window.setTimeout(
          () => {
            retry = undefined
            void capture('read', attempt + 1)
          },
          1000 * 2 ** attempt,
        )
      })
    return pending
  }
  guest.addEventListener(
    'console-message',
    (event) => {
      if ((event as Event & { message?: string }).message !== marker) return
      markPending()
      capture('read')
    },
    { signal },
  )
  return {
    seed: async () => {
      if (!pendingId()) await run('seed')
    },
    watch: () => capture('watch'),
  }
}
