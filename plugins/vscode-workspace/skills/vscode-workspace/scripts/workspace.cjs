const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { inside, lineNumber } = require('../bridge/paths.cjs');
const profiles = require('./profiles.cjs');

function resolveRoot(input) {
  const root = fs.realpathSync.native(input || process.cwd());
  if (!fs.statSync(root).isDirectory()) throw new Error('Expected a workspace directory.');
  if (fs.existsSync(path.join(root, 'ProjectSettings', 'ProjectVersion.txt'))) return root;
  const client = path.join(root, 'Client');
  if (fs.existsSync(path.join(client, 'ProjectSettings', 'ProjectVersion.txt'))) return fs.realpathSync.native(client);
  return root;
}

function address(port, root, token) {
  const url = new URL('http://127.0.0.1:' + port + '/');
  url.searchParams.set('folder', '/' + root.replaceAll('\\', '/'));
  if (token) url.searchParams.set('tkn', token);
  return url.href;
}

function request(action, args, root) {
  const file = value => path.relative(root, inside(root, value));
  switch (action) {
    case 'context': return { action };
    case 'locations': {
      if (args.length % 2) throw Error('Use locations <file> <line> ...');
      const items = [];
      for (let i=0; i<args.length; i+=2) items.push({file:args[i],line:args[i+1]});
      return { action, items:require('../bridge/navigation.cjs').positions(root,items) };
    }
    case 'open': return { action, file: file(args[0]), line: lineNumber(args[1] ?? 1) };
    case 'diff': return { action, file: file(args[0]), other: file(args[1]) };
    case 'search':
      if (!args[0]?.trim()) throw new Error('Expected search text.');
      return { action, query: args[0] };
    case 'definition': return { action, file: file(args[0]), line: lineNumber(args[1]), column: lineNumber(args[2]) };
    case 'changes':
    case 'unity':
    case 'layout':
    case 'active':
    case 'selection': return { action };
    default: throw new Error('Use start, status, url, open, locations, context, search, changes, diff, definition, unity, layout, active, selection or stop.');
  }
}

function cli() {
  const bins = (process.env.PATH || '').split(';').map(dir => path.join(dir, 'code-tunnel.exe'));
  // Cursor can also put a code-tunnel.exe on PATH. Select the Microsoft Code CLI.
  const bin = bins.find(p => path.isAbsolute(p) && fs.existsSync(p) &&
    fs.existsSync(path.join(path.dirname(p), 'code.cmd')) &&
    fs.existsSync(path.resolve(path.dirname(p), '../Code.exe')));
  if (!bin) throw new Error('Add the Microsoft VS Code bin directory to PATH.');
  return bin;
}

function instance(root) {
  const id = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 24);
  const local = process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local');
  const home = path.join(local, 'DshVscodeWorkspace');
  const dir = path.join(home, id);
  const file = name => path.join(dir, name);
  return { home, root, dir, file, state: file('state.json'), token: file('token'),
    queue: file('requests'), server: file('server') };
}

function processMatches(s, pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (err) { if (err.code === 'ESRCH') return false; throw err; }
  // Check process ownership again before stopping a tree. Never interpolate paths into shell code.
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:DSH_WORKSPACE_PID);" +
    "if($p.Name -eq 'code-tunnel.exe' -and $p.CommandLine.Contains('serve-web') -and " +
    "$p.CommandLine.Contains($env:DSH_WORKSPACE_TOKEN_FILE)){Write-Output 'owned'}"
  ], { windowsHide: true, timeout: 10000, encoding: 'utf8',
    env: { ...process.env, DSH_WORKSPACE_PID: String(pid), DSH_WORKSPACE_TOKEN_FILE: s.token } });
  return result.trim() === 'owned';
}

