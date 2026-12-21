# VS Code workspace for DSH

Start a project-scoped VS Code Web server from the DSH conversation. Use the **VS Code** button beside the Composer to open it in DSH’s built-in right Sidebar Browser. The repository contains both sides of the integration: the DSH bundle (host tool/routes and browser-side client) and the VS Code Web bridge extension installed into each project-scoped server.

In VS Code Web, select code and press **Ctrl+L**. The bridge captures the project-relative file, line range, language, and selected text. DSH appends one atomic native reference chip labelled `filename Lstart-end`; its registered reference codec expands the chip to an `@absolute/path` mention and a language-tagged fenced code block when the user submits the draft. Nothing is sent automatically.

Files and folders can also be dragged from the VS Code Explorer to the DSH conversation. DSH’s native external-file drop only understands OS `Files`, while VS Code emits internal transfer types and local `vscode-remote://` URIs. The client captures those resources inside the webview, accepts the drop on the DSH side, and asks the Host to validate that each path exists inside the current workspace before inserting native file/folder reference chips.

On Windows Desktop, DSH’s native shortcut handler takes precedence over embedded webviews. While keyboard focus is inside this project’s VS Code webview, the client temporarily parks DSH’s configurable shortcuts in a local lease and restores the exact prior overrides/defaults when focus returns to DSH. The lease is recovered after hot reload or an interrupted exit. The shortcut reference and editor rendering stay inside VS Code while focused; normal DSH shortcuts (including `Ctrl+P` opening the DSH files page) work again outside it.

The plugin uses DSH’s authenticated local API and native Composer API. Selection payloads are limited to 32,768 UTF-16 code units and expire after 15 seconds. The VS Code server binds to loopback and uses a per-project connection token. The authenticated address stays inside the DSH Client and Browser, not in the model-visible tool result. DSH’s Browser retains its tab URL as local UI state; stopping the server removes the token, and a later start generates a new one. The first server start requires acceptance of Microsoft’s VS Code Server license.

The Browser tab is provided by DSH. In DSH profiles where the built-in right Sidebar Browser is disabled, enable that shipped feature before opening VS Code Web.
