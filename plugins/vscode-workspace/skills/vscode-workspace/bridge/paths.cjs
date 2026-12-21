const fs = require('node:fs');
const path = require('node:path');

function inside(root, file) {
  const full = fs.realpathSync.native(path.resolve(root, file));
  const relative = path.relative(fs.realpathSync.native(root), full);
  if (relative === '..' || relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative) || !fs.statSync(full).isFile()) {
    throw new Error('Expected a file inside the workspace.');
  }
  return full;
}

function lineNumber(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('Line must be a positive integer.');
  return n;
}
module.exports = { inside, lineNumber };
