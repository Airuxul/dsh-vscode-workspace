import { workspaceEntry } from '../shared/paths.ts'
import { citationCommand } from './citation.ts'
import { actions, type ToolArgs } from './commands.ts'
import { sendCommand } from './ipc.ts'
import { acknowledge, pending } from './selections.ts'
import { instance, ServerManager } from './server/index.ts'
import { releaseLater } from './server/process.ts'
import { workspaceRoot } from './server/paths.ts'
import { workspaceSettings } from './settings.ts'
import { directoryModes, type SettingsView } from '../shared/settings.ts'
import { withFolderMemory } from './server/folders.ts'
import { serverPlatform } from './server/platform.ts'
import { execute, exclusive } from './workspace.ts'

export const inject = [
  'connection',
  'webServer',
  'sessions',
  'workingDirectory',
  'tools',
  'workspaceRegistry',
]
import { rpcChannel } from '../shared/protocol.ts'
type Dispose = () => void | Promise<void>
type RpcHandler = (
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
  peer: { principal: { kind: string } },
) => Promise<unknown>
interface Host {
  effect(setup: () => Dispose, label: string): void
  connection: {
    rpc: { handle(channel: string, handler: RpcHandler): Dispose }
  }
  sessions: { get(id: string): object | undefined }
  workingDirectory: { get(session: object): string }
  workspaceRegistry?: { get(id: string): { path: string } | undefined }
  tools: { register(tool: object): Dispose }
}

export function inspectFiles(root: string, paths: unknown, strategy = serverPlatform()) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 32)
    throw Error('Drop 1–32 workspace entries.')
  const files = new Map<string, ReturnType<typeof workspaceEntry>>()
  for (const value of paths) {
    const entry = workspaceEntry(root, value)
    files.set(strategy.identity(entry.absolute), entry)
  }
  return { root, files: [...files.values()] }
}

async function dispatch(ctx: Host, operation: string, payload: unknown, signal: AbortSignal) {
  if (!payload || typeof payload !== 'object') throw Error('Invalid request.')
  const body = payload as Record<string, unknown>
  if (['settings', 'settings-save', 'settings-stop', 'settings-folders'].includes(operation)) {
    const item = typeof body.workspaceId === 'string' && ctx.workspaceRegistry?.get(body.workspaceId)
    if (!item) throw Error('Workspace no longer available.')
    const store = workspaceSettings(item.path)
    if (operation === 'settings-folders') return store.subfolders(body.prefix)
    if (operation === 'settings') return store.preview(body.draft)
    const expected = body.expected as Partial<SettingsView>
    if (!expected || typeof expected !== 'object') throw Error('settingsChanged')
    return operation === 'settings-save'
      ? store.save(body.draft, expected, signal)
      : store.stop(body.draft, expected, signal)
  }
  const id = body.sessionId
  if (typeof id !== 'string' || !id || id.length > 200) throw Error('Invalid session.')
  const session = ctx.sessions.get(id)
  if (!session) throw Error('Session no longer available.')
  const cwd = ctx.workingDirectory.get(session)
  // An old tab may revoke trust after the session switches mappings. Constrain the
  // target to this cwd and require its original account + live server generation.
  if (operation === 'remember-folders' || operation === 'release') {
    const { expectedRoot, account } = body
    if (
      typeof expectedRoot !== 'string' ||
      typeof account !== 'string' ||
      !account ||
      account.length > 4096
    )
      throw Error('Invalid folder state.')
    const base = workspaceRoot(cwd)
    if (expectedRoot !== base && workspaceEntry(base, expectedRoot).absolute !== expectedRoot)
      throw Error('Workspace changed.')
    const previous = instance(expectedRoot)
    if (operation === 'release') {
      const generation = body.generation
      if (typeof generation !== 'string' || !/^[a-f0-9]{32}$/.test(generation))
        throw Error('Invalid generation.')
      // Leave a short remount window. A takeover changes generation before
      // this timer is allowed to acquire the project lock.
      const state = await new ServerManager(previous).status()
      if (state.generation === generation) releaseLater(previous, generation)
      return {}
    }
    return withFolderMemory(previous, account, async (store) => {
      await store.save(body)
      return {}
    })
  }
  const settings = await workspaceSettings(cwd).resolve()
  const { root } = settings
  const workspace = instance(root)
  const server = new ServerManager(workspace)
  switch (operation) {
    case 'state': {
      const { running, origin, generation } = await server.status()
      return { running, origin, generation, ...settings }
    }
    case 'url':
      return { root, url: await server.url() }
    case 'attach': {
      const { origin, expectedRoot, account } = body
      if (expectedRoot !== root) throw Error('Workspace changed.')
      if (account !== undefined && (typeof account !== 'string' || !account || account.length > 4096))
        throw Error('Invalid workspace account.')
      return exclusive(workspace.dir, async () => {
        signal.throwIfAborted()
        if (typeof origin !== 'string') throw Error('Workspace changed.')
        const attached = await server.attach(origin, body.generation)
        try {
          const memory = account
            ? await withFolderMemory(workspace, account, (store) => store.read())
            : undefined
          signal.throwIfAborted()
          return { ...attached, memory }
        } catch (error) {
          if (attached.autoStop && attached.generation) releaseLater(workspace, attached.generation)
          throw error
        }
      })
    }
    case 'open':
      return exclusive(workspace.dir, async () => {
        signal.throwIfAborted()
        if (!(await server.status()).origin) await server.start(false, true)
        const url = await server.url()
        if (!url) throw Error('VS Code Web is still starting. Try opening it again shortly.')
        return { ...settings, url, generation: (await server.status()).generation }
      })
    case 'citation-url':
      if (!settings.links) throw Error('Code links are disabled for this workspace.')
      citationCommand(root, { root, ...body })
      return { ...settings, url: await server.url(), generation: (await server.status()).generation }
    case 'pending':
      return { packet: pending(workspace, id) }
    case 'ack':
      return acknowledge(workspace, id, body)
    case 'workspace-files':
      if (!settings.drop) throw Error('File drop is disabled for this workspace.')
      return inspectFiles(root, body.paths, workspace.strategy)
    case 'citation': {
      if (!settings.links) throw Error('Code links are disabled for this workspace.')
      const command = citationCommand(root, body)
      if (!(await server.status()).origin) throw Error('Start the VS Code workspace first.')
      // On first click the editor may still be loading its extension host.
      return sendCommand(workspace, command, signal, 45_000)
    }
    default:
      throw Error('Unknown workspace operation.')
  }
}

