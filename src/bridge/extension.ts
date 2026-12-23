import fs from 'node:fs'
import * as vscode from 'vscode'
import { inside } from '../shared/paths.ts'
import { execute } from './commands.ts'
import { attachNavigation } from './navigation.ts'
import { editorPreferences } from './preferences.ts'
import { installedSettings, listen } from './queue.ts'
import { attachSelections } from './selections.ts'
import { userData } from './userData.ts'

export function activate(context: vscode.ExtensionContext) {
  const folders = vscode.workspace.workspaceFolders
  if (folders?.length !== 1) return
  const root = fs.realpathSync.native(folders[0].uri.fsPath)
  const { queue, layoutKeys } = installedSettings(context.extensionPath)
  if (!fs.existsSync(queue)) return
  const preferences = editorPreferences(queue, () => vscode.workspace.getConfiguration())
  const persistedUserData = userData(queue)
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(preferences.save))
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(persistedUserData.onDidChangeConfiguration),
    vscode.workspace.onDidSaveTextDocument(persistedUserData.onDidSaveTextDocument),
    { dispose: persistedUserData.dispose },
  )
  void preferences.restore().catch((error) => console.error('VS Code preference restore failed', error))
  void persistedUserData.restore().catch((error) => console.error('VS Code user data restore failed', error))
  const locations = attachNavigation(context, root)
  attachSelections(context, root, queue)
  context.subscriptions.push(
    vscode.commands.registerCommand('dshWorkspace.openFile', async (file: string) => {
      await vscode.window.showTextDocument(vscode.Uri.file(inside(root, file)), { preview: false })
    }),
    listen(queue, (request) => execute(request, { root, locations, layoutKeys })),
  )
}
