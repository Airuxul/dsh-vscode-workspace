# DSH VS Code Web 工作区

为 DSH 增加本机 VS Code Web 工作区体验：在会话工作区启动或复用 VS Code Server，通过 Composer 旁的 **VS Code** 按钮在 DSH 右侧栏 Browser 打开；在编辑器中选中项目代码后按 **Ctrl+L**，文件相对路径、行号和选区会追加到当前 DSH 草稿。引用进入草稿后由用户检查并手动发送。

## 使用

1. 安装本仓库根目录的 DSH bundle `@local/dsh-vscode-workspace`。
2. 在目标 DSH 会话中调用 `dsh_vscode_workspace`，`action: "start"`；`root` 可省略以使用该 Session 的工作目录，也可传入绝对项目路径。
3. 点击 Composer 左侧的 **VS Code** 按钮，在右侧栏打开本地 VS Code Web。
4. 在项目文件中选中代码，按 **Ctrl+L**。VS Code 状态栏和 DSH Composer 会显示传递状态；只追加草稿，不会自动发送。DSH 草稿里显示为一个原生引用芯片，例如 `ViewController.cs L15-17`，文件图标加文件名和行范围，一行即可读完。芯片通过插件的 `dsh-vscode-code` 引用源保存代码并在提交时序列化；模型仍收到 `@绝对路径` 和带语言标记的围栏代码块。VS Code Web 容器默认处于受限模式，桥接扩展声明支持受限工作区，不要求先授予工作区信任。

同一工具支持 `status`、`stop`、`open`、`search`、`changes`、`diff`、`definition`、`context`、`selection`、`active`、`layout`、`unity` 和 `profile` 操作。`open`、`search`、`diff`、`definition`、`profile` 按工具参数读取路径或设置预设。

## 快捷键边界

Windows 桌面端的 DSH 快捷键在 Electron 主进程的 `before-input-event` 阶段优先于内嵌页面，DSH 没有按 webview 区分的绑定。插件因此按焦点隔离键盘归属：

- 焦点在这个项目的 VS Code Web 页面内时，暂时停用 DSH 的可配置快捷键，所有按键交给 VS Code，包括 `Ctrl+P` 快速打开、`Ctrl+B`、`Ctrl+T`、`Ctrl+W` 等。
- 焦点回到 DSH 会话、输入框或其他页面时，恢复原来的 DSH 快捷键；`Ctrl+P` 仍打开 DSH 文件页，用户自定义的 DSH 键位也原样恢复。
- 临时停用的 DSH 绑定及原值记录在本机渲染进程的租约中。插件被卸载、热重载或上次退出时焦点仍在 VS Code，下一次加载会恢复遗留绑定，不会永久改掉 DSH 的全局快捷键。

## 文件拖放

VS Code 资源管理器拖出文件时写入的是 `ResourceURLs`、`CodeFiles`、`application/vnd.code.uri-list` 等 VS Code 内部类型，而 DSH 的通用外部文件拖放只识别操作系统的 `Files` 或 DSH 自己的拖拽令牌，因此直接拖不会生效。

插件在 VS Code WebView 内捕获这些资源信息，并在 DSH 侧接管拖放到会话输入区的事件：显示落点提示，把路径交给 Host 校验是否属于当前项目，再把通过校验的文件或文件夹作为原生引用芯片追加到 DSH 草稿。支持一次拖入多个文件。只处理当前打开的 VS Code 工作区页面；普通系统文件拖放仍由 DSH 原生逻辑处理。

## 组成

- DSH bundle：注册 `dsh_vscode_workspace` 工具、本机 DSH API 路由和 Composer 按钮。
- VS Code Web 扩展：按项目安装到独立的 VS Code Server 数据目录，提供 Ctrl+L、文件引用和工作区导航。
- DSH 右侧栏 Browser：使用 DSH 内置浏览器承载 VS Code Web。

VS Code Server 只绑定 `127.0.0.1`，每个项目使用独立连接令牌和工作区数据目录。连接令牌仅从经过 DSH 身份验证的本机 API 返回给当前 DSH 客户端，不放入模型可见的工具结果；DSH Browser 会把已打开的地址保存在本机界面状态中。停止服务会删除令牌，下次启动时重新生成。选区大小上限为 32,768 个 UTF-16 代码单元，请求在 15 秒后过期。VS Code 扩展只允许与当前工作目录匹配的单文件夹 Web 工作区传递项目内文件。

首次启动 VS Code Server 需要接受微软许可。启动器不会自动接受；若当前计算机尚未记录许可接受状态，启动操作会返回许可提示。

## 预设

自动识别 Unity、.NET、Web 和 Python 工程，并安装相应的 VS Code 扩展组。用户可通过 `profile` 操作选择 `auto`、`unity`、`dotnet`、`web`、`python` 或 `review`。项目自己的 VS Code 设置优先于插件的默认布局设置。

## 本地安装

在 DSH 的 **Plugins** 页面使用 **Add plugin**，选择本仓库目录。VS Code Web 扩展由 bundle 在各项目的 Server 数据目录中同步，无需修改微软 VS Code 安装目录。