const position = { type: 'integer', minimum: 1 }
const file = { type: 'string', description: 'Project-relative file path.' }
const parameters = {
  type: 'object',
  required: ['action'],
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: actions },
    root: {
      type: 'string',
      description:
        'Absolute DSH workspace directory. Defaults to the current session. Uses its VS Code folder mapping.',
    },
    acceptLicense: {
      type: 'boolean',
      description: 'Only true after the user explicitly accepts the Microsoft VS Code Server license.',
    },
    file,
    other: file,
    line: position,
    column: position,
    query: { type: 'string', description: 'Literal search text.' },
    choice: { type: 'string', description: 'Profile name or auto. Omit to inspect.' },
    settings: {
      type: 'object',
      additionalProperties: false,
      description:
        'For action settings: omit to inspect, or supply changes. The preset is shared per target folder. Stop that server before changing it.',
      properties: {
        mode: {
          type: 'string',
          enum: directoryModes,
          description: 'root (default), custom subfolder, or legacy auto (Unity Client).',
        },
        directory: { type: 'string', description: 'Existing relative subfolder for custom mode.' },
        preset: {
          type: 'string',
          description: 'auto, review, dotnet, unity, python, web, or a configured preset.',
        },
        links: { type: 'boolean', description: 'Open chat code links in VS Code.' },
        drop: { type: 'boolean', description: 'Accept Explorer file drops into the draft.' },
      },
    },
    items: {
      type: 'array',
      minItems: 1,
      maxItems: 30,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file', 'line'],
        properties: { file, line: position },
      },
    },
  },
}

export function apply(ctx: Host) {
  ctx.effect(
    () =>
      ctx.connection.rpc.handle(rpcChannel, async (endpoint, payload, signal, peer) => {
        try {
          if (peer?.principal.kind !== 'owner') throw Error('Workspace access requires an owner.')
          signal.throwIfAborted()
          return { ok: true, value: await dispatch(ctx, endpoint, payload, signal) }
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'workspace/error',
              message: error instanceof Error ? error.message : 'Workspace operation failed.',
              details: {},
            },
          }
        }
      }),
    'VS Code workspace owner RPC',
  )
  ctx.effect(
    () =>
      ctx.tools.register({
        name: 'dsh_vscode_workspace',
        description:
          'Manage a local VS Code Web workspace. For code citations use inline Markdown links like [Foo.cs:12](<C:/project/Foo.cs#L12>) or [Foo.cs:12–20](<C:/project/Foo.cs#L12-L20>) with real absolute workspace paths and one-based lines. Do not call open or locations just to cite code; the user clicks to navigate.',
        parameters,
        output: {
          schema: {
            type: 'object',
            properties: {
              status: { type: 'string' },
              root: { type: 'string' },
              message: { type: 'string' },
            },
          },
          render: (_: unknown, value: { message: string }) => [{ type: 'text', text: value.message }],
        },
        timeoutMs: 360000,
        async execute(args: ToolArgs, exec: { agent?: { session?: object }; signal?: AbortSignal }) {
          const session = exec.agent?.session
          const root = args.root ?? (session && ctx.workingDirectory.get(session))
          if (!root) throw Error('Pass an absolute project root.')
          const store = workspaceSettings(root)
          if (args.action === 'settings') {
            let view = await store.preview()
            if (args.settings) {
              const draft = { ...view.settings, ...args.settings }
              if (args.settings.mode !== undefined || args.settings.directory !== undefined)
                Object.assign(draft, { preset: args.settings.preset })
              const next = await store.preview(draft)
              if (next.error) throw Error(next.error)
              view = await store.save(next.settings, { ...next, revision: view.revision }, exec.signal)
            }
            const { revision, ...result } = view
            return {
              root: view.root ?? view.workspace,
              status: view.error ? 'invalid' : 'complete',
              message: JSON.stringify(result),
            }
          }
          return execute((await store.resolve()).root, args, exec.signal)
        },
      }),
    'VS Code workspace tool',
  )
}
