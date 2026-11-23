# B0 — 仓库导入与本机隔离

| 状态 | 依赖 | 实现           | 评审       |
| ---- | ---- | -------------- | ---------- |
| done | —    | Grok 4.6 xhigh | 协调者检查 |

**规范**：[product §2](../../specs/product.md#2-底座决定)、[architecture §13](../../specs/architecture.md#13-本机隔离与发行)。

## 目标

当前仓库的活动代码换成 T3 Code `b9c310971001a4b0ca3010ddb13af4d028c60acc` 快照，能在 WSL2 上构建、启动，并与用户本机正在使用的 T3 Code 同时运行而互不读写。

## 范围内

- **归档核对**：确认 tag `dsh-v1-final` 与分支 `archive/dsh-v1` 指向 `01c247dc063287024003a3b01092b7a816114809`（旧 DSH 实现的最后提交，协调者在文档重写时创建）。
- **单提交导入**：删除旧活动代码（`packages/host`、`native-chain`、`native-client`、`protocol`、`test-isolation`，根部 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tsconfig*.json`、`vitest.config.ts`、`pins.json`、`source-artifacts.json`、`patches/`、`scripts/`），用固定 tree 导出（如 `git archive b9c3109`）导入 T3 全部文件，保留文件模式与符号链接，不带 T3 git 历史。提交信息写明 T3 完整 SHA、来源与替换项。
- **根目录合并**：
  - `AGENTS.md` 保持为唯一仓库指令，吸收 T3 `AGENTS.md` 中的构建、Effect、Web 约定（T3 `AGENTS.md:188` 起），删除指向 DSH 的内容；T3 的 `CLAUDE.md` 改为指向 `AGENTS.md`。
  - 保留 `.do-it/`、`.agents/`；T3 的 `docs/internals`、`docs/operations`、`docs/user` 随代码保留。T3 的 `.repos/` 是只读开发参考，若体积大可不导入，记录决定。
  - 清理 `.agents/skills/` 下 `design-taste-frontend`、`redesign-skill`、`soft-skill` 指向已删除 DSH 文档与 DSH Client 的引用，注明 F0 设计定稿前不适用。
  - `pins.json` 重写为：T3 来源 SHA、Node `26.13.1`、pnpm `12.14.0`（T3 `package.json:75`）；Pi 制品字段留给 B1 填写。
- **许可**：保留 T3 MIT 全文及 `Copyright (c) 2026 T3 Tools Inc.`；重写 `NOTICE`：来源、固定版本、Exodus 修改归属；保留 T3 按 bundle 生成第三方声明的机制（`third-party-licenses.config.json`）。旧 NOTICE 中只适用于 DSH 资产的条目随旧代码移除。
- **本机隔离**（随导入提交生效，先于第一次 `dev`）：
  - 数据目录：替换 T3 默认 `~/.t3`（`apps/server/src/os-jank.ts:255`）为独立的 Exodus 数据目录；删除开发启动器从 `~/.t3/userdata/statev2.sqlite` 复制数据的逻辑（`scripts/dev-runner.ts:646`）。
  - 端口与身份：替换生产端口 `3773`（`apps/server/src/config.ts:30`）与开发端口 `13773/5733`（`scripts/dev-runner.ts:29`）；Cookie 基础名（`apps/server/src/auth/utils.ts:15`）、服务标识（`apps/server/src/cloud/bootService.ts:64`）、CLI 名、socket、锁与缓存路径；桌面与手机的 app ID、scheme、userData（`apps/mobile/app.config.ts:86`）改为 Exodus 值，发布触发器先关闭。
  - Pi 目录：Pi 实例的 agent/session 目录指向 Exodus 数据目录下的私有路径，状态探测、模型枚举、usage reader（`packages/provider-pi/src/server/usage.ts:180` 会回落到 `~/.pi/agent/sessions`）、fork 与恢复使用同一组目录。
  - 外部默认值：关闭遥测默认开启（`apps/server/src/telemetry/AnalyticsService.ts:68`）、T3 官方更新源（`packages/shared/src/cliRelease.ts:6`）、托管 Web/Relay/Clerk 默认值（`packages/shared/src/connectAuth.ts:10`、`apps/server/src/cloud/publicConfig.ts:94`）；未配置自有端点时返回明确的能力状态。
  - **保留 T3 Connect**：Connect 客户端协议、Relay 合同、设备配对及相关实现（`apps/server/src/cloud/`、`apps/server/src/peer/`、`packages/shared/src/connectAuth.ts`、`apps/web/src/routes/{pair,connect}.tsx`、`apps/mobile/` 等）**只关闭官方云服务的默认连接与部署工作流，不删除模块、不破坏其构建与测试**。Exodus Connect 的部署、身份系统与移动端接入在前后端改造完成后另行规划（见 backlog）。
  - 仓库自动化：停用上游的部署、发包、签名、预览发布、issue 机器人与外部通知工作流（如 `.github/workflows/deploy-relay.yml`），保留本地构建检查。
- **handbook 重置**：删除 DSH 时代的 `docs/handbook/{native-wiring,source-build,isolation,versions}.md`。handbook 保持精简，只有以下两份，不复制 `.do-it/specs` 或 T3 `docs/internals` 已有内容；版本与工具链只记在 `pins.json`，handbook 引用它：
  - `docs/handbook/README.md`：代码级手册入口与导入后的全量门禁命令。基于固定版根脚本 `build`、`typecheck`、`lint`、`test`，说明 `check:changed` 的用途与适用条件。
  - `docs/handbook/fork-baseline.md`：T3 基线 SHA、模块地图（apps/packages 各目录职责）与改动台账模板（文件、原因、调用边界、回归测试）。协调者收尾时根据交付说明写入本次导入的隔离改动，后续各卡同样由协调者登记 T3/Pi 核心改动。
- 工具链：本机通过 nvm 安装 Node `26.13.1` 与 pnpm `12.14.0`，不降低 T3 的 engine 要求。

## 范围外

- 删除非 Pi driver（B1）。
- 任何 Exodus 领域代码（B2 起）。
- 产品界面改动（F1）；导入时不改 T3 的 UI 文案与品牌，只改有持久或外部含义的标识。

## 写入范围

整个仓库根目录。B0 期间不并行其他写任务。

## 验收

- Node 26 下 `pnpm install` 通过，集成后实跑 `docs/handbook/README.md` 中定义的全量门禁，记录实际命令与结果。
- 在交付说明中列出 T3/Pi 核心改动与理由。
- S01：使用临时 HOME，放置假的 `~/.t3` 与 `~/.pi` 目录，同时启动 Exodus 开发服务与一个模拟 T3 实例，观察 Exodus 不访问假目录、不占用 T3 端口、不发送遥测与更新检查请求。**不得用用户真实的 T3 数据库或真实 `~/.pi` 做探针。**
- `git log -1 --stat` 显示单个导入提交；tag 与归档分支存在。

## 完成记录

- **导入提交**：`72ecf0375ed4e2ac165f59beafb23fce901f9903`（单提交导入 T3 Code `b9c310971001a4b0ca3010ddb13af4d028c60acc` 并生效全部本机隔离、handbook 重置与元数据合并，9458 files changed）。
- **归档核对**：`dsh-v1-final^{commit}` 与 `archive/dsh-v1` 均指向 `01c247dc063287024003a3b01092b7a816114809`。
- **工具链与环境**：WSL2 Linux x64，Node `26.13.1`（nvm）、pnpm `12.14.0`；Linux 原生 `t3-browser-secret` helper 补装 `pkg-config` 与 `libsecret-1-dev`。
- **全量门禁结果**（集成到 `main` 后实跑）：
  - `pnpm install --frozen-lockfile`：通过。
  - `pnpm build`：通过（8/8，含 `apps/web`、`apps/marketing`、`apps/server`、`apps/desktop` 及原生 `t3-browser-secret`）。
  - `pnpm typecheck`：通过（43/43）。
  - `pnpm lint`：通过（0 errors，17 条均为上游既有警告）。
  - 单元测试（本机约 11 GB 内存下根部并发 `pnpm test` 会 OOM，按包串行验证同一代码树）：其余 36 个 workspace 包全部通过；`apps/desktop`（`pnpm test --maxWorkers 4`）127 文件 / 1264 用例全通过；`apps/mobile`（`pnpm test --maxWorkers 4`）329 文件 / 3751 用例全通过；`apps/marketing` 2 文件 / 5 用例全通过；`apps/web` unit 5850 用例全通过，B0 改动及受影响的浏览器测试（`MessagesTimeline`、`GuestPage`、`ChatView`、`DesktopWebLinkCoordinator`）与 `VoiceSettingsPanel` 定向单跑均通过。
- **S01 隔离实测**：通过，见 [acceptance.md](../acceptance.md) S01。
- **T3/Pi 核心改动台账**：已逐项登记于 [`docs/handbook/fork-baseline.md`](../../../docs/handbook/fork-baseline.md)。
- **`NOT_VERIFIED` 与已知限制**：
  - `apps/web` 完整 255 个 browser 测试套件在串联运行至第 10 个文件时触发 Vitest browser mocker 跨文件 `Unhandled Rejection`（单独运行对应文件全通过），完整 255 文件 browser 套件记 `NOT_VERIFIED`。
  - 桌面端 Linux SnapShot DBus 共存、`vp` 启动期单条代理 HTTPS 连接与其余 B0 已知限制记于 `docs/handbook/fork-baseline.md`。
