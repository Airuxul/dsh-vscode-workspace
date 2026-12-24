import { defaults, directoryModes, type Settings, type SettingsView } from '../shared/settings.ts'
import { settingsApi } from './api.ts'
import type { Context, ReactApi, Translate } from './types.ts'

export const settingsMessages = {
  zh: {
    openFailed: '请检查「插件 → VS Code 工作区」中的目录和服务状态。',
    heading: '工作区设置',
    workspace: 'DSH 工作区',
    empty: '请先在 DSH 添加一个本地工作区。',
    folder: '打开目录',
    root: '工作区根目录',
    custom: '指定子目录',
    auto: '兼容旧版 · 优先识别 Unity Client',
    subfolder: '相对路径',
    example: '例如 apps/web 或 Client',
    destination: 'VS Code 将打开',
    preset: '扩展预设',
    detect: '自动识别',
    review: '轻量阅读',
    shared: '同一目录共用扩展预设。首次打开时会安装缺少的扩展。',
    none: '不额外安装扩展',
    links: '在 VS Code 中打开聊天里的代码链接',
    drop: '允许从 VS Code 拖放文件到草稿',
    reset: '恢复默认值',
    discard: '放弃修改',
    save: '保存设置',
    saved: '设置已保存。',
    moving: '切换前请保存并关闭旧标签。保存设置后，旧标签不再同步草稿和代码跳转，旧服务不会自动停止。',
    moved: '已保存。再次点击 VS Code 打开新目录。',
    recover: '此目录改用自动识别',
    dirty: '请保存或放弃修改后再切换工作区。',
    loading: '正在读取…',
    checking: '正在检查目录…',
    saving: '正在保存…',
    running: '服务运行中',
    stopped: '服务已停止',
    stopRequired: '切换预设前，请先保存文件、关闭该项目的编辑器标签，再停止服务。',
    stop: '停止服务',
    confirm: '确认停止',
    cancel: '取消',
    stopping: '正在停止…',
    warning: '这会中断此目录所有会话的终端、调试和语言服务。请确认工作已保存。',
    retry: '重新读取',
    settingsChanged: '设置已在别处更改，请重新读取。',
    invalidDirectory: '请填写工作区内已存在的子目录。不能使用绝对路径、上级目录或指向工作区外的链接。',
    invalidPreset: '无法加载预设，请检查本机预设配置或恢复默认值。',
    failed: '操作失败，请检查工作区和连接后重试。',
  },
  en: {
    openFailed: 'Check the folder and server under Plugins → VS Code Workspace. ',
    heading: 'Workspace settings',
    workspace: 'DSH workspace',
    empty: 'Add a local workspace in DSH first.',
    folder: 'Open folder',
    root: 'Workspace root',
    custom: 'Specific subfolder',
    auto: 'Legacy · prefer a Unity Client folder',
    subfolder: 'Relative path',
    example: 'For example, apps/web or Client',
    destination: 'VS Code will open',
    preset: 'Extension preset',
    detect: 'Detect automatically',
    review: 'Lightweight review',
    shared:
      'Sessions opening the same folder share its preset. Missing extensions install on first launch.',
    none: 'No additional extensions',
    links: 'Open code links from chat in VS Code',
    drop: 'Allow file drops from VS Code into drafts',
    reset: 'Restore defaults',
    discard: 'Discard',
    save: 'Save settings',
    saved: 'Settings saved.',
    moving:
      'Save and close old tabs before switching. They will no longer sync drafts or code links. The previous server stays running.',
    moved: 'Saved. Click VS Code again to open the new folder.',
    recover: 'Detect preset for this folder',
    dirty: 'Save or discard your changes before switching workspaces.',
    loading: 'Loading…',
    checking: 'Checking folder…',
    saving: 'Saving…',
    running: 'Server running',
    stopped: 'Server stopped',
    stopRequired:
      'Save your files, close the editor tabs for this project and stop its server before switching presets.',
    stop: 'Stop server',
    confirm: 'Confirm stop',
    cancel: 'Cancel',
    stopping: 'Stopping…',
    warning:
      'This interrupts terminals, debugging and language services for every session using this folder. Save your work first.',
    retry: 'Reload',
    settingsChanged: 'Settings changed elsewhere. Reload before saving.',
    invalidDirectory:
      'Enter an existing relative subfolder. Absolute paths, parent traversal and links outside the workspace are not allowed.',
    invalidPreset: 'Cannot load this preset. Check local preset definitions or restore defaults.',
    failed: 'Operation failed. Check the workspace and connection and try again.',
  },
}

