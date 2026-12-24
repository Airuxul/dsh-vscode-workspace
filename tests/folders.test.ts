import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { folderChoices, folderSession, trustRecord } from '../src/client/folders.ts'
import { folderMemory, parentRepository, withFolderMemory } from '../src/host/server/folders.ts'
import { exclusive } from '../src/host/lock.ts'
import { instance, resolveRoot, ServerManager } from '../src/host/server/index.ts'
import { installBridge } from '../src/host/server/install.ts'

async function project(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-folders-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const client = path.join(dir, 'My Repo', 'Client')
  await mkdir(path.join(client, 'ProjectSettings'), { recursive: true })
  await writeFile(path.join(client, 'ProjectSettings', 'ProjectVersion.txt'), '')
  const paths = instance(resolveRoot(client), dir)
  await mkdir(paths.dir, { recursive: true })
  await writeFile(paths.token, 'first')
  return paths
}

test('trust survives a new server but not another account, revocation or an old guest', async (t) => {
  const paths = await project(t)
  const account = `cwd:${paths.root}`
  const store = () => folderMemory(paths, account)
  const first = await store()
  const initial = await first.read()
  assert.equal(initial.trusted, false)
  assert.equal(initial.parentTrusted, false)
  await assert.rejects(first.save({ ...initial, parentTrusted: true }), /Invalid/)
  await first.save({ ...initial, trusted: true })
  await writeFile(paths.token, 'second')
  const second = await store()
  const saved = await second.read()
  assert.equal(saved.trusted, true)
  assert.equal((await (await folderMemory(paths, 'session:other')).read()).trusted, false)
  await second.save({ ...saved, trusted: false })
  await assert.rejects(second.save({ ...initial, trusted: true }), /expired/)
  assert.equal((await (await store()).read()).trusted, false)
})

test('a revocation can be persisted while an editor command holds the project lock', async (t) => {
  const paths = await project(t)
  const account = 'session:a'
  const store = await folderMemory(paths, account)
  const initial = await store.read()
  await store.save({ ...initial, trusted: true })
  await exclusive(paths.dir, () =>
    withFolderMemory(paths, account, (current) => current.save({ ...initial })),
  )
  assert.equal((await store.read()).trusted, false)
})

test('closing a guest before revocation is acknowledged prevents stale trust restoration', async (t) => {
  const paths = await project(t)
  const store = await folderMemory(paths, 'session:a')
  await store.save({ ...(await store.read()), trusted: true })
  const records = new Map<string, string>()
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => {
      records.set(key, value)
    },
    removeItem: (key: string) => {
      records.delete(key)
    },
  }
  const origin = 'http://127.0.0.1:45000'
  let reads = 0
  const guest = Object.assign(new EventTarget(), {
    async executeJavaScript() {
      reads++
      return { trusted: false, parentTrusted: false }
    },
  }) as unknown as Parameters<typeof folderSession>[0]
  const first = new AbortController()
  const old = folderSession(
    guest,
    origin,
    await store.read(),
    first.signal,
    async () => {
      first.abort()
      throw Error('disconnected')
    },
    storage,
  )
  await old.watch()
  assert.equal(records.size, 1)
  await writeFile(paths.token, 'rotated')
  const next = await folderMemory(paths, 'session:a')
  const memory = await next.read()
  const current = folderSession(
    guest,
    origin,
    memory,
    new AbortController().signal,
    (trusted, parentTrusted) => next.save({ ...memory, trusted, parentTrusted }),
    storage,
  )
  await current.seed()
  assert.equal(reads, 1, 'must not seed the previous grant')
  await current.watch()
  assert.equal(records.size, 0)
  assert.equal((await next.read()).trusted, false)
})

test('only exact local VS Code folder and parent decisions round trip on a new port', async (t) => {
  const paths = await project(t)
  await mkdir(path.join(path.dirname(paths.root), '.git'))
  const store = await folderMemory(paths, 'session:a')
  const state = await store.read()
  const { folder, parent } = state
  assert.ok(parent)
  const host = '127.0.0.1:42001'
  const parse = (raw: string) => folderChoices(raw, host, folder, parent)
  const entry = (path: string, authority = host, scheme = 'vscode-remote', trusted = true) => ({
    uri: { scheme, path, authority },
    trusted,
  })
  const ignored = [
    entry(parent + '2'),
    entry(path.posix.dirname(parent)),
    entry(folder, 'localhost:42001'),
    entry(parent, host, 'file'),
    entry(folder, host, 'vscode-remote', false),
  ]
  assert.deepEqual(parse(JSON.stringify({ uriTrustInfo: ignored })), {
    trusted: false,
    parentTrusted: false,
  })
  const grant = parse(JSON.stringify({ uriTrustInfo: [...ignored, entry(parent)] }))
  assert.deepEqual(grant, { trusted: false, parentTrusted: true })
  await store.save({ ...state, ...grant })
  const newHost = '127.0.0.1:42002'
  const raw = trustRecord(newHost, await store.read())
  assert.deepEqual(JSON.parse(raw), { uriTrustInfo: [entry(parent, newHost)] })
  assert.deepEqual(folderChoices(raw, newHost, folder, parent), grant)
  assert.deepEqual(parse(raw), { trusted: false, parentTrusted: false })
  assert.deepEqual(parse('{"uriTrustInfo":[]}'), { trusted: false, parentTrusted: false })
  await mkdir(path.join(paths.root, '.git'))
  assert.equal((await (await folderMemory(paths, 'session:a')).read()).parentTrusted, false)
})

test('only nested Unity projects opt in to Git parent discovery; profile settings win', async (t) => {
  const paths = await project(t)
  const repo = path.dirname(paths.root)
  assert.equal(parentRepository(paths.root), undefined)
  await writeFile(path.join(repo, '.git'), 'gitdir: ../worktree')
  assert.equal(parentRepository(paths.root), repo)
  const profile = await new ServerManager(paths).profile()
  const src = path.join(paths.dir, 'bridge')
  await mkdir(src)
  await writeFile(
    path.join(src, 'package.json'),
    JSON.stringify({ publisher: 'dsh', name: 'bridge', version: '1', contributes: {} }),
  )
  await writeFile(path.join(src, 'extension.cjs'), '')
  const key = 'git.openRepositoryInParentFolders'
  async function defaults(settings = {}) {
    await installBridge(paths, { ...profile, settings }, src)
    const file = path.join(profile.server, 'extensions', 'dsh.bridge-1', 'package.json')
    return JSON.parse(await readFile(file, 'utf8')).contributes.configurationDefaults
  }
  assert.equal((await defaults())[key], 'always')
  assert.equal((await defaults({ [key]: 'never' }))[key], 'never')
  await mkdir(path.join(paths.root, '.git'))
  assert.equal((await defaults())[key], undefined)
  assert.equal((await defaults())['git.path'], undefined)
})
