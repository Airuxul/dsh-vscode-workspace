const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { inside, lineNumber } = require('./paths.cjs');
const navigation = require('./navigation.cjs');

function selectedReference(root, editor) {
  if (vscode.env.uiKind !== vscode.UIKind.Web ||
      editor.document.uri.scheme !== 'file' || editor.selection.isEmpty || editor.selections.length !== 1) {
    throw new Error('在 VS Code Web 项目文件中选中一段代码后再按 Ctrl+L。');
  }
  const file = path.relative(root, inside(root, editor.document.uri.fsPath)).replaceAll('\\', '/');
  const { document, selection } = editor;
  const length = document.offsetAt(selection.end) - document.offsetAt(selection.start);
  if (length > 32768) throw new Error('选区超过 32768 个 UTF-16 字符，请缩小范围。');
  const start = selection.start.line + 1;
  const end = Math.max(start, selection.end.line + (selection.end.character ? 1 : 0));
  return {
    title: file + ':' + start + (end === start ? '' : '-' + end),
    file,
    startLine: start,
    endLine: end,
    language: document.languageId,
    text: document.getText(selection),
  };
}

function writeSelection(root, queue, editor) {
  const data = selectedReference(root, editor);
  return queueReference(root, queue, data);
}

function queueReference(root, queue, data) {
  const id = randomUUID();
  const file = path.join(queue, id + '.selection');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ id, root, ...data, expires: Date.now() + 15000 }), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, file);
  return id;
}

async function handle(req, controls) {
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length !== 1 || path.relative(req.root, folders[0].uri.fsPath)) {
    throw new Error('The active workspace does not match this request.');
  }
  const uri = file => vscode.Uri.file(inside(req.root, file));
  switch (req.action) {
    case 'unity': {
      const ids = ['visualstudiotoolsforunity.vstuc', 'ms-dotnettools.csdevkit', 'ms-dotnettools.csharp'];
      const extensions = ids.map(id => {
        const ext = vscode.extensions.getExtension(id);
        return { id, version: ext?.packageJSON.version ?? null, active: !!ext?.isActive };
      });
      return { unity: fs.existsSync(path.join(req.root, 'ProjectSettings/ProjectVersion.txt')),
        solution: vscode.workspace.getConfiguration('dotnet').get('defaultSolution'),
        trusted: vscode.workspace.isTrusted, extensions };
    }
    case 'definition': {
      const doc = await vscode.workspace.openTextDocument(uri(req.file));
      const line = lineNumber(req.line) - 1, column = lineNumber(req.column) - 1;
      if (line >= doc.lineCount || column >= doc.lineAt(line).text.length) throw new Error('Position outside the document.');
      const result = await vscode.commands.executeCommand('vscode.executeDefinitionProvider',
        doc.uri, new vscode.Position(line, column));
      const locations = [];
      for (const item of result || []) {
        const target = item.targetUri || item.uri;
        const start = (item.targetSelectionRange || item.targetRange || item.range).start;
        if (target.scheme !== 'file') continue;
        let full;
        try { full = inside(req.root, target.fsPath); } catch { continue; }
        locations.push({ file: path.relative(req.root, full), line: start.line + 1, column: start.character + 1 });
      }
      return { language: doc.languageId, locations };
    }
    case 'layout': {
      const config = vscode.workspace.getConfiguration();
      const defaults = require('./package.json').contributes.configurationDefaults;
      return { layout: Object.fromEntries(Object.keys(defaults).map(key => [key, config.get(key)])) };
    }
    case 'open': return navigation.reveal(vscode, req.root, req);
    case 'context': return controls.context();
    case 'locations': return controls.locations(req.root, req.items);
    case 'search':
      await vscode.commands.executeCommand('workbench.action.findInFiles', {
        query: req.query, isRegex: false, triggerSearch: true, useExcludeSettingsAndIgnoreFiles: true,
      });
      return { query: req.query };
    case 'changes':
      await vscode.commands.executeCommand('workbench.view.scm');
      return { view: 'scm' };
    case 'diff':
      await vscode.commands.executeCommand('vscode.diff', uri(req.file), uri(req.other));
      return { file: req.file, other: req.other };
    case 'active':
    case 'selection': {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== 'file') throw new Error('Focus a local document first.');
      const file = inside(req.root, editor.document.uri.fsPath);
      const result = { file: path.relative(req.root, file), line: editor.selection.active.line + 1 };
      if (req.action === 'selection') result.text = selectedReference(req.root, editor).text;
      return result;
    }
    default: throw new Error('Unknown workspace action.');
  }
}