const style = `
.dsh-vsc-panel { display:grid; gap:14px; margin-block:16px; font-size:13px; line-height:1.5;
  color:var(--dsw-alias-label-primary); grid-template-columns:minmax(0,1fr); }
.dsh-vsc-panel strong { font-weight:600; font-size:15px }
.dsh-vsc-panel .fields { display:grid; gap:14px; padding:16px; border-radius:12px; border:1px solid var(--dsw-alias-border-l1); min-width:0; grid-template-columns:minmax(0,1fr) }
.dsh-vsc-panel label { display:flex; align-items:center; gap:10px; min-width:0; flex-wrap:wrap }
.dsh-vsc-panel label > span { flex:0 0 112px; font-weight:500 }
.dsh-vsc-panel :is(select,input[type=text],button) { color:inherit; font:inherit; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l2); border-radius:8px; min-height:32px; padding:5px 10px }
.dsh-vsc-panel :is(select,input[type=text]) { flex:1 1 200px; min-width:0; max-width:100%; box-sizing:border-box; text-overflow:ellipsis }
.dsh-vsc-panel :is(button,select,input[type=checkbox]) { cursor:pointer }
.dsh-vsc-panel button:hover:not(:disabled) { background:var(--dsw-alias-bg-layer-2) }
.dsh-vsc-panel :is(button,select,input):focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px }
.dsh-vsc-panel :disabled { opacity:.55; cursor:default }
.dsh-vsc-panel input[type=checkbox] { accent-color:var(--dsw-alias-brand-primary); width:16px; height:16px; margin:0 }
.dsh-vsc-panel .hint { color:var(--dsw-alias-label-secondary); font-size:12px; overflow-wrap:anywhere }
.dsh-vsc-panel .preview { background:var(--dsw-alias-bg-layer-2); border-radius:8px; padding:10px 12px; display:grid; gap:4px; overflow-wrap:anywhere }
.dsh-vsc-panel .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap }
.dsh-vsc-panel .push { margin-inline-start:auto }
.dsh-vsc-panel .primary { color:var(--dsw-alias-brand-primary); border-color:currentColor; font-weight:600 }
.dsh-vsc-panel .warning { color:var(--dsw-alias-state-warn-primary) }
.dsh-vsc-panel .error { color:var(--dsw-alias-state-error-primary); overflow-wrap:anywhere }
.dsh-vsc-panel .success { color:var(--dsw-alias-state-success-primary) }
.dsh-vsc-panel .divider { border-top:1px solid var(--dsw-alias-border-l1); padding-top:14px }
`

type Workspace = { workspaceId: string; path: string; title: string; sessionIds: readonly string[] }
type PageProps = {
  useWorkspaces<T>(select: (snapshot: { phase: string; items: readonly Workspace[] }) => T): T
}
type Change = { currentTarget: HTMLInputElement }

