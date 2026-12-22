import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { editorPreferences } from '../src/bridge/preferences.ts'

test('editor preferences survive a new Web profile without copying workspace settings', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-settings-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const theme = 'workbench.colorTheme'
  const font = 'editor.fontSize'
  const values = new Map<string, unknown>([
    [theme, 'Dark+'],
    [font, 15],
    ['workbench.iconTheme', null],
    ['other', 'ignored'],
  ])
  const start = () =>
    editorPreferences(path.join(dir, 'requests'), () => ({
      inspect: <T>(key: string) => ({
        key,
        globalValue: values.get(key) as T,
        workspaceValue: 'project' as T,
      }),
      async update(key, value, target) {
        assert.equal(target, true)
        values.set(key, value)
      },
    }))
  const first = start()
  await first.restore()
  values.set(theme, 'Dark Modern')
  first.save({ affectsConfiguration: (key) => key === theme })
  values.clear()
  values.set(font, 17)
  const second = start()
  await second.restore()
  assert.deepEqual(Object.fromEntries(values), {
    [font]: 17,
    [theme]: 'Dark Modern',
    'workbench.iconTheme': null,
  })
  values.delete(theme)
  second.save({ affectsConfiguration: (key) => key === theme })
  values.clear()
  await start().restore()
  assert.deepEqual(Object.fromEntries(values), { [font]: 17, 'workbench.iconTheme': null })
})
