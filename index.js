import fs from 'node:fs'
import path from 'node:path'
import workspace from './plugins/vscode-workspace/skills/vscode-workspace/scripts/workspace.cjs'

const { instance, main, resolveRoot } = workspace

const routePath = '/api/dsh-vscode-workspace'
const maxSelection = 32768

export const inject = ['tools', 'webServer', 'sessions', 'workingDirectory']

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

function readJson(req, limit = 2048) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('Request is too large.'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { reject(new Error('Invalid JSON request.')) }
    })
    req.on('error', reject)
  })
}

function currentWorkspace(ctx, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length > 200) throw new Error('A current DSH session is required.')
  const session = ctx.sessions.get(sessionId)
  if (!session) throw new Error('The DSH session is no longer available.')
  const workspaceRoot = resolveRoot(ctx.workingDirectory.get(session))
  if (fs.existsSync(path.join(workspaceRoot, 'ProjectSettings', 'ProjectVersion.txt')))
    return { session, root: workspaceRoot }
  const clientRoot = path.join(workspaceRoot, 'Client')
  const root = fs.existsSync(path.join(clientRoot, 'ProjectSettings', 'ProjectVersion.txt'))
    ? fs.realpathSync.native(clientRoot)
    : workspaceRoot
  return { session, root }
}

function cleanQueue(dir) {
  const cutoff = Date.now() - 20000
  for (const name of fs.readdirSync(dir)) {
    if (!/^[0-9a-f-]{36}\.(selection|claim|receipt)$/.test(name)) continue
    const file = path.join(dir, name)
    if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < cutoff)
      fs.rmSync(file, { force: true })
  }
}

function claimSelection(s, sessionId) {
  fs.mkdirSync(s.queue, { recursive: true })
  cleanQueue(s.queue)

  for (const name of fs.readdirSync(s.queue).filter(name => name.endsWith('.claim'))) {
    const claim = path.join(s.queue, name)
    let packet
    try { packet = JSON.parse(fs.readFileSync(claim, 'utf8')) } catch { continue }
    if (packet.expires <= Date.now()) {
      fs.rmSync(claim, { force: true })
      continue
    }
    return packet.claimedBy === sessionId ? packet : null
  }

  const names = fs.readdirSync(s.queue).filter(name => name.endsWith('.selection'))
    .sort((a, b) => fs.statSync(path.join(s.queue, a)).mtimeMs - fs.statSync(path.join(s.queue, b)).mtimeMs)
  for (const name of names) {
    const source = path.join(s.queue, name)
    let packet
    try { packet = JSON.parse(fs.readFileSync(source, 'utf8')) } catch { fs.rmSync(source, { force: true }); continue }
    if (packet.expires <= Date.now() || packet.root !== s.root || typeof packet.text !== 'string' || packet.text.length > maxSelection) {
      fs.rmSync(source, { force: true })
      continue
    }
    const claim = path.join(s.queue, name.replace(/\.selection$/, '.claim'))
    try { fs.renameSync(source, claim) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
    packet.claimedBy = sessionId
    packet.claimUntil = Math.min(packet.expires, Date.now() + 12000)
    fs.writeFileSync(claim, JSON.stringify(packet), { mode: 0o600 })
    return packet
  }
  return null
}

function acknowledge(s, sessionId, id, result) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid selection id.')
  if (!['accepted', 'failed'].includes(result)) throw new Error('Invalid acknowledgement.')
  const claim = path.join(s.queue, id + '.claim')
  let packet
  try { packet = JSON.parse(fs.readFileSync(claim, 'utf8')) } catch { throw new Error('Selection expired.') }
  if (packet.claimedBy !== sessionId || packet.claimUntil <= Date.now()) throw new Error('Selection lease expired.')
  fs.rmSync(claim, { force: true })
  const receipt = path.join(s.queue, id + '.receipt')
  fs.writeFileSync(receipt, JSON.stringify({ result }), { mode: 0o600 })
  return { acknowledged: true }
}

function inspectWorkspacePaths(root, values) {
  if (!Array.isArray(values) || values.length === 0 || values.length > 32)
    throw new Error('Drop one to 32 workspace files.')
  const base = path.resolve(root)
  const seen = new Set()
  const files = []
  for (const value of values) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || /[\u0000-\u001f]/u.test(value))
      throw new Error('Invalid dropped path.')
    const absolute = path.resolve(value)
    const relative = path.relative(base, absolute)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
      throw new Error('Dropped files must belong to the current workspace.')
    const key = absolute.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const stat = fs.statSync(absolute)
    if (!stat.isFile() && !stat.isDirectory()) throw new Error('Only regular files and folders can be referenced.')
    files.push({
      absolute,
      relative: relative.replaceAll('\\', '/'),
      name: path.basename(absolute),
      isDirectory: stat.isDirectory(),
    })
  }
  if (files.length === 0) throw new Error('No workspace files were dropped.')
  return { root: base, files }
}