export function installSettings(react: ReactApi, ctx: Context, t: Translate, updates: EventTarget) {
  const h = react.createElement
  const label = (key: string, field: unknown) => h('label', {}, h('span', {}, t(key)), field)
  const option = (value: string, text: string) => h('option', { key: value, value }, text)
  const hint = (text: string) => h('div', { className: 'hint' }, text)
  const preset = (value: string) => {
    const names: Record<string, string> = {
      unity: 'Unity',
      web: 'Web',
      dotnet: '.NET',
      python: 'Python',
      review: t('review'),
      auto: t('detect'),
    }
    return Object.hasOwn(names, value) ? names[value] : value
  }

  function Panel({
    items,
    id,
    select,
  }: {
    items: readonly Workspace[]
    id: string
    select: (id: string) => void
  }) {
    const [view, setView] = react.useState<SettingsView | null>(null)
    const [draft, setDraft] = react.useState<Partial<Settings> | undefined>(undefined)
    const [busy, setBusy] = react.useState('loading')
    const [error, setError] = react.useState('')
    const [saved, setSaved] = react.useState('')
    const [folders, setFolders] = react.useState<string[]>([])
    const [confirm, setConfirm] = react.useState(false)
    const request = react.useRef<AbortController | null>(null)
    const initial = react.useRef<SettingsView | null>(null)
    const writing = busy === 'saving' || busy === 'stopping'
    const current = draft ?? view?.settings
    const invalid = error || (!busy && view?.error)
    const button = (key: string, click: () => void, disabled = false, className = '') =>
      h('button', { type: 'button', onClick: click, disabled, className }, t(key))

    async function run(
      action: 'loading' | 'checking' | 'saving' | 'stopping',
      next?: Partial<Settings>,
    ) {
      request.current?.abort()
      const ctrl = new AbortController()
      request.current = ctrl
      const api = settingsApi(ctx.connection.rpc, id, ctrl.signal)
      setBusy(action)
      setError('')
      setConfirm(false)
      setSaved('')
      try {
        const result =
          action === 'saving'
            ? await api.save(view!)
            : action === 'stopping'
              ? await api.stop(view!)
              : await api.preview(next)
        if (ctrl.signal.aborted) return
        if (action === 'loading' || action === 'saving') {
          if (action === 'saving') setSaved(result.root === initial.current?.root ? 'saved' : 'moved')
          initial.current = result
          setDraft(undefined)
        } else {
          if (
            initial.current?.revision !== result.revision ||
            initial.current.workspace !== result.workspace
          )
            throw Error('settingsChanged')
          if (action === 'stopping') setSaved('stopped')
          else setDraft(result.settings)
        }
        setView(result)
        if (action === 'saving' || action === 'stopping') updates.dispatchEvent(new Event('change'))
      } catch (cause) {
        if (ctrl.signal.aborted) return
        const message = cause instanceof Error ? cause.message : ''
        setError(['settingsChanged', 'stopRequired'].includes(message) ? message : 'failed')
      } finally {
        if (!ctrl.signal.aborted) setBusy('')
      }
    }
    const timer = react.useRef(0)
    react.useEffect(() => {
      void run('loading')
      return () => {
        request.current?.abort()
        window.clearTimeout(timer.current)
      }
    }, [id])
    react.useEffect(() => {
      const controller = new AbortController()
      const { signal } = controller
      const lookup = window.setTimeout(() => {
        if (current?.mode !== 'custom') return
        void settingsApi(ctx.connection.rpc, id, signal)
          .subfolders(current.directory ?? '')
          .then((items) => {
            if (!signal.aborted) setFolders(items)
          })
          .catch(() => {})
      }, 180)
      return () => {
        controller.abort()
        window.clearTimeout(lookup)
      }
    }, [id, current?.mode, current?.directory])
    function change(patch: Partial<Settings>, delay = 0) {
      window.clearTimeout(timer.current)
      request.current?.abort()
      const next = { ...current, ...patch }
      setDraft(next)
      setConfirm(false)
      setSaved('')
      setBusy('checking')
      setError('')
      timer.current = window.setTimeout(() => void run('checking', next), delay)
    }
    const reload = () => {
      window.clearTimeout(timer.current)
      void run('loading')
    }
    const toggle = (key: 'links' | 'drop') =>
      h(
        'label',
        {},
        h('input', {
          type: 'checkbox',
          checked: !!current?.[key],
          disabled: writing,
          onChange: (e: Change) => change({ [key]: e.currentTarget.checked }),
        }),
        t(key),
      )
    const preview = !busy && !invalid && view?.root && view.name
    return h(
      'div',
      { className: 'fields' },
      label(
        'workspace',
        h(
          'select',
          {
            value: id,
            disabled: !!draft || writing,
            onChange: (e: Change) => select(e.currentTarget.value),
          },
          ...items.map((item) => option(item.workspaceId, `${item.title} · ${item.path}`)),
        ),
      ),
      draft && hint(t('dirty')),
      view &&
        current &&
        busy !== 'loading' &&
        h(
          'div',
          { style: { display: 'contents' } },
          label(
            'folder',
            h(
              'select',
              {
                value: current.mode,
                disabled: writing,
                onChange: (e: Change) =>
                  change({
                    mode: e.currentTarget.value as Settings['mode'],
                    directory: '',
                    preset: undefined,
                  }),
              },
              ...directoryModes.map((mode) => option(mode, t(mode))),
            ),
          ),
          current.mode === 'custom' &&
            label(
              'subfolder',
              h('input', {
                type: 'text',
                value: current.directory,
                placeholder: t('example'),
                list: 'dsh-vsc-folders',
                'aria-describedby': 'dsh-vsc-preview',
                autoComplete: 'off',
                disabled: writing,
                spellCheck: false,
                maxLength: 4096,
                'aria-invalid': invalid === 'invalidDirectory',
                onChange: (e: Change) =>
                  change({ directory: e.currentTarget.value, preset: undefined }, 250),
              }),
            ),
          h('datalist', { id: 'dsh-vsc-folders' }, ...folders.map((dir) => option(dir, dir))),
          label(
            'preset',
            h(
              'select',
              {
                value: current.preset ?? 'auto',
                disabled: !!busy || !!invalid,
                onChange: (e: Change) => change({ preset: e.currentTarget.value }),
              },
              ...['auto', ...view.available.filter((name) => name !== 'auto')].map((name) =>
                option(name, preset(name)),
              ),
            ),
          ),
          h(
            'div',
            { className: 'preview', 'aria-live': 'polite', id: 'dsh-vsc-preview' },
            preview
              ? h(
                  'div',
                  {},
                  hint(`${t('destination')} · ${preset(view.name!)}`),
                  h('div', {}, view.root),
                  hint(view.extensions.join(' · ') || t('none')),
                )
              : busy
                ? t(busy)
                : h('span', { className: 'error' }, t(invalid || 'failed')),
          ),
          invalid === 'invalidPreset' && button('recover', () => change({ preset: 'auto' })),
          preview &&
            initial.current?.root !== view.root &&
            h('div', { className: 'warning' }, t('moving')),
          hint(t('shared')),
          preview &&
            h(
              'div',
              { className: 'row' },
              h('span', { className: 'hint' }, t(view.running ? 'running' : 'stopped')),
              view.running && !confirm && button('stop', () => setConfirm(true), false, 'push'),
            ),
          preview && view.needsStop && h('div', { className: 'warning' }, t('stopRequired')),
          confirm &&
            h(
              'div',
              { className: 'row' },
              h('span', { className: 'warning' }, t('warning')),
              button('cancel', () => setConfirm(false)),
              button('confirm', () => void run('stopping'), false, 'error'),
            ),
          h('div', { className: 'divider' }, toggle('links')),
          toggle('drop'),
          h(
            'div',
            { className: 'row' },
            button('reset', () => change(defaults), writing),
            h('span', { className: 'push' }),
            draft && button('discard', reload, writing),
            button(
              'save',
              () => void run('saving'),
              !draft || !preview || view.needsStop || confirm,
              'primary',
            ),
          ),
        ),
      busy === 'loading' && hint(t('loading')),
      error &&
        h(
          'div',
          { className: 'row' },
          !view && h('span', { role: 'alert', className: 'error' }, t(error)),
          button('retry', reload),
        ),
      saved && h('span', { className: 'success', role: 'status' }, t(saved)),
    )
  }
  function Page({ useWorkspaces }: PageProps) {
    const { items, phase } = useWorkspaces((snapshot) => snapshot)
    const [selected, select] = react.useState('')
    const session = ctx.sidebarRight.mounted.getSnapshot()
    const active =
      phase === 'ready' &&
      (items.find((item) => item.workspaceId === selected) ??
        items.find((item) => session && item.sessionIds.includes(session)) ??
        items[0])
    return h(
      'section',
      { className: 'dsh-vsc-panel' },
      h('style', {}, style),
      h('strong', {}, t('heading')),
      active
        ? h(Panel, { key: active.workspaceId, items, id: active.workspaceId, select })
        : hint(t(phase === 'ready' ? 'empty' : phase === 'loading' ? 'loading' : 'failed')),
    )
  }
  const name = 'plugins.bundle.config'
  ctx.slots.inject(name, () => ctx.slots.register({ name, key: '@local/dsh-vscode-workspace' }, Page))
}
