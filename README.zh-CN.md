<p align="center">
  <img src="./assets/prod/exodus-prod-web-icon-192x192.png" width="80" height="80" alt="Exodus" />
</p>

<h1 align="center">Exodus</h1>

<p align="center">一间与 AI 邻伴共用的数字书房。<br />日常安静相处，需要时展开成完整工作台。</p>

<p align="center"><a href="./README.md">English</a> · <strong>简体中文</strong></p>

<p align="center"><a href="#快速入门">快速入门</a> · <a href="#与-bot-长期相处">Bot</a> · <a href="#核心能力">核心能力</a> · <a href="#文档索引">文档索引</a></p>

> Exodus 仍处于早期实测阶段。可以从源码运行，也可按开发手册构建桌面端安装包。正式发布尚在准备中。

<p align="center">
  <img src="./assets/readme/shared-space.webp" width="100%" alt="桌面书房与手机日常对话" />
</p>

Exodus 面向个人长期使用。它不是一个聊完即弃的对话框，也不要求每次使用 AI 都打开工程 IDE。Bot 有持续的身份、对话和本地工作空间；人在同一张书桌上读写、思考、处理事项，与多个 Bot 协作，或者按需使用代码、文件、终端和 Git 工具。

### 共同的日常

<p align="center">
  <img src="./assets/readme/shared-activity.webp" width="100%" alt="桌面顶部通讯录灵动岛与手机收件箱" />
</p>

通讯录可停靠在桌面顶部或底部；收件箱汇集环境与工作的动态。

### 同一空间，也是一张工作台

<p align="center">
  <img src="./assets/readme/shared-workbench.webp" width="100%" alt="项目架构 Markdown 文件专注模式、独立 Composer 与手机 Bot 目录" />
</p>

打开真实项目里的 Markdown 文档，进入专注模式，独立 Composer 仍可随时展开。

<p align="center"><sub>以上为本地演示环境中真实运行的桌面 Web 和移动端界面，搭配印象派油画背景及展示设备外框。</sub></p>

## 与 Bot 长期相处

<p align="center">
  <img src="./apps/web/src/assets/avatars/painted/atlas/xi-poster.webp" width="15%" alt="Xi" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/noah-poster.webp" width="15%" alt="Noah" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/mira-poster.webp" width="15%" alt="Mira" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/finn-poster.webp" width="15%" alt="Finn" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/ren-poster.webp" width="15%" alt="Theo" />
</p>

<p align="center">
  <img src="./apps/web/src/assets/avatars/painted/atlas/ada-poster.webp" width="15%" alt="Ada" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/arun-poster.webp" width="15%" alt="Arun" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/clara-poster.webp" width="15%" alt="Clara" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/ellis-poster.webp" width="15%" alt="Ellis" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/nila-poster.webp" width="15%" alt="Nila" />
</p>

十位新手绘邻伴有不同年龄、面孔与气质。每位都有多种发型、五套服装，以及可独立调整的肤色、发色、衣服颜色和配饰；可直接通过图片挑选，也可以上传自己的头像。首次引导、新建 Bot 和外观设置使用同一套视觉衣柜。

![首次引导与新建 Bot 的视觉衣柜：服装、颜色、眼镜、耳饰和发饰](./assets/readme/companions-zh.webp)

肖像在思考、等待、关注、空闲和休息时呈现不同动作。大型动作由绘制关键帧组成；没有匹配当前发型、衣着或饰物的动作时，保留已选外观，以局部表情代替，避免突然换脸、换装。列表中的小头像不必持续播放动画，也尊重系统减少动态效果的设置。

## 核心能力

