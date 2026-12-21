import { build } from 'esbuild'
import { copyFile, mkdir } from 'node:fs/promises'

await mkdir('dist/bridge', { recursive: true })
await Promise.all([
  build({
    entryPoints: ['src/host/index.ts'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    outfile: 'dist/host.js',
  }),
  build({
    entryPoints: ['src/client/index.ts'],
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    outfile: 'dist/client.js',
  }),
  build({
    entryPoints: ['src/bridge/extension.ts'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['vscode'],
    outfile: 'dist/bridge/extension.cjs',
  }),
  copyFile('src/bridge/package.json', 'dist/bridge/package.json'),
])
