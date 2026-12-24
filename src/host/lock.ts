import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

class WorkspaceBusy extends Error {
  constructor() {
    super('Another workspace operation is in progress.')
  }
}

// PID lock is shared with other DSH processes, not just other calls in this plugin.
export async function exclusive<T>(dir: string, run: () => Promise<T>): Promise<T> {
  await fs.mkdir(dir, { recursive: true })
  const lock = path.join(dir, 'operation.lock')
  try {
    await fs.writeFile(lock, String(process.pid), { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const pid = Number(
      await fs.readFile(lock, 'utf8').catch((readError) => {
        // The holder may have finished between the failed create and this read.
        if (readError.code === 'ENOENT') throw new WorkspaceBusy()
        throw readError
      }),
    )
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
    throw new WorkspaceBusy()
  }
  try {
    return await run()
  } finally {
    await fs.rm(lock, { force: true })
  }
}

// Background cleanup has no user to retry it. Wait out a long extension install,
// but never replay a task that already acquired the lock and started mutating state.
export async function whenIdle<T>(dir: string, run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let started = false
    try {
      return await exclusive(dir, () => {
        started = true
        return run()
      })
    } catch (error) {
      if (started || !(error instanceof WorkspaceBusy) || attempt >= 14) throw error
      await delay(Math.min(100 * 2 ** attempt, 60_000), undefined, { ref: false })
    }
  }
}