async function route(ctx, req, res) {
  try {
    const url = new URL(req.url, ctx.webServer.getOrigin())
    const operation = url.pathname.slice(routePath.length).replace(/^\/+/, '')
    const sessionId = url.searchParams.get('sessionId')
    const { root } = currentWorkspace(ctx, sessionId)
    const s = instance(root)

    if (req.method === 'GET' && operation === 'state') {
      const result = await main(['--root', root, 'status'])
      return json(res, 200, { running: result.running, root: result.root })
    }
    if (req.method === 'GET' && operation === 'url') {
      const address = await main(['--root', root, 'url'])
      return json(res, 200, { url: address })
    }
    if (req.method === 'POST' && operation === 'workspace-files') {
      const body = await readJson(req, 32768)
      return json(res, 200, inspectWorkspacePaths(root, body.paths))
    }
    if (req.method === 'GET' && operation === 'pending') {
      const packet = claimSelection(s, sessionId)
      if (!packet) { res.writeHead(204, { 'cache-control': 'no-store' }); return res.end() }
      return json(res, 200, { packet })
    }
    if (req.method === 'POST' && operation === 'ack') {
      const body = await readJson(req)
      return json(res, 200, acknowledge(s, sessionId, body.id, body.result))
    }
    return json(res, 404, { error: 'Unknown workspace operation.' })
  } catch (error) {
    return json(res, 400, { error: error.message || 'Workspace operation failed.' })
  }
}

function sessionRoot(ctx, agent, requested) {
  const value = requested || (agent?.session && ctx.workingDirectory.get(agent.session))
  if (!value) throw new Error('Pass the absolute path of the project to open.')
  return resolveRoot(value)
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    // Desktop renderer requests do not carry the private desktop session cookie.
    // The WebServer still applies its source / Origin trust checks to anonymous routes.
    kind: 'prefix', path: routePath, auth: 'anonymous',
    handler: (req, res) => route(ctx, req, res),
  }), 'dsh-vscode-workspace: authenticated UI route')

  ctx.effect(() => ctx.tools.register({
    name: 'dsh_vscode_workspace',
    description: 'Start, inspect, or stop a local VS Code Web workspace for the current DSH Session. Opening and selection handoff use DSH’s built-in right Sidebar Browser and Composer.',
    parameters: {
      type: 'object',
      required: ['action'],
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['start', 'status', 'stop', 'open', 'search', 'changes', 'diff', 'definition', 'context', 'selection', 'active', 'layout', 'unity', 'profile'], description: 'Workspace operation.' },
        root: { type: 'string', description: 'Absolute project directory. Omit to use the current Session workspace.' },
        acceptLicense: { type: 'boolean', description: 'Set true only after the user has explicitly accepted Microsoft’s VS Code Server license.' },
        file: { type: 'string', description: 'Project-relative file path for open, selection, or active.' },
        line: { type: 'integer', description: 'One-based line number for open.' },
        column: { type: 'integer', description: 'One-based column for definition lookup.' },
        query: { type: 'string', description: 'Literal text for workspace search.' },
        other: { type: 'string', description: 'Second project-relative file for diff.' },
        choice: { type: 'string', description: 'Preset name or auto for profile.' },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: true,
        properties: { status: { type: 'string' }, message: { type: 'string' }, root: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: value.message || JSON.stringify(value) }],
    },
    timeoutMs: 300000,
    async execute(args, exec) {
      const root = sessionRoot(ctx, exec.agent, args.root)
      if (args.action === 'start') {
        const result = await main(['--root', root, 'start', ...(args.acceptLicense ? ['--accept-license'] : [])])
        return { status: 'ready', root, message: `VS Code Web is ready for ${root}. Use the “VS Code” button beside the DSH composer to open it in the right Sidebar.` }
      }
      if (args.action === 'status') {
        const result = await main(['--root', root, 'status'])
        return { status: result.running ? 'running' : 'stopped', root, message: result.running ? `VS Code Web is running for ${root}. Use the “VS Code” button beside the DSH composer to open it.` : `VS Code Web is stopped for ${root}.` }
      }
      if (args.action === 'stop') {
        const result = await main(['--root', root, 'stop'])
        return { status: 'stopped', root, message: `VS Code Web stopped for ${root}.` }
      }
      const values = { open: [args.file, args.line ?? 1], search: [args.query], diff: [args.file, args.other], definition: [args.file, args.line, args.column], context: [], selection: [], active: [], changes: [], layout: [], unity: [], profile: [args.choice ? 'use' : 'show', ...(args.choice ? [args.choice] : [])] }
      const remaining = values[args.action]
      if (!remaining) throw new Error('Unsupported workspace operation.')
      const result = await main(['--root', root, args.action, ...remaining.filter(value => value !== undefined).map(String)])
      return { status: 'complete', root, message: JSON.stringify(result) }
    },
  }), 'dsh-vscode-workspace: agent tool')
}
