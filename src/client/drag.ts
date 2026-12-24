import { fileReference } from './references.ts'
import { canReceive } from './selections.ts'
import type { WorkspaceApi } from './api.ts'
import type { Input } from './types.ts'

const formats = [
  'application/vnd.code.uri-list',
  'codefiles',
  'resourceurls',
  'codeeditors',
  'application/vnd.code.tree.explorer',
]
type Payload = Record<string, string>

function asPath(value: unknown) {
  if (typeof value !== 'string') return
  let path = value.trim()
  if (/^(file|vscode-remote):\/\//i.test(path)) {
    try {
      const url = new URL(path)
      path = decodeURIComponent(url.pathname)
      if (url.protocol === 'file:' && url.hostname && url.hostname !== 'localhost')
        path = '//' + url.hostname + path
    } catch {
      return
    }
  }
  if (path.startsWith('/') && !path.startsWith('//') && !/^\/[a-z]:[\\/]/i.test(path))
    return path
  path = path.replace(/^\/(?=[a-z]:[\\/])/i, '').replaceAll('/', '\\')
  if (/^(?:[a-z]:\\|\\\\)/i.test(path)) return path
}

export function parsePaths(data: Payload): string[] {
  const values = new Map(Object.entries(data).map(([key, value]) => [key.toLowerCase(), value]))
  for (const type of [...formats, 'text/uri-list', 'text/plain']) {
    const raw = values.get(type)
    if (!raw || typeof raw !== 'string') continue
    let items: unknown[]
    if (type.includes('/')) items = raw.split(/\r?\n/)
    else {
      try {
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) continue
        items = parsed.map(
          (item) => item?.resource?.external ?? item?.resource?.path ?? item?.resource ?? item,
        )
      } catch {
        continue
      }
    }
    const paths = items.map(asPath).filter((path): path is string => !!path)
    if (paths.length) return [...new Set(paths)]
  }
  return []
}

interface Webview extends HTMLElement {
  getURL(): string
  executeJavaScript(script: string): Promise<unknown>
}

// Serialized into the guest: no imports, captured variables or console payloads.
function guest(origin: string, key: string, types: string[], remove: boolean) {
  if (location.origin !== origin) return
  const page = window as unknown as Record<string, AbortController>
  page[key]?.abort()
  delete page[key]
  if (remove) return
  const controller = (page[key] = new AbortController())
  const { signal } = controller
  const captured = new WeakSet<DataTransfer>()
  const take = (transfer: DataTransfer | null) => {
    if (
      !transfer ||
      signal.aborted ||
      captured.has(transfer) ||
      !transfer.types.some((type) => types.includes(type.toLowerCase()))
    )
      return
    const data: Payload = {}
    for (const type of transfer.types) {
      if (types.includes(type.toLowerCase()) || type === 'text/uri-list')
        data[type] = transfer.getData(type).slice(0, 100_000)
    }
    if (!Object.values(data).some(Boolean)) return
    captured.add(transfer)
    // The console carries only a gesture marker; paths stay in memory.
    Object.assign(controller, { data })
    console.debug(key + ':start')
  }
  // VS Code populates dataTransfer in target handlers, some of which stop propagation.
  window.addEventListener(
    'dragstart',
    (event) => {
      const transfer = event.dataTransfer
      queueMicrotask(() => take(transfer))
    },
    { capture: true, signal },
  )
  window.addEventListener('dragstart', (event) => take(event.dataTransfer), { signal })
  window.addEventListener('dragend', () => console.debug(key + ':end'), { signal })
}

