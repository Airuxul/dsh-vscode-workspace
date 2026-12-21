import type { Reference } from './types.ts'
import type { Packet } from '../shared/protocol.ts'
export type { Packet }

export interface WorkspaceFile {
  absolute: string
  name: string
  isDirectory: boolean
}

function mention(path: string) {
  if (!path || /[\u0000-\u001f"\u007f-\u009f]/u.test(path)) throw Error('Invalid file reference')
  return /\s/u.test(path) ? `@"${path}"` : '@' + path
}

export function fileReference(file: WorkspaceFile): Reference {
  const suffix = file.isDirectory ? '/' : ''
  const ref = mention(file.absolute.replaceAll('\\', '/').replace(/\/+$/, '') + suffix)
  return {
    source: 'reference',
    label: file.name + suffix,
    ref,
    clipboardText: ref,
    appearance: file.isDirectory ? 'folder' : 'file',
  }
}

const source = 'dsh-vscode-code'
export function packetReference(packet: Packet): Reference {
  const file = (packet.file || packet.title).replaceAll('\\', '/')
  const absolute = packet.root.replaceAll('\\', '/').replace(/\/+$/, '') + '/' + file
  const name = file.split('/').at(-1) || file
  if (!packet.text) return fileReference({ name, absolute, isDirectory: false })
  const start = packet.startLine ?? 1
  const end = packet.endLine ?? start
  const label = `${name} L${start}` + (end > start ? `-${end}` : '')
  const ref = JSON.stringify({
    mention: mention(absolute),
    text: packet.text,
    language: packet.language,
    label,
  })
  return { source, label, ref, clipboardText: label, appearance: 'file' }
}

export function serialize(ref: string): string {
  const value = JSON.parse(ref)
  if (typeof value?.mention !== 'string' || typeof value.text !== 'string')
    throw Error('Invalid code reference')
  const text: string = value.text.replace(/\r\n?/g, '\n')
  const language = String(value.language || '').replace(/[^A-Za-z0-9_+#.-]/g, '')
  const width = (text.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length + 1), 3)
  const fence = '`'.repeat(width)
  return `${value.mention}\n\n${fence}${language}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}`
}

export const referenceSource = {
  trigger: '@',
  name: source,
  order: 1000,
  showGroupTitle: false,
  candidates: async () => [],
  onPick: () => undefined,
  codec: {
    clipboardText(ref: string) {
      try {
        return String(JSON.parse(ref).label || '')
      } catch {
        return ''
      }
    },
    serialize: async (ref: string) => serialize(ref),
  },
}
