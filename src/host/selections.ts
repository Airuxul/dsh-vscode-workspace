import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { workspaceEntry } from '../shared/paths.ts'
import { maxSelection, selectionLifetimeMs, type Packet } from '../shared/protocol.ts'

type Workspace = { root: string; queue: string }
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/
const leaseMs = 5000

function read(file: string) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
function publish(file: string, value: object) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

// Claims are sticky to one session: a lost receipt must not send source code to a different draft.
export function pending({ queue, root }: Workspace, sessionId: string, now = Date.now()): Packet | null {
  if (!fs.existsSync(queue)) return null
  const candidates = []
  for (const name of fs.readdirSync(queue)) {
    const [id, kind, ...rest] = name.split('.')
    if (rest.length || !uuid.test(id)) continue
    const file = path.join(queue, name)
    if (kind === 'receipt') {
      if (
        (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) + selectionLifetimeMs <
        now
      )
        fs.rmSync(file, { force: true })
      continue
    }
    if (kind !== 'claim' && kind !== 'selection') continue
    const packet = read(file)
    if (
      packet?.id !== id ||
      packet.root !== root ||
      !Number.isSafeInteger(packet.expires) ||
      packet.expires <= now ||
      packet.expires > now + selectionLifetimeMs ||
      typeof packet.text !== 'string' ||
      packet.text.length > maxSelection ||
      typeof packet.title !== 'string'
    ) {
      fs.rmSync(file, { force: true })
      continue
    }
    if (kind === 'claim' && packet.claimedBy !== sessionId) continue
    candidates.push({ packet, file, kind })
  }
  for (const { packet, file, kind } of candidates.sort((a, b) => a.packet.expires - b.packet.expires)) {
    try {
      const entry = workspaceEntry(root, packet.text ? packet.file : packet.title)
      if (entry.isDirectory) throw Error('Not a file.')
      packet.file = entry.relative
    } catch {
      fs.rmSync(file, { force: true })
      continue
    }
    const target = path.join(queue, packet.id + '.claim')
    if (kind === 'selection') {
      try {
        fs.renameSync(file, target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
    } else if (packet.claimUntil > now) return packet
    const claim = {
      ...packet,
      claimedBy: sessionId,
      lease: randomUUID(),
      claimUntil: Math.min(packet.expires, now + leaseMs),
    }
    publish(target, claim)
    return claim
  }
  return null
}

export function acknowledge(
  { queue, root }: Workspace,
  sessionId: string,
  body: Record<string, unknown>,
  now = Date.now(),
) {
  const { id, result, lease } = body
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof lease !== 'string' ||
    !uuid.test(lease) ||
    (result !== 'accepted' && result !== 'failed')
  )
    throw Error('Invalid acknowledgement.')
  const file = path.join(queue, id + '.claim')
  const packet = read(file)
  if (
    packet?.root !== root ||
    packet.claimedBy !== sessionId ||
    packet.lease !== lease ||
    !(packet.claimUntil > now && packet.expires > now)
  )
    throw Error('Selection lease expired.')
  publish(path.join(queue, id + '.receipt'), { result })
  fs.rmSync(file, { force: true })
  return { acknowledged: true }
}
