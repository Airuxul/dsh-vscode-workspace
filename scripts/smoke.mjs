import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import manifest from '../package.json' with { type: 'json' }
import extension from '../dist/bridge/package.json' with { type: 'json' }

for (const file of [
  manifest.exports['.'],
  manifest.exports['./client'],
  'dist/bridge/' + extension.main,
]) {
  assert.equal(spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' }).status, 0, file)
}
const host = await import('../dist/host.js')
assert.equal(typeof host.apply, 'function')
assert.ok(host.inject.includes('connection'))
const client = await readFile(manifest.exports['./client'], 'utf8')
assert.ok(client.includes('__ModuleLoader__') && client.includes(manifest.name))
assert.ok(!client.includes('node:fs'))
console.log('Host, client and bridge entry points verified.')