function readState(s) {
  if (!fs.existsSync(s.state)) return null;
  const state = JSON.parse(fs.readFileSync(s.state, 'utf8'));
  if (!processMatches(s, state.pid)) return null;
  if (!state.port) {
    const log = ['out.log', 'err.log'].map(name => fs.readFileSync(s.file(name), 'utf8')).join('\n');
    const match = log.match(/Web UI available at http:\/\/127\.0\.0\.1:(\d+)/);
    if (match) {
      state.port = Number(match[1]);
      fs.writeFileSync(s.state, JSON.stringify(state));
    }
  }
  return state;
}

function stop(s, state) {
  if (state && processMatches(s, state.pid)) {
    execFileSync('taskkill.exe', ['/PID', String(state.pid), '/T', '/F'], { windowsHide: true, timeout: 15000 });
  }
  for (const file of [s.token, s.state, s.file('out.log'), s.file('err.log')]) {
    fs.rmSync(file, { force: true });
  }
}

function workspaceTitle(root, preset) {
  // Unity repositories often share the same "Client" folder name.
  const parent = path.basename(path.dirname(root));
  const prefix = preset === 'unity' && /^client$/i.test(path.basename(root)) && parent
    ? parent.replace(/[{}$\x00-\x1f]/g, '_') + '/' : '';
  return 'VS Code · ' + prefix + '${rootName}${separator}${dirty}${activeEditorShort}';
}

function installBridge(s) {
  const extension = path.join(s.server, 'extensions', 'dsh.dsh-vscode-workspace-bridge-1.0.0');
  fs.mkdirSync(extension, { recursive: true });
  const source = path.resolve(__dirname, '../bridge');
  let changed = false;
  for (const name of fs.readdirSync(source)) {
    const target = path.join(extension, name);
    let data = fs.readFileSync(path.join(source, name));
    if (name === 'package.json') {
      const pkg = JSON.parse(data);
      pkg.contributes.configurationDefaults['window.title'] = workspaceTitle(s.root, s.profile.name);
      Object.assign(pkg.contributes.configurationDefaults, s.profile.settings);
      data = Buffer.from(JSON.stringify(pkg, null, 2) + '\n');
    }
    if (fs.existsSync(target) && fs.readFileSync(target).equals(data)) continue;
    fs.writeFileSync(target, data);
    changed = true;
  }
  // VS Code caches the extension scan against the directory's modification time.
  if (changed) {
    const now = new Date();
    fs.utimesSync(path.dirname(extension), now, now);
    // Profile-based scans key their manifest cache on the registry mtime.
    const registry=path.join(path.dirname(extension),'extensions.json');
    if(fs.existsSync(registry))fs.utimesSync(registry,now,now);
  }
  return changed;
}

async function launch(s, accept) {
  const bin = cli();
  const license = path.join(s.home, 'accepted-vscode-server-license');
  if (!fs.existsSync(license) && !accept) {
    throw new Error('First use requires consent to https://aka.ms/vscode-server-license before --accept-license.');
  }
  if (accept) fs.writeFileSync(license, new Date().toISOString());
  fs.mkdirSync(s.queue, { recursive: true });
  installBridge(s);
  fs.writeFileSync(s.token, randomBytes(32).toString('hex'), { mode: 0o600 });
  const out = fs.openSync(path.join(s.dir, 'out.log'), 'w');
  const err = fs.openSync(path.join(s.dir, 'err.log'), 'w');
  let child;
  try {
    child = spawn(bin, ['serve-web', '--host', '127.0.0.1', '--port', '0',
      '--connection-token-file', s.token, '--server-data-dir', s.server,
      '--accept-server-license-terms'], {
      detached: true, windowsHide: true, cwd: s.dir, stdio: ['ignore', out, err]
    });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref();
    fs.writeFileSync(s.state, JSON.stringify({ pid: child.pid, set: s.profile.key }));
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
  }
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    if (child.exitCode !== null) throw new Error('VS Code Web exited. Inspect local logs in ' + s.dir);
    const logs = ['out.log', 'err.log'].map(name => fs.readFileSync(path.join(s.dir, name), 'utf8')).join('\n');
    if (logs.includes('Web UI available at')) return readState(s);
  }
  throw new Error('Web UI is still starting. Run status before retrying.');
}

