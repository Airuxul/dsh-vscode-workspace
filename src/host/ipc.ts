import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { EditorCommand, EditorRequest } from '../shared/protocol.ts'

export async function sendCommand(
  workspace: { root: string; queue: string },
  command: EditorCommand,
  signal?: AbortSignal,
  timeoutMs = 15_000,
) {
  const file = path.join(workspace.queue, randomUUID() + '.request')
  const reply = file + '.reply'
  const request: EditorRequest = { ...command, root: workspace.root, expires: Date.now() + timeoutMs }
  signal?.throwIfAborted()
  try {
    await fs.writeFile(file + '.new', JSON.stringify(request), { flag: 'wx', mode: 0o600 })
    await fs.rename(file + '.new', file)
    while (Date.now() < request.expires) {
      const data = await fs.readFile(reply, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (data) {
        const result = JSON.parse(data)
        if (result?.ok !== true) throw Error(result?.error || 'Invalid editor response.')
        return result
      }
      await sleep(120, undefined, { signal })
    }
    throw Error('No editor response. Open VS Code in the DSH Sidebar and wait for it to load.')
  } finally {
    await Promise.all([file + '.new', file, reply].map((name) => fs.rm(name, { force: true })))
  }
}
