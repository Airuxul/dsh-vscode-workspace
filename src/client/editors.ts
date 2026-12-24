import { workspaceApi, workspaceTabKey, type WorkspaceApi } from './api.ts'
import { folderSession } from './folders.ts'
import type { Webview } from './drag.ts'
import type { FolderMemory } from '../shared/protocol.ts'
import { followAnchor } from './placement.ts'
import type { Context, Dispose, ReactApi, Translate } from './types.ts'

const kind = 'vscode-workspace'
const id = '@local/dsh-vscode-workspace'
type Target = { account: string; url: string; root: string; generation: string }
type TabProps = { useTabInfo(): { tab: { visible: boolean; navigation: { params?: Target } } } }

export function openEditor(
  ctx: Context,
  sessionId: string,
  url: string,
  root: string,
  generation: string,
) {
  // Use the same storage boundary as DSH Browser. Ungrouped sessions stay private.
  const list = ctx.workspaces.list.getSnapshot()
  if (list.phase !== 'ready') throw Error('Waiting for workspace membership')
  const workspace = list.items.find((item) => item.sessionIds.includes(sessionId))
  const account = workspace ? `cwd:${workspace.path}` : `session:${sessionId}`
  // Never persist the token in tab history. Only the mounted guest needs it.
  ctx.sidebarRight.openContent(
    kind,
    { url: new URL(url).origin, account, root, generation },
    { key: workspaceTabKey(url) },
  )
}

// The sidebar owns one tab per session. The renderer owns one live page across those tabs.
export function editorPool<T>(
  create: (target: Target, adopt: (generation: string) => void) => T,
  dispose: (page: T) => void,
) {
  type Entry = { page: T; count: number; keys: Set<string> }
  const pages = new Map<string, Entry>()
  return (target: Target) => {
    const keyFor = (generation: string) =>
      JSON.stringify([target.account, target.root, workspaceTabKey(target.url), generation])
    const key = keyFor(target.generation)
    let entry = pages.get(key)
    if (!entry) {
      // A takeover rotates the server generation *after* sidebar navigation.
      // Share the mounted guest with both the original tab and subsequent opens.
      const keys = new Set([key])
      const page = create(target, (generation) => {
        const alias = keyFor(generation)
        if (!entry || pages.get(key) !== entry || pages.has(alias)) return
        keys.add(alias)
        pages.set(alias, entry)
      })
      entry = { page, count: 0, keys }
      pages.set(key, entry)
    }
    entry.count++
    let released = false
    return {
      page: entry.page,
      release() {
        if (released) return
        released = true
        if (--entry.count) return
        // React can tear down the old tab and mount its replacement in one commit.
        queueMicrotask(() => {
          if (entry.count || pages.get(key) !== entry) return
          for (const alias of entry.keys) if (pages.get(alias) === entry) pages.delete(alias)
          dispose(entry.page)
        })
      },
    }
  }
}

interface DesktopBrowser {
  acquire(account: string): Promise<{ lease: string; partition: string }>
  release(lease: string): Promise<void>
  onOpenRequested(lease: string, listener: (url: string) => void): Dispose
}

