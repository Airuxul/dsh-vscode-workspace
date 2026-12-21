import fs from 'node:fs'
import path from 'node:path'
import * as vscode from 'vscode'
import { inside, lineNumber } from '../shared/paths.ts'
import type { EditorRequest } from '../shared/protocol.ts'
import { choices, reveal, type attachNavigation } from './navigation.ts'
import { selectedReference } from './selections.ts'

interface Controls {
  root: string
  locations: ReturnType<typeof attachNavigation>
  layoutKeys: string[]
}

async function definition(root: string, uri: vscode.Uri, line: number, column: number) {
  const doc = await vscode.workspace.openTextDocument(uri)
  const cursor = new vscode.Position(lineNumber(line) - 1, lineNumber(column) - 1)
  if (cursor.line >= doc.lineCount || cursor.character >= doc.lineAt(cursor.line).text.length) {
    throw Error('Position outside the document.')
  }
  const result = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
    'vscode.executeDefinitionProvider',
    doc.uri,
    cursor,
  )
  const locations = []
  for (const item of result ?? []) {
    const target = 'targetUri' in item ? item.targetUri : item.uri
    if (target.scheme !== 'file') continue
    const { start } =
      'targetRange' in item ? (item.targetSelectionRange ?? item.targetRange) : item.range
    let full: string
    try {
      full = inside(root, target.fsPath)
    } catch {
      continue
    }
    locations.push({
      file: path.relative(root, full),
      line: start.line + 1,
      column: start.character + 1,
    })
  }
  return { language: doc.languageId, locations }
}

function unityStatus(root: string) {
  const ids = ['visualstudiotoolsforunity.vstuc', 'ms-dotnettools.csdevkit', 'ms-dotnettools.csharp']
  const extensions = ids.map((id) => {
    const ext = vscode.extensions.getExtension(id)
    return { id, version: ext?.packageJSON.version ?? null, active: !!ext?.isActive }
  })
  return {
    unity: fs.existsSync(path.join(root, 'ProjectSettings/ProjectVersion.txt')),
    solution: vscode.workspace.getConfiguration('dotnet').get('defaultSolution'),
    trusted: vscode.workspace.isTrusted,
    extensions,
  }
}

export async function execute(req: EditorRequest, { root, locations, layoutKeys }: Controls) {
  const folders = vscode.workspace.workspaceFolders
  if (
    folders?.length !== 1 ||
    path.relative(root, req.root) ||
    path.relative(root, folders[0].uri.fsPath)
  ) {
    throw Error('The active workspace does not match this request.')
  }
  const uri = (file: string) => vscode.Uri.file(inside(root, file))
  switch (req.action) {
    case 'unity':
      return unityStatus(root)
    case 'definition':
      return definition(root, uri(req.file), req.line, req.column)
    case 'layout': {
      const config = vscode.workspace.getConfiguration()
      return { layout: Object.fromEntries(layoutKeys.map((key) => [key, config.get(key)])) }
    }
    case 'open':
      return reveal(root, req)
    case 'context':
      return { items: await choices(root) }
    case 'locations':
      return locations(req.items)
    case 'search':
      await vscode.commands.executeCommand('workbench.action.findInFiles', {
        query: req.query,
        isRegex: false,
        triggerSearch: true,
        useExcludeSettingsAndIgnoreFiles: true,
      })
      return { query: req.query }
    case 'changes':
      await vscode.commands.executeCommand('workbench.view.scm')
      return { view: 'scm' }
    case 'diff':
      await vscode.commands.executeCommand('vscode.diff', uri(req.file), uri(req.other))
      return { file: req.file, other: req.other }
    case 'active':
    case 'selection': {
      const editor = vscode.window.activeTextEditor
      if (editor?.document.uri.scheme !== 'file') throw Error('Focus a local document first.')
      const file = path.relative(root, inside(root, editor.document.uri.fsPath))
      const line = editor.selection.active.line + 1
      return req.action === 'selection'
        ? { file, line, text: selectedReference(root, editor).text }
        : { file, line }
    }
    default:
      throw Error('Unknown workspace action.')
  }
}