exports.activate = context => {
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length !== 1) return;
  const root = fs.realpathSync.native(folders[0].uri.fsPath);
  const dir = path.resolve(context.extensionPath, '../../../requests');
  if (!fs.existsSync(dir)) return;
  const controls = navigation.attach(vscode, context);
  const status = vscode.window.createStatusBarItem('dsh.workspace.selection', vscode.StatusBarAlignment.Left, 101);

  function updateStatus() {
    const editor = vscode.window.activeTextEditor;
    if (vscode.env.uiKind !== vscode.UIKind.Web ||
        !editor || editor.document.uri.scheme !== 'file' || editor.selection.isEmpty || editor.selections.length !== 1) {
      void vscode.commands.executeCommand('setContext', 'dshWorkspace.selectionReady', false);
      status.hide();
      return;
    }
    try {
      inside(root, editor.document.uri.fsPath);
      void vscode.commands.executeCommand('setContext', 'dshWorkspace.selectionReady', true);
      status.text = '$(comment) Ctrl+L → DSH';
      status.tooltip = '将当前选区追加到 DSH 草稿；不会自动发送';
      status.show();
    } catch {
      void vscode.commands.executeCommand('setContext', 'dshWorkspace.selectionReady', false);
      status.hide();
    }
  }

  async function sendSelection() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) throw new Error('请先在 VS Code Web 中选中项目代码。');
    const id = writeSelection(root, dir, editor);
    vscode.window.setStatusBarMessage('已将选区交给 DSH，等待草稿确认…', 1600);
    const receipt = path.join(dir, id + '.receipt');
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(receipt)) {
        let result;
        try { result = JSON.parse(fs.readFileSync(receipt, 'utf8')).result; } catch { result = 'failed'; }
        fs.rmSync(receipt, { force: true });
        if (result === 'accepted') vscode.window.setStatusBarMessage('已追加到 DSH 草稿，请检查后手动发送。', 3500);
        else vscode.window.showWarningMessage('DSH 没有追加这段选区，请检查当前会话或输入状态。');
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    vscode.window.showWarningMessage('没有收到 DSH 草稿回执；请检查 DSH 会话后再试。');
  }

  const commands = [
    vscode.commands.registerCommand('dshWorkspace.addSelection', () => sendSelection().catch(error => vscode.window.showWarningMessage(error.message))),
    vscode.commands.registerCommand('dshWorkspace.addFile', () => {
      try {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== 'file') throw new Error('请先打开项目内的源码文件。');
        const file = path.relative(root, inside(root, editor.document.uri.fsPath)).replaceAll('\\', '/');
        queueReference(root, dir, { title: file, text: '' });
        vscode.window.setStatusBarMessage('已将文件路径交给 DSH。', 2500);
      } catch (error) { vscode.window.showWarningMessage(error.message); }
    }),
    vscode.commands.registerCommand('dshWorkspace.openFile', async file => {
      const document = await vscode.workspace.openTextDocument(uriFor(file));
      await vscode.window.showTextDocument(document, { preview: false });
    }),
    // navigation.attach() already owns dshWorkspace.navigate; registering it twice
    // aborts activate() and prevents every bridge command (including Ctrl+L) from loading.
  ];
  function uriFor(file) { return vscode.Uri.file(inside(root, file)); }
  context.subscriptions.push(status, ...commands,
    vscode.window.onDidChangeActiveTextEditor(updateStatus),
    vscode.window.onDidChangeTextEditorSelection(updateStatus),
    vscode.workspace.onDidChangeWorkspaceFolders(updateStatus));

  let busy = false;
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!/^[a-f0-9-]{36}\.request$/.test(name)) continue;
        const file = path.join(dir, name);
        const claim = file + '.' + randomUUID();
        try { fs.renameSync(file, claim); } catch { continue; }
        let result;
        try {
          const req = JSON.parse(fs.readFileSync(claim, 'utf8'));
          if (req.expires < Date.now()) result = { ok: false, error: 'Request expired.' };
          else result = { ok: true, ...await handle(req, controls) };
        } catch (error) { result = { ok: false, error: error.message }; }
        finally { fs.rmSync(claim, { force: true }); }
        fs.writeFileSync(claim, JSON.stringify(result), { flag: 'wx' });
        fs.renameSync(claim, file + '.reply');
      }
    } catch (error) { console.error('DSH workspace bridge:', error.message); }
    finally { busy = false; }
  }
  const watcher = fs.watch(dir, (_event, name) => { if (!name || /\.request$/.test(name)) void poll(); });
  const timer = setInterval(() => { updateStatus(); void poll(); }, 1000);
  context.subscriptions.push({ dispose() { clearInterval(timer); watcher.close(); } });
  updateStatus();
  void poll();
};
