import { workspaceApi, type State } from './api.ts'
import { installEditors, openEditor } from './editors.ts'
import { installDrop } from './drag.ts'
import { installCitations, type ChatProps, type Citation } from './citations.ts'
import { installShortcuts } from './recovery.ts'
import { referenceSource } from './references.ts'
import { selectionReceiver } from './selections.ts'
import { installSettings, settingsMessages } from './settings.ts'
import { composer, type Context, type Dispose, type ReactApi, type Translate } from './types.ts'

const messages = {
  zh: {
    ...settingsMessages.zh,
    title: '在右侧栏打开 VS Code。目录设置：插件 → VS Code 工作区',
    opening: '正在打开…',
    notStarted: 'VS Code Web 尚未启动，请点击重试。',
    added: '已追加到草稿',
    unavailable: 'VS Code Web 暂时不可用，请重试。',
    citationFailed: '无法跳转，请检查工作区、文件、行号和 VS Code 连接。',
    dropHint: '松开以引用文件',
    dropFailed: '未能添加工作区文件，请检查文件路径和当前草稿。',
  },
  en: {
    ...settingsMessages.en,
    title: 'Open VS Code in the right sidebar. Configure folders under Plugins → VS Code workspace.',
    opening: 'Opening…',
    notStarted: 'VS Code Web has not started yet. Click to retry.',
    added: 'Added to draft',
    unavailable: 'VS Code Web is unavailable. Please retry.',
    citationFailed: 'Check the workspace, file, line and VS Code connection.',
    dropHint: 'Drop to reference files',
    dropFailed: 'Could not add references. Check the workspace paths and draft.',
  },
}

const buttonCss = `
  .dsh-vscode-open {
    display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    box-sizing: border-box; height: 26px; padding: 0 7px; border-radius: 7px;
    border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
    font: inherit; font-size: 12px; font-weight: 500; line-height: 1; white-space: nowrap;
    cursor: pointer;
  }
  .dsh-vscode-open:hover:not(:disabled), .dsh-vscode-open:focus-visible {
    background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
  }
  .dsh-vscode-open:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
  .dsh-vscode-open:active:not(:disabled) { background: var(--dsw-alias-border-l1); }
  .dsh-vscode-open:disabled { cursor: progress; opacity: .65; }
`

