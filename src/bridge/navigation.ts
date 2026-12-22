import path from 'node:path'
import * as vscode from 'vscode'
import { inside, lineNumber } from '../shared/paths.ts'
import type { Location, OpenTarget } from '../shared/protocol.ts'

type SymbolEntry = vscode.DocumentSymbol | vscode.SymbolInformation

function enclosing(symbols: SymbolEntry[], cursor: vscode.Position) {
  const kinds = [vscode.SymbolKind.Method, vscode.SymbolKind.Function, vscode.SymbolKind.Constructor]
  let best: { name: string; range: vscode.Range } | undefined
  function visit(nodes: SymbolEntry[]) {
    for (const node of nodes) {
      const range = 'range' in node ? node.range : node.location.range
      if (!range.contains(cursor)) continue
      if (kinds.includes(node.kind) && (!best || best.range.contains(range)))
        best = { name: node.name, range }
      if ('children' in node) visit(node.children)
    }
  }
  visit(symbols)
  return best
}

function current(root: string) {
  const editor = vscode.window.activeTextEditor
  if (!editor || editor.document.uri.scheme !== 'file') return
  try {
    return { editor, file: path.relative(root, inside(root, editor.document.uri.fsPath)) }
  } catch {
    return
  }
}

export async function choices(root: string) {
  const state = current(root)
  if (!state) return []
  const { editor, file } = state
  const { document, selection } = editor
  const version = document.version
  let symbols: SymbolEntry[] | undefined
  try {
    symbols = await vscode.commands.executeCommand<SymbolEntry[]>(
      'vscode.executeDocumentSymbolProvider',
      document.uri,
    )
  } catch {
    /* A language provider is optional. */
  }
  if (
    vscode.window.activeTextEditor !== editor ||
    document.version !== version ||
    !editor.selection.isEqual(selection)
  )
    return []
  const method = enclosing(symbols ?? [], selection.active)
  const items: { kind: string; label: string; text: string }[] = []
  const push = (kind: string, label: string, range: vscode.Range) => {
    const start = range.start.line + 1
    const end = Math.max(start, range.end.line + (range.end.character ? 1 : 0))
    const location = file.replaceAll('\\', '/') + ':' + start + (end === start ? '' : '-' + end)
    items.push({ kind, label, text: location + (kind === 'method' ? ' · ' + label : '') })
  }
  if (!selection.isEmpty) push('selection', '选区', selection)
  if (method) push('method', method.name, method.range)
  push('file', path.basename(file), new vscode.Range(selection.active, selection.active))
  return items
}

export async function reveal(root: string, target: OpenTarget) {
  const full = inside(root, target.file)
  const file = path.relative(root, full)
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(full))
  const group = vscode.window.tabGroups.all.find(({ tabs }) =>
    tabs.some(
      ({ input }) => input instanceof vscode.TabInputText && input.uri.toString() === doc.uri.toString(),
    ),
  )
  const options = { preview: false, viewColumn: group?.viewColumn }
  if (target.line === undefined && target.endLine === undefined) {
    await vscode.window.showTextDocument(doc, options)
    return { file }
  }
  const line = lineNumber(target.line)
  const endLine = target.endLine === undefined ? line : lineNumber(target.endLine)
  if (endLine < line || endLine > doc.lineCount) throw Error('Invalid document line range.')
  const start = doc.lineAt(line - 1).range.start
  const range = new vscode.Range(start, doc.lineAt(endLine - 1).range.end)
  const editor = await vscode.window.showTextDocument(doc, options)
  editor.selection = new vscode.Selection(start, target.endLine === undefined ? start : range.end)
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter)
  const highlight = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
  })
  setTimeout(() => highlight.dispose(), 1800)
  editor.setDecorations(highlight, [range])
  return { file, line, endLine: target.endLine }
}

export function attachNavigation(context: vscode.ExtensionContext, root: string) {
  const { window, workspace, commands, StatusBarAlignment } = vscode
  const bar = window.createStatusBarItem('dsh.reference', StatusBarAlignment.Left, 99)
  bar.name = '追加文件路径到 DSH 草稿'
  bar.command = 'dshWorkspace.addFile'
  const links = window.createStatusBarItem('dsh.locations', StatusBarAlignment.Left, 100)
  links.name = 'DSH 修改位置'
  links.command = 'dshWorkspace.navigate'
  let targets: Location[] = []

  function update() {
    const state = current(root)
    if (!state) return bar.hide()
    bar.text = '$(code) ' + path.basename(state.file)
    bar.tooltip = '点击追加文件路径到 DSH 草稿\n' + state.file.replaceAll('\\', '/')
    bar.show()
  }

  async function navigate() {
    let chosen: Location | undefined = targets[0]
    if (targets.length > 1) {
      const pick = await window.showQuickPick(
        targets.map((target) => ({
          label: `${path.basename(target.file)}:${target.line}`,
          description: path.dirname(target.file),
          target,
        })),
        { placeHolder: '跳到本次修改的源码', matchOnDescription: true },
      )
      chosen = pick?.target
    }
    if (chosen && targets.includes(chosen)) await reveal(root, chosen)
  }

  context.subscriptions.push(
    bar,
    links,
    window.onDidChangeActiveTextEditor(update),
    workspace.onDidRenameFiles(update),
    workspace.onDidChangeWorkspaceFolders(() => {
      targets = []
      links.hide()
      update()
    }),
    commands.registerCommand('dshWorkspace.navigate', navigate),
  )
  update()
  return (items: Location[]) => {
    if (!Array.isArray(items) || items.length < 1 || items.length > 30)
      throw Error('Expected 1–30 locations.')
    targets = items.map(({ file, line }) => ({
      file: path.relative(root, inside(root, file)),
      line: lineNumber(line),
    }))
    links.text = '$(go-to-file) 修改位置 ' + targets.length
    links.tooltip = targets.map((t) => `${t.file}:${t.line}`).join('\n')
    links.show()
    return { count: targets.length }
  }
}
