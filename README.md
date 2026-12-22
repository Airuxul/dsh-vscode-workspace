# DSH VS Code Web 工作区

在 DSH 右侧栏打开当前项目的 VS Code Web，把文件、文件夹或选中代码作为原生引用加入草稿。插件不会自动发送消息。

## 构建和安装

运行环境：Windows、微软 VS Code（`bin` 在 PATH 中）、启用了右侧栏 Browser 的 DSH。开发使用 Node.js 24 和 npm；构建产物不依赖第三方 npm 运行库。接口按 DSH 0.3.0-rc.4 核对。

```sh
npm ci
npm run verify
```

`verify` 依次运行严格类型检查、Node 测试、esbuild 打包和入口检查。`dist/` 不进 Git，首次安装或更新源码后必须重新构建。然后在 DSH **Plugins → Add plugin** 选择仓库根目录。更新前先保存 VS Code 工作并停止旧服务；重新安装后再执行 `start`，确保项目内桥接扩展同步。

## 使用

1. 在目标会话调用 `dsh_vscode_workspace`，`action: "start"`。首次使用需先明确接受 [Microsoft VS Code Server 许可](https://aka.ms/vscode-server-license)，之后才可传 `acceptLicense: true`。启动时可能下载 VS Code Server 和预设扩展。
2. 点击输入框旁的 **VS Code**。按钮和草稿只使用当前会话目录；若工具显式传入不同的 `root`，请切到相应工作目录的会话。传入 Unity 父目录时会识别其 `Client` 子项目。
3. 在项目文件中选中代码，按 **Ctrl+L**，或从编辑器右键菜单选择 **DSH: 将选中代码添加到草稿**。也可以点击状态栏文件名，或从桌面端 VS Code 资源管理器拖放文件和文件夹到输入区。提交前请检查草稿。
4. 保存工作后使用 `stop`。它会终止服务进程树并移除连接令牌，不会删除预设或已安装扩展。

Windows 桌面端聚焦 VS Code 时，插件临时解除 DSH 对 Ctrl+B 和 Ctrl+P 的绑定，失焦后恢复原配置。其他快捷键不变。

Bridge 按项目将用户级颜色主题、文件图标主题、侧边栏位置、字体、字号、自动换行、缩略图、行号和缩进设置保存到 `%LOCALAPPDATA%/DshVscodeWorkspace/<项目标识>/editor-preferences.json`。启动时仅补回缺失的值，在用户设置中重置即可删除对应记录。不会写入项目配置，也不会同步整个浏览器存储。

## 工具操作

- `start`、`status`、`stop`：管理本地服务器。`profile` 不带 `choice` 查看预设，指定 `auto`、`unity`、`dotnet`、`web`、`python`、`review` 可切换。切换扩展集前先停止服务。
- `open`（`file`、可选 `line`）、`definition`（`file`、`line`、`column`）、`diff`（`file`、`other`）、`search`（`query`）、`locations`（`items: [{file,line}]`，1–30 项）：使用项目相对路径，行列从 1 开始。
- `active`、`selection`、`context`、`changes`、`layout`、`unity`：查看编辑器上下文、源码管理、布局或 Unity 状态。编辑器操作需要在右侧栏中打开对应工作区。

## 模块和边界

| 源码 | 责任 | 构建入口 |
| --- | --- | --- |
| `src/host` | 工具、所有者 RPC、工作区互斥和文件通信 | `dist/host.js` |
| `src/host/server` | 异步进程、许可、预设、扩展安装 | 合入 Host |
| `src/client` | Composer、引用编解码、WebView 拖放、旧快捷键恢复 | `dist/client.js` |
| `src/bridge` | VS Code 命令、导航、选区和队列监听 | `dist/bridge/extension.cjs` |
| `src/shared` | 命令协议、选区期限、真实路径边界 | 按需打包 |

新增编辑器操作时，先调整 `src/shared/protocol.ts`，再完善 Host 参数校验、Bridge 执行器和测试。仅修改 UI 时运行 `npm run build` 重新生成客户端。`npm run format` 统一源码格式。

Host 和 Client 使用 DSH 认证的 `/api` RPC 通道，Host 限制为 owner 并从会话解析目录。VS Code Server 只监听 `127.0.0.1`；带令牌的 URL 只经打开操作交给客户端，不在工具输出中返回。Browser 可能将该地址保留在本机界面状态中。

工作区数据存放在 `%LOCALAPPDATA%/DshVscodeWorkspace`。每个项目独立管理状态、令牌、日志和队列；预设只切换服务数据和扩展目录。Host 在安装时将固定队列路径写入扩展清单。选区最多 32,768 个 UTF-16 代码单元，有效期 15 秒，认领租约 5 秒，仅原会话可续租。多个会话打开同一目录时，共享该项目服务和队列；请在目标会话中操作。

自动化测试不启动微软服务。发布前还需手动验证启动和停止、切换非基础预设、Ctrl+L、拖放带空格的目录、切换会话和刷新 WebView。