export function control(
  react: ReactApi,
  ctx: Context,
  t: Translate,
  updates: EventTarget,
  guests: ReturnType<typeof installEditors>,
) {
  const receive = selectionReceiver()
  const h = react.createElement
  return function WorkspaceControl({ sessionId, useChat }: ChatProps) {
    const nodes = useChat((snapshot) => snapshot.nodes)
    const store = react.useRef(nodes)
    react.useLayoutEffect(() => {
      store.current = nodes
    }, [nodes])
    const [status, setStatus] = react.useState('')
    const [dragging, setDragging] = react.useState(false)
    const open = react.useRef<(() => Promise<void>) | null>(null)

    react.useEffect(() => {
      const controller = new AbortController()
      const api = workspaceApi(ctx.connection.rpc, sessionId, controller.signal)
      const mounted = ctx.sidebarRight.mounted
      const active = () => !controller.signal.aborted && mounted.getSnapshot() === sessionId
      let state: State | undefined
      let refreshAt = 0
      let timer: number
      let feedback: number
      let drop: { dispose: Dispose; current: () => boolean } | undefined
      let busy = false
      let opening = false
      let revision = 0
      const report = (key: string) => {
        window.clearTimeout(feedback)
        setStatus(key)
        if (key && key !== 'opening') feedback = window.setTimeout(() => setStatus(''), 4500)
      }
      const stopDrop = () => {
        drop?.dispose()
        drop = undefined
      }
      const reset = () => {
        revision++
        state = undefined
        refreshAt = 0
        stopDrop()
      }
      const schedule = (delay: number) => {
        window.clearTimeout(timer)
        if (active() && !document.hidden) timer = window.setTimeout(poll, delay)
      }
      async function poll() {
        if (busy || opening || !active() || document.hidden) return
        busy = true
        if (drop && !drop.current()) reset()
        const request = revision
        let delay: number | undefined
        try {
          const target = composer(ctx, sessionId)
          if (!target) {
            delay = 1500
            return
          }
          const current = () => active() && request === revision && target.current()
          if (!state || Date.now() >= refreshAt) {
            const next = await api.state()
            if (!current() || opening || Date.now() < refreshAt) {
              delay = 1500
              return
            }
            if (
              !next.running ||
              next.origin !== state?.origin ||
              next.root !== state?.root ||
              next.generation !== state?.generation ||
              next.drop === false
            )
              stopDrop()
            state = next
            refreshAt = Date.now() + (next.running ? 30_000 : 4000)
          }
          // One state read supplies link settings even without a server. Only
          // a local editor can produce selections or start a drag in this window.
          const page = guests.get(state.root, state.origin)
          if (!state.running || !page || document.hidden) return
          if (state.drop !== false && !drop) {
            const dispose = installDrop(
              page.origin,
              state.root,
              page.view,
              api,
              target.input,
              current,
              setDragging,
              t('dropFailed'),
            )
            drop = { current, dispose }
          }
          await receive(api, state.root, target.input, current, () => report('added'))
          delay = 500
        } catch {
          // Back off on a stopped server or lost connection. Don't throw from a timer.
          if (request === revision) {
            stopDrop()
            state = undefined
            refreshAt = 0
            delay = 4000
          }
        } finally {
          busy = false
          if (request !== revision) schedule(0)
          else if (delay !== undefined) schedule(delay)
        }
      }
      async function show(citation?: Citation) {
        const target = composer(ctx, sessionId)
        if (!active()) return
        if (!target) return report('unavailable')
        if (opening) return
        const current = () => active() && target.current()
        opening = true
        report('opening')
        try {
          const response = citation ? await api.url(citation) : await api.open()
          const { root, url, links, drop: allowDrop, generation } = response
          if (!current()) return
          const origin = url ? new URL(url).origin : undefined
          if (!url || origin !== state?.origin || root !== state?.root || allowDrop === false) reset()
          state = { root, links, drop: allowDrop, generation, running: !!url, origin }
          refreshAt = Date.now() + (url ? 30_000 : 4000)
          if (!url) return report('notStarted')
          openEditor(ctx, sessionId, url, root, generation ?? state?.generation ?? '')
          if (citation && current()) await api.citation(root, citation)
          if (current()) report('')
        } catch (error) {
          if (current()) {
            report(citation ? '' : 'unavailable')
            target.input.notify(
              'error',
              t(citation ? 'citationFailed' : 'openFailed') +
                (error instanceof Error ? ' ' + error.message : ''),
            )
          }
        } finally {
          opening = false
          schedule(0)
          if (active() && !current()) report('')
        }
      }
      open.current = show
      const stopLinks = installCitations(
        {
          get: (key) =>
            active() && state && state.links !== false ? store.current.get(key) : undefined,
        },
        () => state?.root,
        (target) => void show(target),
      )
      const refresh = () => {
        reset()
        schedule(0)
      }
      const options = { signal: controller.signal }
      updates.addEventListener('change', refresh, options)
      guests.changes.addEventListener('change', refresh, options)
      document.addEventListener('visibilitychange', refresh, options)
      const unsubscribe = mounted.subscribe(() => {
        reset()
        report('')
        schedule(0)
      })
      report('')
      schedule(0)
      return () => {
        controller.abort()
        stopLinks()
        open.current = null
        unsubscribe()
        reset()
        window.clearTimeout(timer)
        window.clearTimeout(feedback)
      }
    }, [sessionId])

    return h(
      'span',
      { style: { display: 'inline-flex', alignItems: 'center' } },
      h('style', {}, buttonCss),
      h(
        'button',
        {
          type: 'button',
          className: 'dsh-vscode-open',
          onClick: () => void open.current?.(),
          title: t('title'),
          'aria-label': t('title'),
          'aria-busy': status === 'opening',
          disabled: status === 'opening',
        },
        h(
          'svg',
          {
            width: 14,
            height: 14,
            viewBox: '0 0 16 16',
            fill: 'none',
            'aria-hidden': true,
            stroke: 'var(--dsw-alias-brand-primary)',
            strokeWidth: 1.6,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          },
          h('path', { d: 'M4.5 4.5 1 8l3.5 3.5m7-7L15 8l-3.5 3.5M9.5 2.5l-3 11' }),
        ),
        'VS Code',
      ),
      h(
        'span',
        {
          role: 'status',
          style: {
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: 12,
            maxWidth: 220,
            marginInlineStart: dragging || status ? 6 : 0,
          },
        },
        dragging || status ? t(dragging ? 'dropHint' : status) : '',
      ),
    )
  }
}

interface Loader {
  load(module: {
    id: string
    factory(require: (name: 'react') => ReactApi): { inject: string[]; apply(ctx: Context): void }
  }): void
}
const loader = (window as Window & typeof globalThis & { __ModuleLoader__: Loader }).__ModuleLoader__
loader.load({
  id: '@local/dsh-vscode-workspace',
  factory(require) {
    const react = require('react')
    return {
      inject: [
        'slots',
        'sidebarRight',
        'sidebarRightTabs',
        'workspaces',
        'sessions',
        'locale',
        'connection',
      ],
      apply(ctx) {
        const namespace = 'dshVscodeWorkspace'
        ctx.effect(() => ctx.locale.register(namespace, messages), 'VS Code locale')
        const guests = installEditors(react, ctx, ctx.locale.bind(namespace))
        ctx.inject(['shortcuts'], (scope) =>
          scope.effect(() => installShortcuts(scope.shortcuts), 'VS Code shortcuts'),
        )
        ctx.inject(['inputTriggers'], (scope) =>
          scope.effect(
            () => scope.inputTriggers.registerSource(referenceSource),
            'VS Code reference codec',
          ),
        )
        const updates = new EventTarget()
        installSettings(react, ctx, ctx.locale.bind(namespace), updates)
        const view = control(react, ctx, ctx.locale.bind(namespace), updates, guests)
        const name = 'conversation.input.left'
        ctx.slots.inject(name, () =>
          ctx.slots.register({ name, id: 'dsh-vscode-workspace', order: 8 }, view),
        )
      },
    }
  },
})