- **长期对话与协作**：与每位 Bot 保持逻辑连续的私聊（`Main`），用 `Room` 组织多 Bot 讨论，由 Coordinator 协调；用 `Fork` 展开同身份的探索，用独立 `Worker` 在后台执行任务。
- **事项与日常文档**：跨对话、跨 Bot 推进一件事，不必先建仓库。文档归档在本地普通文件夹，可在工作台或文件管理器中打开。
- **环境、收件箱与自动工作**：本地文件、PR、Issue、Webhook、日历、邮件与新闻通过独立于 Bot 的环境观察汇入共享事实层；授权后的 `Automation` 与持久 `Workflow` 可在后台执行，活动与结果可回看。Bot 可以在对话中提出结构化工作流与自动化方案，由用户确认后登记或启用。
- **按需展开的工程工作台**：自由分屏、文件与文档、终端、Git / Diff / PR、浏览器预览和设备工具。项目访问权限按 Bot 授予，Worker 有独立执行边界。
- **本地优先、多端多机**：Effect + SQLite 本地 Host 与 Pi Agent 运行时，统一支撑 Windows、macOS、Linux 桌面端、浏览器和 Capacitor Android 客户端；支持本地配对、SSH 与 Tailscale。Windows 原生桌面构建不依赖 WSL。
- **为每天使用打磨**：中英双语、本地字体、语音输入与朗读、Grove / Ember / Ocean / Dark 主题，并支持自定义主题。

## 快速入门