// Runs in the guest, not the DSH page. VS Code saves explicit choices in both
// localStorage and a persistent cookie; only supply a session default when absent.
export function editorLocaleScript(origin: string) {
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)} ||
        !document.getElementById('vscode-workbench-web-configuration')) return;
    const key = 'vscode.nls.locale';
    const hasLocale = () => /(?:^|;\\s*)vscode\\.nls\\.locale=[^;]+/.test(document.cookie);
    if (hasLocale()) return;
    const preferred = localStorage.getItem(key) || 'en';
    if (!/^[a-z0-9-]+$/i.test(preferred)) return;
    document.cookie = key + '=' + preferred + '; Path=/; SameSite=Lax';
    const translated = document.querySelector('script[src*="/nls/"][src$="/nls.messages.js"]');
    if (hasLocale() && Boolean(translated) !== !preferred.startsWith('en')) location.reload();
  })()`
}

// Track only our own mounted pages. No document-wide observer, and no timer
// is needed to discover a page after a tab opens or the last one closes.
export function editorGuests() {
  const changes = new EventTarget()
  const pages = new Map<string, { origin: string; view?: Webview }>()
  return {
    changes,
    get(root: string, origin?: string) {
      const page = pages.get(root)
      return page?.origin === origin ? page : undefined
    },
    mount(root: string, origin: string, view?: Webview) {
      const page = { origin, view }
      pages.set(root, page)
      changes.dispatchEvent(new Event('change'))
      return () => {
        if (pages.get(root) !== page) return
        pages.delete(root)
        changes.dispatchEvent(new Event('change'))
      }
    },
  }
}

function mountPage(
  host: HTMLElement,
  target: Target,
  ctx: Context,
  t: Translate,
  api: WorkspaceApi,
  guests: ReturnType<typeof editorGuests>,
  onFailure: Dispose,
  memory?: FolderMemory,
) {
  const url = new URL(target.url)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port)
    throw Error('Invalid VS Code server')
  const desktop = (window as Window & { dshDesktop?: { browser?: DesktopBrowser } }).dshDesktop?.browser
  const style = 'width:100%;height:100%;border:0;display:flex'
  if (!desktop) {
    const frame = document.createElement('iframe')
    frame.style.cssText = style
    frame.title = 'VS Code'
    frame.sandbox.add(
      'allow-scripts',
      'allow-forms',
      'allow-same-origin',
      'allow-popups',
      'allow-popups-to-escape-sandbox',
    )
    frame.referrerPolicy = 'no-referrer'
    frame.src = url.href
    host.append(frame)
    const detach = guests.mount(target.root, url.origin)
    return () => {
      detach()
      frame.remove()
    }
  }
  const lifetime = new AbortController()
  const { signal } = lifetime
  const fail = () => {
    if (signal.aborted) return
    onFailure()
    host.textContent = t('unavailable')
  }
  void desktop
    .acquire(target.account)
    .then(({ lease, partition }) => {
      const release = () =>
        void desktop.release(lease).catch(() => console.warn('VS Code guest release failed'))
      if (signal.aborted) return release()
      signal.addEventListener('abort', release, { once: true })
      const guest = document.createElement('webview') as Webview & {
        loadURL(url: string, options: { extraHeaders: string }): Promise<void>
      }
      guest.style.cssText = style
      guest.dataset.sidebarBrowserFrame = 'webview'
      guest.dataset.vscodeOrigin = url.origin
      guest.setAttribute('aria-label', 'VS Code')
      guest.setAttribute('name', lease)
      guest.setAttribute('partition', partition)
      guest.setAttribute('allowpopups', '')
      guest.setAttribute('src', 'about:blank#' + lease)
      const stop = desktop.onOpenRequested(lease, (url) => {
        if (!host.hidden) ctx.sidebarRight.openTab('browser', { params: { url } })
      })
      signal.addEventListener('abort', stop, { once: true })
      const folders =
        memory && memory.folder === url.searchParams.get('folder')
          ? folderSession(guest, url.origin, memory, signal, (trusted, parentTrusted) =>
              api.remember(target.root, target.account, memory.generation, trusted, parentTrusted),
            )
          : undefined
      // loadURL headers only cover initial navigation. Reload uses VS Code's locale cookie.
      guest.addEventListener(
        'dom-ready',
        async () => {
          if (folders && (memory?.trusted || memory?.parentTrusted)) {
            // Enter the correct origin on a script-free endpoint before the workbench reads trust.
            guest.style.visibility = 'hidden'
            try {
              await guest.loadURL(url.origin + '/version', { extraHeaders: '' })
              if (!signal.aborted) await folders.seed()
            } catch {
              if (!signal.aborted) console.warn('VS Code folder choice restore unavailable')
            }
            if (signal.aborted) return
          }
          guest.addEventListener(
            'dom-ready',
            () => {
              guest.style.visibility = ''
              folders?.watch()
              void guest.executeJavaScript(editorLocaleScript(url.origin)).catch(() => {
                if (!signal.aborted) console.warn('VS Code display language unavailable')
              })
            },
            { signal },
          )
          void guest.loadURL(url.href, { extraHeaders: 'Accept-Language: en\r\n' }).catch(fail)
        },
        { once: true, signal },
      )
      host.append(guest)
      signal.addEventListener('abort', guests.mount(target.root, url.origin, guest), { once: true })
    })
    .catch(fail)
  return () => {
    lifetime.abort()
    host.replaceChildren()
  }
}

export function editorPages(
  ctx: Context,
  t: Translate,
  guests: ReturnType<typeof editorGuests>,
  layer: HTMLElement,
) {
  const owners = new Map<string, Dispose>()
  const attaching = new Set<Dispose>()
  const acquire = editorPool(
    (target, adopt) => {
      const host = document.createElement('div')
      host.hidden = true
      host.style.cssText = 'position:fixed;left:0;top:0;pointer-events:auto;overflow:hidden'
      layer.append(host)
      let cleanup: Dispose | undefined
      const dispose = () => {
        attaching.delete(dispose)
        if (owners.get(target.root) === dispose) owners.delete(target.root)
        cleanup?.()
        cleanup = undefined
        host.replaceChildren()
      }
      return {
        host,
        mount() {
          if (cleanup) return
          const session = ctx.sidebarRight.mounted.getSnapshot()
          if (!session || !target.root) {
            host.textContent = t('unavailable')
            return
          }
          // A stale tab can still be visible. It is not the owner until the Host
          // has verified its root, origin and server generation under the lock.
          attaching.add(dispose)
          const controller = new AbortController()
          const { signal } = controller
          cleanup = () => controller.abort()
          host.textContent = t('opening')
          const api = workspaceApi(ctx.connection.rpc, session, signal)
          void api
            .attach(target.root, target.url, target.account, target.generation)
            .then(({ url, memory, generation, autoStop }) => {
              if (autoStop && generation) {
                const release = () =>
                  void workspaceApi(ctx.connection.rpc, session, AbortSignal.timeout(5000))
                    .release(target.root, target.account, generation)
                    .catch(() => {})
                if (signal.aborted) return release()
                signal.addEventListener('abort', release, { once: true })
              }
              if (signal.aborted) return
              attaching.delete(dispose)
              owners.get(target.root)?.()
              owners.set(target.root, dispose)
              if (generation) adopt(generation)
              host.replaceChildren()
              // Closing the guest must not cancel a trust change already being saved.
              const decisions = workspaceApi(ctx.connection.rpc, session, new AbortController().signal)
              const unmount = mountPage(
                host,
                { ...target, url },
                ctx,
                t,
                decisions,
                guests,
                dispose,
                memory,
              )
              cleanup = () => {
                controller.abort()
                unmount()
              }
            })
            .catch(() => {
              if (signal.aborted) return
              dispose()
              host.textContent = t('unavailable')
            })
        },
        dispose,
      }
    },
    ({ host, dispose }) => {
      dispose()
      host.remove()
    },
  )
  ctx.effect(
    () => () => {
      for (const dispose of attaching) dispose()
      for (const dispose of owners.values()) dispose()
      layer.remove()
    },
    'VS Code guest lifetime',
  )
  return acquire
}

export function installEditors(react: ReactApi, ctx: Context, t: Translate) {
  const guests = editorGuests()
  // Reparenting an Electron webview destroys its guest. Keep it in a stable root slot,
  // using only the foreground tab as its layout anchor.
  const layer = document.createElement('div')
  const acquire = editorPages(ctx, t, guests, layer)
  function Layer() {
    const ref = react.useRef<HTMLDivElement | null>(null)
    react.useLayoutEffect(() => {
      ref.current?.append(layer)
      return () => layer.remove()
    }, [])
    return react.createElement('div', { ref, style: { pointerEvents: 'none' } })
  }
  function Editor({ useTabInfo }: TabProps) {
    const { tab } = useTabInfo()
    const target = tab.navigation.params
    const ref = react.useRef<HTMLDivElement | null>(null)
    const page = react.useRef<ReturnType<typeof acquire>['page'] | null>(null)
    react.useLayoutEffect(() => {
      if (!target) return
      const handle = acquire(target)
      page.current = handle.page
      return () => {
        page.current = null
        handle.release()
      }
    }, [target?.account, target?.root, target?.url, target?.generation])
    react.useLayoutEffect(() => {
      const editor = page.current
      const anchor = ref.current
      if (!tab.visible || !editor || !anchor) return
      return followAnchor(anchor, editor.host, editor.mount)
    }, [tab.visible, target?.account, target?.root, target?.url, target?.generation])
    return react.createElement('div', { ref, style: { width: '100%', height: '100%' } })
  }
  ctx.effect(
    () => ctx.sidebarRightTabs.register({ id, kind, keepMounted: true, title: () => 'VS Code' }),
    'VS Code workspace tab',
  )
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id }, Layer))
  ctx.slots.inject('sidebar.right.pane.tab', () =>
    ctx.slots.register({ name: 'sidebar.right.pane.tab', key: id }, Editor),
  )
  return guests
}