async function ready(s, state) {
  if (!state?.port) throw new Error('No listener yet. Run start or status.');
  const url = address(state.port, s.root, fs.readFileSync(s.token, 'utf8').trim());
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12000) });
  await res.body?.cancel();
  if (![200, 202, 302].includes(res.status)) throw new Error('VS Code Web HTTP ' + res.status);
  return url;
}

async function send(s, body) {
  // Send editor operations only to the matching DSH workspace extension.
  const file = path.join(s.queue, randomUUID() + '.request');
  const expires = Date.now() + 15000;
  fs.writeFileSync(file + '.new', JSON.stringify({ root: s.root, expires, ...body }));
  fs.renameSync(file + '.new', file);
  try {
    while (Date.now() < expires) {
      if (fs.existsSync(file + '.reply')) {
        const result = JSON.parse(fs.readFileSync(file + '.reply', 'utf8'));
        if (!result.ok) throw new Error(result.error);
        return result;
      }
      await sleep(120);
    }
    throw new Error('No editor response. Open this workspace in the DSH right Sidebar and wait for it to load.');
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmSync(file + '.reply', { force: true });
  }
}

async function main(args) {
  if (process.platform !== 'win32') throw new Error('This version supports Windows only.');
  const explicit = args[0] === '--root';
  if (explicit && !args[1]) throw new Error('Missing root directory.');
  const s = instance(resolveRoot(explicit ? args[1] : undefined));
  const [action, ...rest] = args.slice(explicit ? 2 : 0);
  fs.mkdirSync(s.dir, { recursive: true });
  const lock = s.file('operation.lock');
  try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); }
  catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const pid = Number(fs.readFileSync(lock, 'utf8'));
    try { process.kill(pid, 0); } catch (e) {
      if (e.code === 'ESRCH') { fs.unlinkSync(lock); return main(args); }
      throw e;
    }
    throw new Error('Another operation is running for this workspace.');
  }
  try {
    let state = readState(s);
    if (action === 'stop') {
      stop(s, state);
      return { running: false, root: s.root };
    }
    if (action === 'profile') {
      const [verb = 'show', choice] = rest;
      if (!['show', 'list', 'use'].includes(verb) || (verb === 'use' && !choice)) {
        throw Error('Use profile list, profile show or profile use <name|auto>.');
      }
      const profile = profiles.resolve(s, verb === 'use' ? choice : undefined);
      if (verb === 'use') {
        if (state && (state.set ?? profile.base) !== profile.key) {
          throw Error('Save your work and stop the current server before changing extension sets.');
        }
        profiles.save(s, profile);
      }
      return { root: s.root, ...profile };
    }
    if (action === 'status') return { running: !!state, root: s.root, ...state };
    const profile = profiles.resolve(s);
    const current = profiles.scoped(s, profile);
    if (state && (state.set ?? profile.base) !== profile.key) {
      throw Error('Extension set changed. Save work, stop the server and run start again.');
    }
    if (action === 'start') {
      profiles.save(s, profile);
      const changed = state && installBridge(current);
      if (!state) state = await launch(current, rest.includes('--accept-license'));
      await ready(current, state);
      const installed = profiles.install(current);
      return { running: true, root: s.root, ...state, preset: profile.name, installed, browserUrl: address(state.port, s.root),
        reloadEditor: !!changed || installed.length > 0 };
    }
    if (!state) throw new Error('Run start for this workspace first.');
    if (action === 'url') return await ready(s, state);
    return await send(current, request(action, rest, s.root));
  } finally { fs.rmSync(lock, { force: true }); }
}

module.exports = { resolveRoot, address, request, instance, main, installBridge };
if (require.main === module) {
  main(process.argv.slice(2)).then(result => {
    console.log(typeof result === 'string' ? result : JSON.stringify(result));
  }).catch(err => { console.error(err.message); process.exitCode = 1; });
}
