import { workspaceTabKey } from './api.ts'
import { followAnchor } from './placement.ts'
import type { Context, Dispose, ReactApi, Translate } from './types.ts'

const kind = 'vscode-workspace'
const id = '@local/dsh-vscode-workspace'
type Target = { account: string; url: string }
type TabProps = { useTabInfo(): { tab: { visible: boolean; navigation: { params?: Target } } } }

export function openEditor(ctx: Context, sessionId: string, url: string) {
  // Use the same storage boundary as DSH Browser. Ungrouped sessions stay private.
  const list = ctx.workspaces.list.getSnapshot()
  if (list.phase !== 'ready') throw Error('Waiting for workspace membership')
  const workspace = list.items.find((item) => item.sessionIds.includes(sessionId))
  const account = workspace ? `cwd:${workspace.path}` : `session:${sessionId}`
  ctx.sidebarRight.openContent(kind, { url, account }, { key: workspaceTabKey(url) })
}

// The sidebar owns one tab per session. The renderer owns one live page across those tabs.
export function editorPool<T>(create: (target: Target) => T, dispose: (page: T) => void) {
  const pages = new Map<string, { page: T; count: number }>()
  return (target: Target) => {
    const key = JSON.stringify([target.account, workspaceTabKey(target.url)])
    const entry = pages.get(key) ?? { page: create(target), count: 0 }
    pages.set(key, entry)
    entry.count++
    return {
      page: entry.page,
      release() {
        if (--entry.count === 0) {
          pages.delete(key)
          dispose(entry.page)
        }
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

function mountPage(host: HTMLElement, target: Target, ctx: Context, t: Translate) {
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
    return () => frame.remove()
  }
  const lifetime = new AbortController()
  const { signal } = lifetime
  const fail = () => {
    if (!signal.aborted) host.textContent = t('unavailable')
  }
  void desktop
    .acquire(target.account)
    .then(({ lease, partition }) => {
      const release = () =>
        void desktop.release(lease).catch(() => console.warn('VS Code guest release failed'))
      if (signal.aborted) return release()
      signal.addEventListener('abort', release, { once: true })
      const guest = document.createElement('webview') as HTMLElement & {
        loadURL(url: string, options: { extraHeaders: string }): Promise<void>
        executeJavaScript(script: string): Promise<unknown>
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
      // loadURL headers only cover initial navigation. Reload uses VS Code's locale cookie.
      guest.addEventListener(
        'dom-ready',
        () => {
          guest.addEventListener(
            'dom-ready',
            () => {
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
    })
    .catch(fail)
  return () => {
    lifetime.abort()
    host.replaceChildren()
  }
}

export function installEditors(react: ReactApi, ctx: Context, t: Translate) {
  // Reparenting an Electron webview destroys its guest. Keep it in a stable root slot,
  // using only the foreground tab as its layout anchor.
  const layer = document.createElement('div')
  const acquire = editorPool(
    (target) => {
      const host = document.createElement('div')
      host.hidden = true
      host.style.cssText = 'position:fixed;left:0;top:0;pointer-events:auto;overflow:hidden'
      layer.append(host)
      let cleanup: Dispose | undefined
      return {
        host,
        mount() {
          cleanup ??= mountPage(host, target, ctx, t)
        },
        dispose() {
          cleanup?.()
        },
      }
    },
    ({ host, dispose }) => {
      dispose()
      host.remove()
    },
  )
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
    }, [target?.account, target?.url])
    react.useLayoutEffect(() => {
      const editor = page.current
      const anchor = ref.current
      if (!tab.visible || !editor || !anchor) return
      return followAnchor(anchor, editor.host, editor.mount)
    }, [tab.visible, target?.account, target?.url])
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
}
