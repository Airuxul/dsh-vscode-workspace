import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import * as vscode from 'vscode'

const files = ['settings.json', 'keybindings.json'] as const

function writeBackup(file: string, content: Uint8Array) {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

export function userData(queue: string) {
  const dir = path.join(path.dirname(queue), 'user')
  let timer: ReturnType<typeof setTimeout> | undefined

  async function sync(name: (typeof files)[number], restoreEmpty: boolean) {
    const uri = vscode.Uri.parse(`vscode-userdata:/User/${name}`)
    const backup = path.join(dir, name)
    let current: Uint8Array | undefined
    try {
      current = await vscode.workspace.fs.readFile(uri)
    } catch (error) {
      if (!(error instanceof vscode.FileSystemError) || error.code !== 'FileNotFound') throw error
    }
    let previous: Buffer | undefined
    try {
      previous = fs.readFileSync(backup)
    } catch {
      // First run: there is no local copy yet.
    }
    const text = current ? new TextDecoder().decode(current).trim() : ''
    const empty = !text || text === '{}' || text === '[]'
    if ((current && !(restoreEmpty && empty)) || !previous?.byteLength) {
      if (current) {
        fs.mkdirSync(dir, { recursive: true })
        writeBackup(backup, current)
      }
      return
    }
    await vscode.workspace.fs.writeFile(uri, previous)
  }

  function schedule() {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void sync('settings.json', false).catch((error) =>
        console.error('VS Code user settings backup failed', error),
      )
    }, 300)
  }

  async function restore() {
    for (const name of files) await sync(name, true)
  }

  return {
    restore,
    onDidChangeConfiguration: schedule,
    onDidSaveTextDocument(document: vscode.TextDocument) {
      if (document.uri.scheme === 'vscode-userdata' && document.uri.path === '/User/keybindings.json') {
        void sync('keybindings.json', false).catch((error) =>
          console.error('VS Code keybindings backup failed', error),
        )
      }
    },
    dispose() {
      if (timer) clearTimeout(timer)
    },
  }
}
