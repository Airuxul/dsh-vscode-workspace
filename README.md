# DSH VS Code Web 工作区

在 DSH 右侧栏打开当前项目的 VS Code Web，把文件、文件夹或选中代码作为原生引用加入草稿。插件不会自动发送消息。

## 构建和安装

运行环境：Windows 或 macOS、微软 VS Code（`code` 在 PATH 中；macOS 也会查找 `~/.vscode/cli/code` 和标准应用安装路径）、启用了右侧栏 Browser 的 DSH。开发使用 Node.js 24 和 npm；构建产物不依赖第三方 npm 运行库。接口从 DSH 0.3.0-rc.3 起兼容。

```sh
npm ci
npm run verify
```

`verify` 依次运行严格类型检查、Node 测试、esbuild 打包和入口检查。`dist/` 不进 Git，首次安装或更新源码后必须重新构建。然后在 DSH **Plugins → Add plugin** 选择仓库根目录。更新前先保存 VS Code 工作并停止旧服务；重新安装后再执行 `start`，确保项目内桥接扩展同步。

为避免本地链接的插件热更新时反复拉起扩展宿主，构建会跳过内容未变的文件。有变更且发现仍在运行的插件服务或项目操作时，构建会中止写入；可继续运行 `npm run check` 和 `npm test`。保存编辑器工作并停止对应的服务后再构建。

## 使用