function observeGuests(origin: string, begin: (view: Webview | null) => void) {
  const key = '__dshDrag_' + crypto.randomUUID()
  const views = new Map<Webview, () => void>()
  const script = (remove: boolean) =>
    `(${guest.toString()})(${JSON.stringify(origin)},${JSON.stringify(key)},${JSON.stringify(formats)},${remove})`
  const connect = (view: Webview) => {
    const matches = () => {
      try {
        return new URL(view.getURL()).origin === origin
      } catch {
        return false
      }
    }
    const install = () => {
      if (matches())
        void view.executeJavaScript(script(false)).catch(() => {
          /* retry on dom-ready */
        })
    }
    const events = new AbortController()
    view.addEventListener('dom-ready', install, { signal: events.signal })
    view.addEventListener(
      'console-message',
      (event) => {
        const { message } = event as Event & { message: string }
        if (!matches()) return
        if (message === key + ':start') begin(view)
        if (message === key + ':end') begin(null)
      },
      { signal: events.signal },
    )
    install()
    views.set(view, () => {
      events.abort()
      if (matches())
        void view.executeJavaScript(script(true)).catch(() => {
          /* guest already closed */
        })
      views.delete(view)
    })
  }
  const selector = 'webview[data-sidebar-browser-frame]'
  const scan = () => {
    for (const [view, dispose] of views) if (!view.isConnected) dispose()
    document.querySelectorAll<Webview>(selector).forEach((view) => {
      if (!views.has(view) && typeof view.executeJavaScript === 'function') connect(view)
    })
  }
  const observer = new MutationObserver((records) => {
    if (
      records.some((record) =>
        Array.from(record.addedNodes).some(
          (node) => node instanceof Element && (node.matches(selector) || node.querySelector(selector)),
        ),
      ) ||
      [...views.keys()].some((view) => !view.isConnected)
    )
      scan()
  })
  observer.observe(document.body, { childList: true, subtree: true })
  scan()
  return {
    read: async (view: Webview) => {
      const data = await view.executeJavaScript(`window[${JSON.stringify(key)}]?.data`)
      return data ? parsePaths(data as Payload) : []
    },
    dispose() {
      observer.disconnect()
      views.forEach((dispose) => dispose())
    },
  }
}

export function installDrop(
  origin: string,
  root: string,
  api: WorkspaceApi,
  input: Input,
  current: () => boolean,
  hint: (visible: boolean) => void,
  error: string,
) {
  const events = new AbortController()
  const { signal } = events
  let active: { view: Webview; expires: number } | null = null
  const guests = observeGuests(origin, (view) => {
    active = view ? { view, expires: Date.now() + 15_000 } : null
    if (!view) hint(false)
  })
  const valid = () => !signal.aborted && current()
  const handle = (event: DragEvent) => {
    const transfer = event.dataTransfer
    if (
      !valid() ||
      !transfer ||
      !(event.target instanceof Element) ||
      !event.target.closest('[data-composer-card]')
    )
      return
    const direct = transfer.types.some((type) => formats.includes(type.toLowerCase()))
    const view = active && active.expires > Date.now() ? active.view : null
    if (!direct && (!view || transfer.types.includes('Files'))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    transfer.dropEffect = 'copy'
    if (event.type !== 'drop') return hint(true)
    hint(false)
    active = null
    const payload = Object.fromEntries(transfer.types.map((type) => [type, transfer.getData(type)]))
    void (async () => {
      let paths = parsePaths(payload)
      if (!paths.length && view) paths = await guests.read(view)
      if (!valid()) return
      if (!paths.length) throw Error('Empty drop')
      const response = await api.files(paths)
      if (!valid()) return
      if (
        response.root !== root ||
        !response.files.length ||
        !canReceive(input) ||
        !input.addReferences(response.files.map(fileReference))
      )
        throw Error('Drop declined')
      input.focus()
    })().catch(() => {
      if (valid()) input.notify('error', error)
    })
  }
  const options = { capture: true, signal }
  window.addEventListener('dragover', handle, options)
  window.addEventListener('dragenter', handle, options)
  window.addEventListener('drop', handle, options)
  window.addEventListener('dragleave', () => hint(false), options)
  window.addEventListener(
    'dragend',
    () => {
      active = null
      hint(false)
    },
    options,
  )
  return () => {
    events.abort()
    guests.dispose()
    hint(false)
  }
}
