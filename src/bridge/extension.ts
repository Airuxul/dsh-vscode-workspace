import fs from 'node:fs'
import * as vscode from 'vscode'
import { inside } from '../shared/paths.ts'
import { execute } from './commands.ts'
import { attachNavigation } from './navigation.ts'
import { installedSettings, listen } from './queue.ts'
import { attachSelections } from './selections.ts'

export function activate(context: vscode.ExtensionContext) {
  const folders = vscode.workspace.workspaceFolders
  if (folders?.length !== 1) return
  const root = fs.realpathSync.native(folders[0].uri.fsPath)
  const { queue, layoutKeys } = installedSettings(context.extensionPath)
  if (!fs.existsSync(queue)) return
  const locations = attachNavigation(context, root)
  attachSelections(context, root, queue)
  context.subscriptions.push(
    vscode.commands.registerCommand('dshWorkspace.openFile', async (file: string) => {
      await vscode.window.showTextDocument(vscode.Uri.file(inside(root, file)), { preview: false })
    }),
    listen(queue, (request) => execute(request, { root, locations, layoutKeys })),
  )
}
