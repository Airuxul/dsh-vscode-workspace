import fs from 'node:fs/promises'
import path from 'node:path'
import { instance, ServerManager } from './server/index.ts'
import { editorCommand, type ToolArgs } from './commands.ts'
import { sendCommand } from './ipc.ts'

// PID lock is shared with other DSH processes, not just other calls in this plugin.
export async function exclusive<T>(dir: string, run: () => Promise<T>): Promise<T> {
  await fs.mkdir(dir, { recursive: true })
  const lock = path.join(dir, 'operation.lock')
  try {
    await fs.writeFile(lock, String(process.pid), { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const pid = Number(await fs.readFile(lock, 'utf8'))
    if (Number.isSafeInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0)
      } catch (check) {
        if ((check as NodeJS.ErrnoException).code === 'ESRCH') {
          await fs.unlink(lock)
          return exclusive<T>(dir, run)
        }
      }
    }
    throw Error('Another workspace operation is in progress.')
  }
  try {
    return await run()
  } finally {
    await fs.rm(lock, { force: true })
  }
}

export async function execute(root: string, args: ToolArgs, signal?: AbortSignal) {
  if (process.platform !== 'win32') throw Error('VS Code workspace requires Windows.')
  const workspace = instance(root)
  const server = new ServerManager(workspace)
  const result = (status: string, message: string) => ({ root, status, message })
  if (args.action === 'status') {
    const state = await server.status()
    const status = state.running ? (state.origin ? 'running' : 'starting') : 'stopped'
    return result(status, `VS Code Web is ${status} for ${root}.`)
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
