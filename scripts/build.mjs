import { build } from 'esbuild'
import { mkdir, readFile } from 'node:fs/promises'
import { assertBuildSafe } from './build-guard.ts'
import { writeAtomic } from '../src/host/server/paths.ts'

const [host, client, bridge, manifest] = await Promise.all([
  build({
    write: false,
    entryPoints: ['src/host/index.ts'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    outfile: 'dist/host.js',
  }),
  build({
    write: false,
    entryPoints: ['src/client/index.ts'],
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    outfile: 'dist/client.js',
  }),
  build({
    write: false,
    entryPoints: ['src/bridge/extension.ts'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['vscode'],
    outfile: 'dist/bridge/extension.cjs',
  }),
  readFile('src/bridge/package.json'),
])

const changes = []
for (const { path, contents } of [
  { path: 'dist/bridge/package.json', contents: manifest },
  ...bridge.outputFiles,
  ...host.outputFiles,
  ...client.outputFiles,
]) {
  const current = await readFile(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!current?.equals(contents)) changes.push({ path, contents })
}
if (changes.length) {
  await assertBuildSafe()
  await mkdir('dist/bridge', { recursive: true })
  for (const file of changes) await writeAtomic(file.path, Buffer.from(file.contents))
}
