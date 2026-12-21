const path = require('node:path');
const { inside, lineNumber } = require('./paths.cjs');

function positions(root, values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 30) throw Error('Expected 1–30 locations.');
  return values.map(({file,line}) => ({
    file: path.relative(root, inside(root, file)), line: lineNumber(line)
  }));
}

function enclosing(symbols, cursor, kinds) {
  let best;
  function visit(nodes) {
    for (const node of nodes || []) {
      const range = node.range || node.location?.range;
      if (!range?.contains(cursor)) continue;
      if (kinds.includes(node.kind) && (!best || best.range.contains(range))) best = {name:node.name,range};
      visit(node.children);
    }
  }
  visit(symbols);
  return best;
}

function references(file, cursor, selection, method) {
  const items = [];
  const push = (kind, label, range) => {
    const line = range.start.line + 1;
    const end = Math.max(line, range.end.line + (range.end.character ? 1 : 0));
    const location = file.replaceAll('\\','/') + ':' + line + (end === line ? '' : '-' + end);
    items.push({ kind, label, text: location + (kind === 'method' ? ' · ' + label : '') });
  };
  if (!selection.isEmpty) push('selection', '选区', selection);
  if (method) push('method', method.name, method.range);
  push('file', path.basename(file), { start:cursor, end:cursor });
  return items;
}

function attach(vscode, context) {
  const {window, workspace, commands, SymbolKind} = vscode;
  const bar = window.createStatusBarItem('dsh.reference',vscode.StatusBarAlignment.Left, 99);
  bar.name = '追加文件路径到 DSH 草稿';
  bar.command = 'dshWorkspace.addFile';
  const links = window.createStatusBarItem('dsh.locations',vscode.StatusBarAlignment.Left,100);
  links.name = 'DSH 修改位置';
  links.command = 'dshWorkspace.navigate';
  let targets = [];
  function current() {
    const editor = window.activeTextEditor;
    const folders = workspace.workspaceFolders;
    if (!editor || editor.document.uri.scheme !== 'file' || folders?.length !== 1) return;
    const root = folders[0].uri.fsPath;
    try {
      const file = path.relative(root, inside(root, editor.document.uri.fsPath));
      return { editor, file };
    } catch { return; }
  }
  async function choices() {
    const state = current();
    if (!state) return [];
    const {editor, file} = state;
    const {document, selection} = editor;
    const rev = document.version;
    const symbols = await commands.executeCommand('vscode.executeDocumentSymbolProvider', document.uri).catch(()=>[]);
    if (window.activeTextEditor !== editor || document.version !== rev || !editor.selection.isEqual(selection)) return [];
    const method = enclosing(symbols,selection.active,[SymbolKind.Method,SymbolKind.Function,SymbolKind.Constructor]);
    return references(file,selection.active,selection,method);
  }
  function update() {
    const state = current();
    if (!state) { bar.hide(); return; }
    const name = path.basename(state.file);
    bar.text = '$(code) ' + name;
    bar.tooltip = '点击追加文件路径到 DSH 草稿\n' + state.file.replaceAll('\\','/');
    bar.show();
  }
  async function navigate() {
    let chosen = targets[0];
    if (targets.length > 1) {
      const pick = await window.showQuickPick(targets.map(t=>({
        label:path.basename(t.file)+':'+t.line, description:path.dirname(t.file), target:t
      })),{placeHolder:'跳到本次修改的源码', matchOnDescription:true});
      chosen = pick?.target;
    }
    if (!chosen) return;
    const root = workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root || path.relative(root,chosen.root)) throw Error('工作区已切换');
    await reveal(vscode, root, chosen);
  }
  context.subscriptions.push(bar,links,
    window.onDidChangeActiveTextEditor(update),
    window.onDidChangeTextEditorSelection(update),
    workspace.onDidRenameFiles(update),
    workspace.onDidChangeWorkspaceFolders(()=>{targets=[];links.hide();update()}),
    commands.registerCommand('dshWorkspace.navigate',navigate));
  update();
  return {
    async context() { return { items:await choices() }; },
    locations(root, values) {
      const checked = positions(root,values);
      targets = checked.map(t=>({...t,root}));
      links.text = '$(go-to-file) 修改位置 ' + targets.length;
      links.tooltip = targets.map(t=>t.file+':'+t.line).join('\n');
      links.show();
      return { count: targets.length };
    }
  };
}

async function reveal(vscode,root,target) {
  const {file,line} = positions(root,[target])[0];
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(inside(root,file)));
  if (line > doc.lineCount) throw Error('Line exceeds file length.');
  const range = doc.lineAt(line - 1).range;
  const editor = await vscode.window.showTextDocument(doc, { preview:false });
  editor.selection = new vscode.Selection(range.start,range.start);
  editor.revealRange(range,vscode.TextEditorRevealType.InCenter);
  return {file,line};
}
module.exports = { attach, reveal, positions, enclosing, references };
