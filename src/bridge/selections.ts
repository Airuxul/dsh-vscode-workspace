import path from 'node:path'
import * as vscode from 'vscode'
import { inside } from '../shared/paths.ts'
import { maxSelection } from '../shared/protocol.ts'
import { enqueue, waitForReceipt } from './queue.ts'

function canSelect(editor: vscode.TextEditor | undefined): editor is vscode.TextEditor {
  return (
    vscode.env.uiKind === vscode.UIKind.Web &&
    editor?.document.uri.scheme === 'file' &&
    !editor.selection.isEmpty &&
    editor.selections.length === 1
  )
}

export function selectedReference(root: string, editor: vscode.TextEditor | undefined) {
  if (!canSelect(editor)) throw Error('在 VS Code Web 项目文件中选中一段代码后再按 Ctrl+L。')
  const { document, selection } = editor
  const file = path.relative(root, inside(root, document.uri.fsPath)).replaceAll('\\', '/')
  if (document.offsetAt(selection.end) - document.offsetAt(selection.start) > maxSelection) {
    throw Error(`选区超过 ${maxSelection} 个 UTF-16 字符，请缩小范围。`)
  }
  const startLine = selection.start.line + 1
  const endLine = Math.max(startLine, selection.end.line + (selection.end.character ? 1 : 0))
  return {
    title: `${file}:${startLine}` + (startLine === endLine ? '' : '-' + endLine),
    file,
    startLine,
    endLine,
    language: document.languageId,
    text: document.getText(selection),
  }
}

export function attachSelections(context: vscode.ExtensionContext, root: string, queue: string) {
  const { window, commands, workspace } = vscode
  const bar = window.createStatusBarItem('dsh.workspace.selection', vscode.StatusBarAlignment.Left, 101)
  bar.text = '$(comment) Ctrl+L → DSH'
  bar.tooltip = '将当前选区追加到 DSH 草稿；不会自动发送'
  function update() {
    const editor = window.activeTextEditor
    let ready = false
    if (canSelect(editor)) {
      try {
        inside(root, editor.document.uri.fsPath)
        ready = true
      } catch {
        /* Outside the workspace. */
      }
    }
    void commands.executeCommand('setContext', 'dshWorkspace.selectionReady', ready)
    if (ready) bar.show()
    else bar.hide()
  }

  async function send(fileOnly: boolean) {
    try {
      const editor = window.activeTextEditor
      if (editor?.document.uri.scheme !== 'file') throw Error('请先打开项目内的源码文件。')
      const data = fileOnly
        ? {
            title: path.relative(root, inside(root, editor.document.uri.fsPath)).replaceAll('\\', '/'),
            text: '',
          }
        : selectedReference(root, editor)
      const packet = enqueue(queue, root, data)
      window.setStatusBarMessage('已交给 DSH，等待草稿确认…', 1600)
      const result = await waitForReceipt(packet)
      if (result === 'accepted')
        window.setStatusBarMessage('已追加到 DSH 草稿，请检查后手动发送。', 3500)
      else if (result === 'failed')
        void window.showWarningMessage('DSH 没有追加引用，请检查当前会话或输入状态。')
      else void window.showWarningMessage('没有收到 DSH 草稿回执；请检查 DSH 会话后再试。')
    } catch (error) {
      void window.showWarningMessage(error instanceof Error ? error.message : String(error))
    }
  }

  context.subscriptions.push(
    bar,
    commands.registerCommand('dshWorkspace.addSelection', () => send(false)),
    commands.registerCommand('dshWorkspace.addFile', () => send(true)),
    window.onDidChangeActiveTextEditor(update),
    window.onDidChangeTextEditorSelection(update),
    workspace.onDidChangeWorkspaceFolders(update),
  )
  update()
}