1. 在目标会话调用 `dsh_vscode_workspace`，`action: "start"`。首次使用需先明确接受 [Microsoft VS Code Server 许可](https://aka.ms/vscode-server-license)，之后才可传 `acceptLicense: true`。启动时可能下载 VS Code Server 和预设扩展。Windows 使用 `code-tunnel`；macOS 使用微软 VS Code 的 `code` CLI。
2. 点击输入框旁的 **VS Code**。按钮、草稿、代码跳转和工具均使用当前会话工作目录对应的项目。若工具显式传入不同的 `root`，请切到相应工作目录的会话。
3. 在项目文件中选中代码，按 **Ctrl+L**（macOS 也可用 **Cmd+L**），或在命令面板中运行 **DSH: 将选中代码添加到草稿**。也可以点击状态栏文件名，或从桌面端 VS Code 资源管理器拖放文件和文件夹到输入区。提交前请检查草稿。
4. 保存工作后使用 `stop`。它会终止服务进程树并移除连接令牌，不会删除预设或已安装扩展。

## 工作区设置

在 **插件 → VS Code 工作区** 选择 DSH 工作区，检查实际打开路径和扩展列表，点击 **保存设置**。无需启动服务即可配置。设置保存在本机插件数据目录，不修改项目文件，也不改变 DSH 会话的工作目录。

- **打开目录**：新工作区默认使用根目录。选择「指定子目录」可输入 `apps/web`、`Client` 等相对路径，输入 `/` 后显示下一级候选。每次打开都会重新检查真实路径；目录已移走时请修正设置，不会自动切到其他项目。旧版已用过 Unity `Client` 且根目录没有预设记录时，默认沿用兼容模式；也可显式固定到 `Client` 或根目录。
- **扩展预设**：根据实际打开目录自动识别，或手动选择轻量阅读、Unity、.NET、Web、Python 及本机自定义预设。同一目标目录共享预设。切换预设前请保存工作、关闭对应标签并确认停止服务；保存设置本身不会停止服务或安装扩展。若确认前实例已被替换，需刷新设置并重新确认。
- **聊天集成**：代码链接和文件拖放可分别关闭，不影响 Ctrl+L。恢复默认值会选择工作区根目录、自动预设并开启两个选项，保存后才生效。
- **切换项目**：先保存并关闭旧标签，按需停掉旧服务。保存后，旧标签不再与当前草稿和代码跳转同步。再次点击 **VS Code** 打开新目录。

**单项目单实例**：按映射后的真实路径区分项目。同一工作区的会话共享页面；切换标签、查询状态或重复点击已打开的编辑器不重启。新页面需要接管时，先停止该项目旧的 VS Code Web 服务，再启动替代服务。旧编辑器的终端、调试任务和语言服务会中断，跨窗口接管前请先保存工作。macOS 还会核对项目专用的令牌文件路径并清理遗留进程组；上个进程组未退出时拒绝继续接管。支持 `--reconnection-grace-time` 的 macOS 缓存服务使用 15 秒重连窗口，初次下载或旧版 CLI 仍按微软默认值处理。

点击按钮自动启动的服务，在最后一个共享页面释放后延迟 30 秒回收；只切换会话或隐藏侧栏不回收。未挂载过页面的自动启动服务在 2 分钟后回收。项目繁忙时会延迟重试，每次取得锁后重新核对实例。需要保留后台终端时先显式执行 `start`，用完执行 `stop`。若旧标签已失效，请从当前会话重新点击 **VS Code**；过期的接管请求不会关闭新页面。

macOS 启动、停止或替换服务时会清理该项目专属扩展目录中的残留 Roslyn 和 CSDevKit，优先等待自行退出。运行期间不定时采样内存，不因内存占用而中断终端或调试。

Unity 工程使用 C# Dev Kit 时，插件在该 VS Code Web 服务的子进程环境中为 `DefaultItemExcludes` 追加工程绝对路径，避免 NuGet 后台扫描为每个项目重复枚举 `Library`、`Temp`、`Assets`、`Packages`、`Logs`、`UserSettings`、`HybridCLRData`。未指定 `Configuration` 时以 `Debug` 初始化，让 Unity 项目在导入 SDK 前就能定位 `Temp/obj/Debug` 中的依赖清单。不改工程文件或全局环境，不关闭包检查。Unity 生成的显式源码和引用仍会加载；该服务内的终端也会继承这些设置，依赖上述目录隐式通配符的自定义 SDK 项目可改用 .NET 预设。

macOS 可在已接受许可、已有本地服务缓存和命令行开发工具时运行 `DSH_TEST_WEB_TAKEOVER=1 node --test tests/takeover.test.ts`，用两个临时空项目与轻量模拟进程验证接管、跨项目隔离和残留回收。常规测试不启动微软服务。

macOS、Windows 和 Linux 桌面端聚焦内嵌 VS Code 时，插件临时暂停 DSH 原生快捷键拦截，由 VS Code 按当前上下文解析按键；焦点回到 DSH 或面板隐藏后恢复拦截。平台策略通过统一的桌面焦点策略分派。切换焦点不会修改快捷键配置，系统保留键和 VS Code Web 自身限制仍然适用。

VS Code Web 的 User 设置存放在浏览器侧，Remote 设置则位于服务端 `data/Machine/settings.json`。Bridge 通过 `vscode-userdata:` 接口将完整 User `settings.json` 与 `keybindings.json` 备份到工作区数据目录的 `<项目标识>/user/`；服务重启或浏览器 Origin 变化后，只在 User 文件缺失或为空时恢复，不覆盖非空的现有用户配置。服务端口按项目分配并持久复用，让浏览器 Origin 尽量保持稳定；端口被其他进程占用时会选择并保存下一个可用端口。
旧版 `editor-preferences.json` 仍作为兼容回退；其中按项目保存的主题、侧边栏位置、字体、字号、自动换行、缩略图、行号和缩进偏好仅补回缺失值，不写入项目配置，也不覆盖用户已有的非空 User 设置。

桌面端的侧栏浏览器分区在 DSH 退出后会被清空。插件按项目和侧栏存储身份，在项目数据目录的 `folders-<标识>.json` 记录 VS Code 已明确授予的目录信任，只匹配项目本身及符合下述条件的直接父仓库。首次仍由 VS Code 询问；在「管理工作区信任」中移除对应条目会同步撤销备份。客户端在本地记录尚未确认的变更；存在该标记时跳过旧备份恢复。只在新分区初始化时恢复，不覆盖已有的信任数据库；不支持的存储格式会回退到 VS Code 自己的提示。实现针对 VS Code Web 1.151 的 `global-shared` 存储格式。

Unity `Client` 自身无 `.git`、直接父目录有 `.git` 时，项目专属 Bridge 默认将 `git.openRepositoryInParentFolders` 设为 `always`。仍需通过 VS Code 的仓库信任检查，显式配置优先；不改全局 Git 路径或项目文件。

## 工具操作

- `settings`：省略 `settings` 参数查看当前目录映射、预设和运行状态。传入 `settings: {mode: 'custom', directory: 'apps/web', preset: 'web', links: true, drop: false}` 等修改指定项；`mode` 也可以为 `root` 或旧版 `auto`。`root` 参数指 DSH 工作目录，映射只解析一次。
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

Host 和 Client 使用 DSH 认证的 `/api` RPC 通道，Host 限制为 owner 并从会话解析目录。VS Code Server 只监听 `127.0.0.1`；项目端口保存在本机项目数据中，带令牌的 URL 只经打开操作交给客户端，不在工具输出中返回。User 设置与快捷键由 Bridge 从 VS Code User Data 虚拟文件复制到项目独立的本机备份；其他浏览器 IndexedDB 状态仍由 VS Code Web 自身管理。

工作区数据目录为 macOS 的 `~/Library/Application Support/DshVscodeWorkspace` 或 Windows 的 `%LOCALAPPDATA%/DshVscodeWorkspace`。每个项目独立管理状态、令牌、日志和队列；预设只切换服务数据和扩展目录。Host 在安装时将固定队列路径写入扩展清单。选区最多 32,768 个 UTF-16 代码单元，有效期 15 秒，认领租约 5 秒，仅原会话可续租。多个会话打开同一目录时，共享该项目服务和队列；请在目标会话中操作。

### 平台适配

- Host 在 `src/host/server/platform.ts` 注册 `ServerPlatformStrategy`，由 `instance()` 为每个工作区选择一次。在 `platform/macos.ts` 或 `platform/windows.ts` 实现目录、可执行文件、启动方式和进程回收；项目互斥、许可、端口分配与接管顺序留在公共流程。构建保护也使用同一注册表。
- `src/shared/path-style.ts` 不依赖 Node。Host 按工作区策略确定路径大小写，客户端按收到的路径格式处理拖放和引用，不根据浏览器操作系统猜测远端路径。
- `src/client/recovery.ts` 单独按桌面平台选择快捷键策略。各桌面共用聚焦与释放逻辑，仅 Windows 处理旧版 Windows 快捷键恢复。桌面平台支持不代表本机能启动服务。

发布前还需手动验证启动和停止、切换非基础预设、Ctrl+L、拖放带空格的目录、切换会话和刷新 WebView。
