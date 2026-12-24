import { workspaceApi, type State } from './api.ts'
import { installEditors, openEditor } from './editors.ts'
import { installDrop } from './drag.ts'
import { installCitations, type ChatProps, type Citation } from './citations.ts'
import { installShortcuts } from './recovery.ts'
import { referenceSource } from './references.ts'
import { selectionReceiver } from './selections.ts'
import { composer, type Context, type Dispose, type ReactApi, type Translate } from './types.ts'

const messages = {
  zh: {
    title: '在 DSH 右侧栏打开当前项目的 VS Code Web',
    opening: '正在打开…',
    notStarted: 'VS Code Web 尚未启动，请点击重试。',
    added: '已追加到草稿',
    unavailable: 'VS Code Web 暂时不可用',
    citationFailed: '无法跳转，请检查工作区、文件、行号和 VS Code 连接。',
    dropHint: '松开以引用文件',
    dropFailed: '未能添加工作区文件，请检查文件路径和当前草稿。',
  },
  en: {
    title: 'Open VS Code Web in the right sidebar',
    opening: 'Opening…',
    notStarted: 'VS Code Web has not started yet. Click to retry.',
    added: 'Added to draft',
    unavailable: 'VS Code Web is unavailable',
    citationFailed: 'Check the workspace, file, line and VS Code connection.',
    dropHint: 'Drop to reference files',
    dropFailed: 'Could not add references. Check the workspace paths and draft.',
  },
}

function control(react: ReactApi, ctx: Context, t: Translate) {
  const receive = selectionReceiver()
  const h = react.createElement
  return function WorkspaceControl({ sessionId, useChat }: ChatProps) {
    const nodes = useChat(snapshot => snapshot.nodes)
    const store = react.useRef(nodes)
    react.useLayoutEffect(() => { store.current = nodes }, [nodes])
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
      const report = (key: string) => {
        window.clearTimeout(feedback)
        setStatus(key)
        if (key && key !== 'opening') feedback = window.setTimeout(() => setStatus(''), 4500)
      }
      const reset = () => {
        state = undefined
        refreshAt = 0
        drop?.dispose()
        drop = undefined
      }
      const schedule = (delay: number) => {
        window.clearTimeout(timer)
        if (active()) timer = window.setTimeout(poll, delay)
      }
      async function poll() {
        if (busy || opening || !active()) return
        busy = true
        let delay = 4000
        try {
          if (drop && !drop.current()) reset()
          const target = composer(ctx, sessionId)
          if (!target || document.hidden) {
            delay = 1500
            return
          }
          const current = () => active() && target.current()
          if (!state || Date.now() >= refreshAt) {
            const next = await api.state()
            if (!current() || opening || Date.now() < refreshAt) return
            if (!next.running || next.origin !== state?.origin || next.root !== state?.root) reset()
            state = next
            refreshAt = Date.now() + (next.running ? 30_000 : 4000)
          }
          if (!state.running) return
          if (state.origin && !drop) {
            const dispose = installDrop(
              state.origin,
              state.root,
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
          reset()
          delay = 1500
        } finally {
          busy = false
          schedule(delay)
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
          const { root, url } = citation ? await api.url(citation) : await api.open()
          if (!current()) return
          const origin = url ? new URL(url).origin : undefined
          if (!url || origin !== state?.origin || root !== state?.root) reset()
          state = { root, running: !!url, origin }
          refreshAt = Date.now() + (url ? 30_000 : 4000)
          if (!url) return report('notStarted')
          openEditor(ctx, sessionId, url)
          if (citation && current()) await api.citation(root, citation)
          if (current()) report('')
        } catch (error) {
          if (current()) {
            report(citation ? '' : 'unavailable')
            if (citation) target.input.notify('error', t('citationFailed') + (error instanceof Error ? ' ' + error.message : ''))
          }
        } finally {
          opening = false
          schedule(0)
          if (active() && !current()) report('')
        }
      }
      open.current = show
      const stopLinks = installCitations({ get: key => active() ? store.current.get(key) : undefined },
        () => state?.root, target => void show(target))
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
      { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
      h(
        'button',
        {
          type: 'button',
          onClick: () => void open.current?.(),
          title: t('title'),
          disabled: status === 'opening',
          style: {
            color: 'var(--dsw-alias-label-primary)',
            background: 'transparent',
            cursor: 'pointer',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: 8,
            padding: '5px 9px',
            font: 'inherit',
          },
        },
        'VS Code',
      ),
      dragging || status
        ? h(
            'span',
            {
              role: 'status',
              style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, maxWidth: 220 },
            },
            t(dragging ? 'dropHint' : status),
          )
        : null,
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
      inject: ['slots', 'sidebarRight', 'sidebarRightTabs', 'workspaces', 'sessions', 'locale', 'connection'],
      apply(ctx) {
        const namespace = 'dshVscodeWorkspace'
        ctx.effect(() => ctx.locale.register(namespace, messages), 'VS Code locale')
        installEditors(react, ctx, ctx.locale.bind(namespace))
        ctx.inject(['shortcuts'], (scope) =>
          scope.effect(() => installShortcuts(scope.shortcuts), 'VS Code shortcuts'),
        )
        ctx.inject(['inputTriggers'], (scope) =>
          scope.effect(
            () => scope.inputTriggers.registerSource(referenceSource),
            'VS Code reference codec',
          ),
        )
        const view = control(react, ctx, ctx.locale.bind(namespace))
        const name = 'conversation.input.left'
        ctx.slots.inject(name, () =>
          ctx.slots.register({ name, id: 'dsh-vscode-workspace', order: 8 }, view),
        )
      },
    }
  },
})
