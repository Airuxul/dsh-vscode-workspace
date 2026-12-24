import { isCodeFile } from '../shared/citation.ts'
import { pathStyle } from '../shared/path-style.ts'

export type Citation = { file: string; line?: number; endLine?: number }
type Block = { kind: string; text?: string }
type Nodes = { get(key: string): { kind: string; data: { blocks: readonly Block[] } } | undefined }
export type ChatProps = {
  sessionId: string
  useChat(select: (snapshot: { nodes: Nodes }) => Nodes): Nodes
}

const slash = (path: string) => path.replaceAll('\\', '/')

export function citationLabel(file: string, root?: string) {
  const path = slash(file)
  if (!root) return path
  const base = slash(root).replace(/\/$/, '') + '/'
  const style = pathStyle(root)
  return style.identity(path.slice(0, base.length)) === style.identity(base) ? path.slice(base.length) : path
}

// MarkdownFileLink keeps only the decoded path in title. Match that exact path
// in this assistant step, never treating the link label as a file or command.
export function citationFor(file: string, label: string, blocks: readonly Block[], occurrence = 0) {
  if (!isCodeFile(file)) return
  const matches: { label: string; target: Citation }[] = []
  for (const block of blocks) {
    if (block.kind !== 'text' || !block.text) continue
    const links = /(?<!!)\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"\n]*")?\s*\)/gu
    const prose = block.text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, '')
    for (const [, name, angle, bare] of prose.matchAll(links)) {
      const parts = /^(.*?)(?:#L(\d+)(?:-L(\d+))?)?$/.exec(angle ?? bare)
      if (!parts) continue
      try {
        if (slash(decodeURIComponent(parts[1])) !== slash(file)) continue
      } catch {
        continue
      }
      const target: Citation = { file }
      if (parts[2]) target.line = Number(parts[2])
      if (parts[3]) target.endLine = Number(parts[3])
      matches.push({ label: name.replaceAll('`', '').trim(), target })
    }
  }
  const exact = matches.filter((item) => item.label === label)
  if (exact.length === 1) return exact[0].target
  return matches[occurrence]?.target
}

export function installCitations(
  nodes: Nodes,
  root: () => string | undefined,
  jump: (target: Citation) => void,
) {
  const selector = '[data-chat-flow-kind="assistant-step"][data-chat-node-key]'
  let hover: { button: HTMLButtonElement; original: string; hint: string } | undefined
  function restore() {
    if (hover && hover.button.title === hover.hint) hover.button.title = hover.original
    hover = undefined
  }
  function handle(event: MouseEvent) {
    if (!event.isTrusted || event.defaultPrevented || !(event.target instanceof Element)) return
    const button = event.target.closest<HTMLButtonElement>('button[title]')
    const row = button?.closest<HTMLElement>(selector)
    const key = row?.dataset.chatNodeKey
    if (
      !button ||
      !row ||
      !key ||
      button.querySelector('img') ||
      button.closest('[data-chat-group-part="reasoning"]')
    )
      return
    const file = hover?.button === button && button.title === hover.hint ? hover.original : button.title
    if (!isCodeFile(file)) return
    const node = nodes.get(key)
    if (node?.kind !== 'assistant-step') return
    const index = [...row.querySelectorAll<HTMLButtonElement>('button[title]')]
      .filter((item) => item === button || item.title === file)
      .indexOf(button)
    const target = citationFor(file, button.textContent?.trim() ?? '', node.data.blocks, index)
    if (!target) return
    if (event.type === 'mouseover') {
      restore()
      const hint =
        'VS Code Web · ' +
        citationLabel(file, root()) +
        (target.line ? ':' + target.line : '') +
        (target.endLine ? '–' + target.endLine : '')
      hover = { button, original: file, hint }
      button.title = hint
      return
    }
    event.preventDefault()
    event.stopPropagation()
    jump(target)
  }
  document.addEventListener('click', handle, true)
  document.addEventListener('mouseover', handle, true)
  document.addEventListener('mouseout', restore, true)
  return () => {
    restore()
    document.removeEventListener('click', handle, true)
    document.removeEventListener('mouseover', handle, true)
    document.removeEventListener('mouseout', restore, true)
  }
}
