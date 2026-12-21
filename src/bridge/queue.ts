import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { selectionLifetimeMs, type EditorRequest, type SelectionReference } from '../shared/protocol.ts'

export function installedSettings(extensionPath: string) {
  // Both queue and layout defaults are supplied by the host at install time.
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf8'))
  const queue: unknown = manifest.dshWorkspaceQueue
  if (typeof queue !== 'string' || !path.isAbsolute(queue))
    throw Error('Expected an absolute DSH workspace queue.')
  return { queue, layoutKeys: Object.keys(manifest.contributes.configurationDefaults) }
}

export function enqueue(dir: string, root: string, data: SelectionReference) {
  const id = randomUUID()
  const expires = Date.now() + selectionLifetimeMs
  const file = path.join(dir, `${id}.selection`)
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ id, root, ...data, expires }), { flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(tmp, file)
  } catch (error) {
    fs.rmSync(tmp, { force: true })
    throw error
  }
  return { receipt: path.join(dir, `${id}.receipt`), expires }
}

export async function waitForReceipt({ receipt, expires }: ReturnType<typeof enqueue>) {
  while (Date.now() < expires) {
    if (fs.existsSync(receipt)) {
      const { result } = JSON.parse(fs.readFileSync(receipt, 'utf8'))
      fs.rmSync(receipt, { force: true })
      return result === 'accepted' ? 'accepted' : 'failed'
    }
    await sleep(Math.min(120, expires - Date.now()))
  }
  return 'expired'
}

type Handler = (request: EditorRequest) => Promise<object>

export async function consume(file: string, handle: Handler) {
  const claim = `${file}.${randomUUID()}`
  try {
    fs.renameSync(file, claim)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  try {
    const request: EditorRequest = JSON.parse(fs.readFileSync(claim, 'utf8'))
    if (!Number.isSafeInteger(request.expires) || request.expires <= Date.now()) return
    let result: object
    try {
      result = { ...(await handle(request)), ok: true }
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    const reply = file + '.reply'
    if (request.expires <= Date.now()) return
    fs.writeFileSync(claim, JSON.stringify(result))
    if (request.expires <= Date.now()) return
    fs.renameSync(claim, reply)
    // Cover the race with Host timeout cleanup between the check and rename.
    setTimeout(
      () =>
        fs.rm(reply, { force: true }, (error) => {
          if (error) console.warn('DSH reply cleanup:', error.message)
        }),
      Math.max(0, request.expires - Date.now()),
    ).unref()
  } finally {
    fs.rmSync(claim, { force: true })
  }
}

export function listen(dir: string, handle: Handler) {
  let busy = false
  let disposed = false
  async function poll() {
    if (busy || disposed) return
    busy = true
    try {
      for (const name of fs.readdirSync(dir)) {
        if (disposed) break
        if (/^[a-f0-9-]{36}\.request$/.test(name)) await consume(path.join(dir, name), handle)
      }
    } catch (error) {
      console.error('DSH workspace bridge:', error)
    } finally {
      busy = false
    }
  }
  const watcher = fs.watch(dir, (_, name) => {
    if (!name || name.endsWith('.request')) void poll()
  })
  watcher.on('error', (error) => console.warn('DSH workspace watcher: falling back to polling.', error))
  const fallback = setInterval(poll, 1000)
  void poll()
  return {
    dispose() {
      disposed = true
      clearInterval(fallback)
      watcher.close()
    },
  }
}
