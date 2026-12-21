const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const defaults = require('./presets.json');

function read(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
function write(file, value) {
  const content = JSON.stringify(value, null, 2) + '\n';
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return;
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}
function detect(root) {
  if (fs.existsSync(path.join(root, 'ProjectSettings/ProjectVersion.txt'))) return 'unity';
  const files = fs.readdirSync(root);
  if (files.some(f => /\.(slnx?|csproj)$/i.test(f))) return 'dotnet';
  if (files.includes('package.json')) return 'web';
  if (files.some(f => ['pyproject.toml', 'requirements.txt'].includes(f))) return 'python';
  return 'review';
}
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid ' + label);
  return value;
}

function resolve(s, requested) {
  const config = path.join(s.home, 'profiles.json');
  const custom = object(read(config, {}), 'profiles.json');
  const groups = { ...defaults.groups, ...object(custom.groups ?? {}, 'groups') };
  const presets = { ...defaults.presets, ...object(custom.presets ?? {}, 'presets') };
  const binding = read(s.file('profile.json'), {});
  const detected = detect(s.root);
  const choice = requested ?? binding.choice ?? 'auto';
  const name = choice === 'auto' ? detected : choice;
  if (!Object.hasOwn(presets, name) || !/^[\w-]+$/.test(name)) throw Error('Unknown preset: ' + name);
  const preset = object(presets[name], 'preset');
  if (!Array.isArray(preset.groups)) throw Error('Expected a list of groups.');
  const ids = preset.groups.flatMap(group => {
    if (!Object.hasOwn(groups, group) || !Array.isArray(groups[group])) throw Error('Unknown group: ' + group);
    return groups[group].map(id => {
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9_-]*$/i.test(id)) {
        throw Error('Expected a Marketplace publisher.extension ID.');
      }
      return id.toLowerCase();
    });
  });
  const extensions = [...new Set(ids)].sort();
  const settings = object(preset.settings ?? {}, 'preset settings');
  const key = createHash('sha256').update(JSON.stringify(extensions)).digest('hex').slice(0, 16);
  // Keep the original project server (including its SDK and manual installs) as the first set.
  const base = binding.base ?? (fs.existsSync(s.server) && choice !== 'auto'
    ? resolve(s, 'auto').key : key);
  const dir = key === base ? s.dir : s.file(path.join('sets', key));
  const server = path.join(dir, 'server');
  const installed = new Set(read(path.join(server, 'extensions/extensions.json'), [])
    .map(x => x.identifier.id.toLowerCase()));
  const missing = extensions.filter(id => !installed.has(id));
  return { config, choice, detected, name, available: Object.keys(presets), groups: preset.groups,
    extensions, settings, missing, server, dir, key, base };
}
function save(s, profile) {
  write(s.file('profile.json'), { root: s.root, choice: profile.choice, base: profile.base });
}
function scoped(s, profile) {
  const file = name => path.join(profile.dir, name);
  return { ...s, file, server: profile.server, queue: file('requests'), profile };
}

function install(s) {
  const { missing } = s.profile;
  if (!missing.length) return [];
  const cache = path.join(os.homedir(), '.vscode/cli/serve-web');
  const builds = fs.readdirSync(cache).filter(dir => /^[a-f0-9]{40}$/.test(dir))
    .map(dir => path.join(cache, dir))
    .filter(dir => ['node.exe', 'out/server-main.js'].every(f => fs.existsSync(path.join(dir, f))))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!builds.length) throw Error('VS Code Web build unavailable. Run start again after server setup.');
  const ext = path.join(s.server, 'extensions');
  execFileSync(path.join(builds[0], 'node.exe'), [path.join(builds[0], 'out/server-main.js'),
    '--server-data-dir', s.server, '--extensions-dir', ext,
    ...missing.flatMap(id => ['--install-extension', id])],
    { windowsHide: true, timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'] });
  const actual = new Set(read(path.join(ext, 'extensions.json'), []).map(x => x.identifier.id.toLowerCase()));
  const absent = missing.filter(id => !actual.has(id));
  if (absent.length) throw Error('Extensions missing after install: ' + absent.join(', '));
  return missing;
}

module.exports = { read, write, detect, resolve, save, scoped, install };