目前请从源码运行或参照[开发与构建手册](./docs/development.md#desktop-artifacts)自行构建安装包。正式发布后，Windows 原生版计划使用 `Exodus-<version>-<arch>.exe`，内置 Exodus Linux 运行时的独立离线版使用 `Exodus-<version>-wsl2-<arch>.exe`。使用 WSL2 需预先配置 WSL2 和 Linux 发行版，Exodus 不会自行安装它们。

### 环境准备

Exodus 使用 [Vite+](https://viteplus.dev/guide/)（`vp`），它会自动提供 [`pins.json`](./pins.json) 锁定的 Node 运行时（`26.13.1`）与包管理器（`pnpm 12.14.0`），无需单独安装 Node。

安装 `vp`：

```sh
# macOS / Linux / WSL
curl -fsSL https://vite.plus | bash
```

```powershell
# Windows (PowerShell)
irm https://vite.plus/ps1 | iex
```

> **可选依赖**：首次启动时若本机已安装 [Rust](https://rust-lang.org/install)，会自动编译原生宿主机资源监控模块（`native/resource-monitor`）；未安装 Rust 也可正常启动开发服务（仅停用进程资源遥测）。

### 1. 克隆仓库并安装依赖

```sh
git clone https://github.com/tdwhere123/Exodus.git
cd Exodus
vp i
```

Windows 环境建议在克隆时开启长路径支持：

```powershell
git clone -c core.longpaths=true https://github.com/tdwhere123/Exodus.git
```

### 2. 启动本地服务

```sh
vp run dev
```

命令会同时启动本地后端与 Web 客户端。**请直接打开终端输出的配对链接（pairing URL）**——新浏览器直接访问裸 `localhost` 不会自动完成鉴权。

### 3. 配置模型提供商

进入界面后，打开 **设置 → 模型** 配置你常用的模型提供商与密钥（底层由 **Pi** 运行时驱动，支持多家模型提供商），即可开始与你的第一位 Bot 交流。

### 常用运行方式

```sh
vp run dev             # 本地后端 + Web 客户端
vp run dev:desktop     # Electron 桌面端
vp run dev:server      # 仅启动本地后端
vp run dev:web         # 仅启动 Web 客户端
vp run dev --share     # 通过 Tailscale 发布并生成配对链接，便于跨设备或移动端测试
```

### 本地数据隔离

所有运行数据均保存在本地且相互隔离：

- 常规克隆目录默认使用 `~/.exodus-release/dev`（默认端口：Web `6877`，服务端 `14877`）。
- Git 关联工作树（worktree）会自动隔离到各自的 `.exodus/userdata`。
- 可随时通过 `--home-dir <路径>`（例如 `vp run dev --home-dir /tmp/exodus-dev`）或设置 `EXODUS_HOME` 指定独立数据目录。

## 目录结构

| 路径                                            | 职责                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `apps/server`                                   | 基于 Effect 的本地服务端、SQLite 持久化、Pi 编排、人格存储与 HTTP/WS/MCP/CLI 传输层            |
| `apps/web`                                      | React 19 + Vite + TanStack Router 前端界面、桌面渲染进程与 Capacitor Android 客户端            |
| `apps/desktop`                                  | Electron 桌面宿主、打包资源、原生辅助模块与自动更新                                            |
| `packages/contracts`                            | 线缆协议与 Effect/Schema 领域契约                                                              |
| `packages/client-runtime`                       | 唯一的客户端状态投影、连接监督与 RPC 命令运行时                                                |
| `packages/shared`                               | 共享领域原语、发布辅助工具与运行时守卫                                                         |
| `packages/providers/*`                          | Provider 核心抽象、Pi 运行时集成与测试回放框架                                                 |
| `packages/connectors/*`                         | 环境连接器（`calendar`、`issue`、`mail`、`news`、`pull-request`、`webhook`）                   |
| `packages/observation-core`、`preview-core`     | 共享环境观察引擎与浏览器预览原语                                                               |
| `packages/source-control/*`、`issue-trackers/*` | Git 托管平台（GitHub、GitLab、Bitbucket、Forgejo、Azure DevOps）与议题追踪集成                 |
| `packages/ssh`、`tailscale`、`secret-providers` | 跨主机 SSH 执行、Tailnet 传输与外部密钥提供方                                                  |
| `native/*`                                      | 原生辅助模块（`resource-monitor`、`apple-speech`、Linux 窗口采集、`browser-secret`、终端仿真） |
| `scripts/distribution`                          | 桌面安装包（`.exe`、`.dmg`、`.AppImage`）与发行构建脚本                                        |

## 构建与校验

### 日常校验

```sh
vp run typecheck              # 全工作区类型检查
pnpm check:changed            # 快速变更门禁（格式、Lint、Knip、结构守卫、受影响类型检查与测试）
vp test run <test-files>      # 定向运行单个或多个测试文件
```

### 客户端打包

```sh
pnpm dist:desktop:win:x64                  # Windows NSIS 安装包 (x64)
pnpm dist:desktop:dmg:arm64                # macOS DMG (Apple Silicon；按本机架构可用 dist:desktop:dmg)
pnpm dist:desktop:linux                    # Linux AppImage (x64)
pnpm --filter @exodus/web cap:sync:android # 构建移动端 Web 资源并同步至 Capacitor Android
```

<details>
<summary>各平台打包前置依赖与完整校验门禁</summary>

本地打桌面端安装包需要对应平台的原生构建工具链（Rust、C/C++ 编译工具、Linux 下的 `libsecret` 开发头文件、macOS 下的 Xcode Command Line Tools、Windows 下的 Visual Studio C++ 生成工具）。具体安装步骤见[开发与构建手册](./docs/development.md#desktop-artifacts)，完整串行验证门禁见[测试与验证](./docs/testing.md)。

</details>

## 当前进展与后续方向

- **当前**：持久 Bot、多形态协作、事项与环境观察、自动化、工程工作台，以及新版手绘肖像、换装与状态动作。仍处于个人实测阶段。
- **下一步**：接入 **Alaya** 长期关联记忆（底层 `SourceRef` 稳定身份契约已提前就位），并继续完善跨设备协同与移动端体验。

## 文档索引

- [文档总览](./docs/README.md)
- [开发与构建手册](./docs/development.md)
- [测试与验证](./docs/testing.md)
- [发布检查清单](./docs/release.md)
- [仓库协作规范](./AGENTS.md)
- [参与贡献](./CONTRIBUTING.md)

## 许可协议

[MIT](./LICENSE) — 上游声明与第三方许可说明见 [`NOTICE`](./NOTICE)。
