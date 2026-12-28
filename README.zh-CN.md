<p align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="./apps/web/src/assets/paintings/moonlight.webp"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="./apps/web/src/assets/paintings/lake.webp"
    />
    <img
      src="./apps/web/src/assets/paintings/lake.webp"
      width="100%"
      alt="Exodus"
    />
  </picture>
</p>

<p align="center">
  <img
    src="./assets/prod/exodus-prod-web-icon-192x192.png"
    width="64"
    height="64"
    alt="Exodus icon"
  />
</p>

<h1 align="center">Exodus</h1>

<p align="center">
  一间由你与持久 Bot 共同栖居的本地优先书房——<br />
  日常安静阅读与思考，需要时平滑展开成精密协作工作台。
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="#快速入门">快速入门</a> ·
  <a href="#为什么做-exodus">设计理念</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#目录结构">目录结构</a> ·
  <a href="#文档索引">文档索引</a>
</p>

> **早期预览阶段** — Exodus 目前正在持续实测与打磨中，现已支持从源码本地运行体验；正式桌面端与移动端安装包将在稳定后陆续发布。

<p align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="./assets/readme/showcase-zh-dark.webp"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="./assets/readme/showcase-zh-light.webp"
    />
    <img
      src="./assets/readme/showcase-zh-light.webp"
      width="100%"
      alt="Exodus 桌面端与移动端主界面"
    />
  </picture>
</p>

---

## 为什么做 Exodus

大多数 AI 工具要么是聊完即散的一次性对话框，要么是上来就要求绑定仓库的厚重编码 IDE。Exodus 面向单人、本地、长期使用——它是你与几位长久相伴的 **Bot** 共用的个人数字空间。

日常状态下，它像一间温暖安静的书房：读、写、聊、整理手头的事。进入具体项目时，同一张书桌会按需展开成完整的工程工作台，不需要切换应用，也不会把普通聊天强行塞进分支、工单或 IDE 仪式里。

<p align="center">
  <img src="./apps/web/src/assets/avatars/young/xi-half-body.webp" height="108" alt="Xi" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/middle/ada-half-body.webp" height="108" alt="Ada" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/young/mira-half-body.webp" height="108" alt="Mira" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/young/finn-half-body.webp" height="108" alt="Finn" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/senior/lan-half-body.webp" height="108" alt="Lan" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/senior/hugo-half-body.webp" height="108" alt="Hugo" />
</p>

<p align="center">
  <sub>内置 12 位动态水粉邻伴肖像，支持自定义服装、发型与肤色、配饰（也可上传自定义头像）；后台临时派发的工作则交给身份独立的 Worker 执行。</sub>
</p>

## 核心能力

- **持久 Bot 与多形态协作**：与每位 Bot 保持一条逻辑连续的私聊时间线（`Main`）；在由 Coordinator 协调的多 Bot 聊天室（`Room`）里共同讨论；随时从任意节点分叉出同身份的 `Fork`；把耗时或定时任务派发给独立的临时 `Worker`。
- **事项与日常文档**：不必先建代码仓库，也能跨对话、跨 Bot 持续推进一件事（事项）；起草的文档默认按 Bot 归档到本地普通文件夹，既可在工作台编辑，也能直接用系统文件管理器打开。
- **按需展开的工程工作台**：项目访问权限按 Bot 单独授予（「只读」或「可工作」）。需要时即可在同一空间展开自由分屏、浮窗视图、终端、Git / Diff / PR 审查、浏览器预览与设备工具。
- **独立环境观察、Automation 与持久 Workflow**：把本地文件变化、PR / Issue、Webhook、日历、邮件与新闻沉淀为独立于 Bot 的共享事实层；通过受控的 `Automation` 规则与持久 `Workflow` 在后台持续运作，绝不擅自打断你的主对话。
- **单一本地宿主，多端与多机协同**：基于 Effect + SQLite 本地服务端与 **Pi** 运行时，统一支撑 Electron 桌面端（Windows、macOS、Linux）、浏览器 Web 端与 Capacitor Android 端，并支持 SSH / Tailscale 跨主机执行与宿主机资源准入协调。
- **为每天的长期使用打磨**：中英文一等支持、本地离线字体、语音输入与朗读，以及带有自然气候感的命名主题（`Grove`、`Ember`、`Ocean` 与中性暗色）。

## 快速入门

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

本地打桌面端安装包需要对应平台的原生构建工具链（Rust、C/C++ 编译工具、Linux 下的 `libsecret` 开发头文件、macOS 下的 Xcode Command Line Tools、Windows 下的 Visual Studio C++ 生成工具）。具体安装步骤见[开发与构建手册](./docs/operations/development.md#desktop-artifacts)，完整串行验证门禁见[Exodus 手册](./docs/handbook/README.md)。

</details>

## 当前进展与后续方向

- **当前（一期实测打磨）**：持久 Bot、`Main` / `Room` / `Fork` / `Worker`、事项与日常文档、Space 工作台、共享环境观察与 `Automation`、SSH / Tailscale 跨主机执行、语音交互与桌面/Web 端整体收口。
- **下一步**：接入 **Alaya** 长期关联记忆（底层 `SourceRef` 稳定身份契约已提前就位），并继续完善跨设备协同与移动端体验。

## 文档索引

- [文档总览](./docs/README.md)
- [开发与构建手册](./docs/operations/development.md)
- [Exodus 工程手册](./docs/handbook/README.md)
- [发布检查清单](./docs/operations/release.md)
- [仓库协作规范](./AGENTS.md)
- [参与贡献](./CONTRIBUTING.md)

## 许可协议

[MIT](./LICENSE) — 上游声明与第三方许可说明见 [`NOTICE`](./NOTICE)。
