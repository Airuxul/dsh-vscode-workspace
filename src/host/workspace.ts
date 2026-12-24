import { exclusive } from './lock.ts'
export { exclusive } from './lock.ts'
import { instance, ServerManager } from './server/index.ts'
import { editorCommand, type ToolArgs } from './commands.ts'
import { sendCommand } from './ipc.ts'

export async function execute(root: string, args: ToolArgs, signal?: AbortSignal) {
  const workspace = instance(root)
  const server = new ServerManager(workspace)
  const result = (status: string, message: string) => ({ root, status, message })
  if (args.action === 'status') {
    const state = await server.status()
    const status = state.running ? (state.origin ? 'running' : 'starting') : 'stopped'
    return result(status, `VS Code Web is ${status} for ${root}. Policy: one server per project.`)
  }
  return exclusive(workspace.dir, async () => {
    signal?.throwIfAborted()
    switch (args.action) {
      case 'start': {
        const state = await server.start(args.acceptLicense === true)
        return result(
          'ready',
          `VS Code Web is ready for ${root} (${state.preset}). Use the VS Code button in the matching session.${state.reloadEditor ? ' Reload any existing editor tab.' : ''}`,
        )
      }
      case 'stop':
        await server.stop()
        return result('stopped', `Stopped VS Code Web for ${root}.`)
      case 'profile':
        return result('complete', JSON.stringify(await server.profile(args.choice)))
      default: {
        const command = editorCommand(root, args)
        if (!(await server.status()).origin) throw Error('Start the VS Code workspace first.')
        return result('complete', JSON.stringify(await sendCommand(workspace, command, signal)))
      }
    }
  })
}
