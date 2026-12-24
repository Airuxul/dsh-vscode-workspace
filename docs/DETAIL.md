# VS Code workspace for DSH

In **Plugins → VS Code workspace**, choose a DSH workspace and preview its VS Code folder. Open the workspace root or a relative subfolder, select an extension preset independently, and control code links and drag-and-drop. Save before leaving the page. Existing Unity Client projects retain their legacy mapping by default.

Start a project-scoped VS Code Web server from the DSH conversation on Windows or macOS. Use the **VS Code** button beside the Composer to open it in DSH’s built-in right Sidebar Browser. The repository contains both sides of the integration: the DSH bundle (host tool/routes and browser-side client) and the VS Code Web bridge extension installed into each project-scoped server.

In VS Code Web, select code and press **Ctrl+L**. The bridge captures the project-relative file, line range, language, and selected text. DSH appends one atomic native reference chip labelled `filename Lstart-end`; its registered reference codec expands the chip to an `@absolute/path` mention and a language-tagged fenced code block when the user submits the draft. Nothing is sent automatically.

Files and folders can also be dragged from the VS Code Explorer to the DSH conversation. DSH’s native external-file drop only understands OS `Files`, while VS Code emits internal transfer types and local `vscode-remote://` URIs. The client captures those resources inside the webview, accepts the drop on the DSH side, and asks the Host to validate that each path exists inside the current workspace before inserting native file/folder reference chips.

On Desktop, the client temporarily suspends DSH shortcut interception while VS Code has focus. Returning to DSH or hiding the editor restores interception without changing saved bindings. On macOS you can also press **Cmd+L**. The command `DSH: 将选中代码添加到草稿` is available from the Command Palette.

Sessions in the same workspace share an editor. Save your work before switching windows: a new editor may replace the previous server and interrupt terminals or debugging. A server started by the sidebar is normally reclaimed 30 seconds after its last page closes. Use `start` to keep it running until an explicit `stop`.

The plugin uses DSH’s authenticated local API and native Composer API. Selection payloads are limited to 32,768 UTF-16 code units and expire after 15 seconds. The VS Code server binds to loopback and uses a per-project connection token. The authenticated address stays inside the DSH Client and Browser, not in the model-visible tool result. DSH’s Browser retains its tab URL as local UI state; stopping the server removes the token, and a later start generates a new one. The first server start requires acceptance of Microsoft’s VS Code Server license. Windows requires Microsoft VS Code’s `bin` directory on PATH. macOS finds Microsoft’s standalone CLI at `~/.vscode/cli/code`, on PATH, or in the standard `/Applications/Visual Studio Code.app` installation.

The Browser tab is provided by DSH. In DSH profiles where the built-in right Sidebar Browser is disabled, enable that shipped feature before opening VS Code Web.
