import { workspaceEntry } from '../shared/paths.ts'
import { citationCommand } from './citation.ts'
import { actions, type ToolArgs } from './commands.ts'
import { sendCommand } from './ipc.ts'
import { acknowledge, pending } from './selections.ts'
import { instance, resolveRoot, ServerManager } from './server/index.ts'
import { execute, exclusive } from './workspace.ts'

export const inject = ['connection', 'webServer', 'sessions', 'workingDirectory', 'tools']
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
  tools: { register(tool: object): Dispose }
}

export function inspectFiles(root: string, paths: unknown) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 32)
    throw Error('Drop 1–32 workspace entries.')
  const files = new Map<string, ReturnType<typeof workspaceEntry>>()
  for (const value of paths) {
    const entry = workspaceEntry(root, value)
    files.set(entry.absolute.toLowerCase(), entry)
  }
  return { root, files: [...files.values()] }
}

async function dispatch(ctx: Host, operation: string, payload: unknown, signal: AbortSignal) {
  if (!payload || typeof payload !== 'object') throw Error('Invalid request.')
  const body = payload as Record<string, unknown>
  const id = body.sessionId
  if (typeof id !== 'string' || !id || id.length > 200) throw Error('Invalid session.')
  const session = ctx.sessions.get(id)
  if (!session) throw Error('Session no longer available.')
  const root = resolveRoot(ctx.workingDirectory.get(session))
  const workspace = instance(root)
  const server = new ServerManager(workspace)
  switch (operation) {
    case 'state': {
      const { running, origin } = await server.status()
      return { running, origin, root }
    }
    case 'url':
      return { root, url: await server.url() }
    case 'open':
      return exclusive(workspace.dir, async () => {
        if (!(await server.status()).origin) await server.start(false)
        const url = await server.url()
        if (!url) throw Error('VS Code Web is still starting. Try opening it again shortly.')
        return { root, url }
      })
    case 'citation-url':
      citationCommand(root, { root, ...body })
      return { root, url: await server.url() }
    case 'pending':
      return { packet: pending(workspace, id) }
    case 'ack':
      return acknowledge(workspace, id, body)
    case 'workspace-files':
      return inspectFiles(root, body.paths)
    case 'citation': {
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
      description: 'Absolute project directory. Defaults to the current session.',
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
      ctx.connection.rpc.handle(
        rpcChannel,
        async (endpoint, payload, signal, peer) => {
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
        },
      ),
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
        execute(args: ToolArgs, exec: { agent?: { session?: object }; signal?: AbortSignal }) {
          const session = exec.agent?.session
          const root = args.root ?? (session && ctx.workingDirectory.get(session))
          if (!root) throw Error('Pass an absolute project root.')
          return execute(resolveRoot(root), args, exec.signal)
        },
      }),
    'VS Code workspace tool',
  )
}
