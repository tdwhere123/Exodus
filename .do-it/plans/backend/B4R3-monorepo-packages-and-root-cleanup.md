# B4R3 — `contracts`/`shared` 物理分域重整、跨包边界泄漏修复与全仓 CI/根部清扫

| 状态        | 依赖 | 实现                                                                        | 评审                   |
| ----------- | ---- | --------------------------------------------------------------------------- | ---------------------- |
| in_progress | B4R2 | AGY1 Gemini 4 Hydrogen xhigh + Grok 4.6 xhigh + GPT-6.2 Sol high（约 8 片） | 双评审（Astra + Neon） |

**规范**：[architecture §1–§2](../../specs/architecture.md#1-运行结构与目录)、`AGENTS.md`（结构、导出与体量预算）。

## 目标

在 `B4R2` 稳定服务端边界并落地 `check:structure` 之后、`B5` 业务全面展开之前，彻底修补跨包边界泄漏（切断 `source-control-*` 与 `secret-provider-onepassword` 对 `provider-core` 的反向依赖），将大平铺的 `packages/contracts/src/`（110 文件）与 `packages/shared/src/`（269 文件）按清晰领域归拢并切开 `orchestrationV2.ts`（4,842 行）/`rpc.ts`（2,552 行）的 `B5`/`B8` 高冲突接缝，同时改造保留有用的 CI 验证流并清零上游专属社区/托管发布杂项，收紧结构守卫棘轮并按最终真实路径统一刷新 `B5–B14`。

## 范围内

1. **切断 2 处真实跨包驱动边界泄漏**：
   - 将通用受限流解码原语 `collectStreamText` 从 `packages/provider-core/src/server/` 迁入 `packages/shared/src/streams/`（Host-safe 子路径），更新 `source-control-{github,forgejo,bitbucket}` 消费者并移除它们对 `@t3tools/provider-core` 的非法包依赖；
   - 将 `secret-provider-onepassword` 消费的通用进程执行原语从 `provider-core/src/server/snapshotProbe.ts` 迁入 `packages/shared/src/host/`，保留 provider 探测在 `provider-core` 内，并移除 `secret-provider-onepassword` 对 `@t3tools/provider-core` 的非法包依赖。
2. **`packages/contracts/src/` 物理分域与高冲突接缝切分（保持根、`./settings`、`./relay`、`./exodus` 公开入口稳定）**：
   - 组织为 `identity/`、`orchestration/`、`providers/`、`projects/`、`source-control/`、`content/`、`environment/`、`device/`、`settings/`、`transport/` 与既有 `exodus/`；
   - 严格单向：`identity/` 垫底 → 领域 Schema 仅依赖 `identity/` 与低层显式 Schema → `transport/` RPC 装配引入领域合同；领域文件禁引根 `index.ts` 或聚合 RPC；
   - 切开 `orchestrationV2.ts`（队列/回合命令变体、委派/完成变体、联合体装配）与 `rpc.ts` 的 `B5`/`B8` 高冲突接缝，严格保持全部 wire tags、默认值、Schema transform 与 record-ID 表行为零变化。
3. **`packages/shared/src/` 物理分域与环境边界隔离（保持无根 barrel、稳定 subpath exports）**：
   - 组织为 `host/`（进程/文件系统/路径/平台）、`persistence/`（SQLite）、`streams/`、`network/`、`relay/`、`orchestration/`、`projects/`、`source-control/`、`content/`、`appearance/`、`usage/` 与既有 `testing/`；
   - 本地化文案紧邻所属域；纯前端/协议转换子路径严禁传递性导入 Node/SQLite/进程宿主模块；通过 `package.json` `exports` 映射将既有公开子路径无感指向新物理路径，避免制造无意义全仓改名风暴。
4. **上游专属社区/发布杂项清扫与有用 CI 改造**：
   - **保留并改造有用 CI 与本地构建工具**：保留 `.github/workflows/ci.yml`（接入 `check:structure`、同步更新 `node --test` 清单）、`agent-context-budget.yml`、`windows-tests.yml`、`mobile-fingerprint-check.yml`、可复用 `.github/actions/` 与本地 desktop/CLI/relay/mobile 构建及测试脚本（`scripts/` 同步归组为 `ci/`、`dev/`、`distribution/`、`mobile/`、`scenarios/`）；
   - **退役上游专属社区治理与托管发布流（按完整消费者链清理）**：
     - 退役 `issue-vouch.yml`、`pr-vouch.yml`、`issue-labels.yml`、`stale-needs-more-info.yml`、`pr-size.yml`、`thread-transfer-report.yml`、`.github/triage/`、`via-triage.yml` 及专用脚本/测试；
     - 退役上游托管发布/预览流：`deploy-relay.yml`、`relay-preview*.yml`、`web-preview.yml`、`.vercelignore`、`desktop-macos-preview*.yml`（同步更新 `build-desktop-artifact.test.ts` 中对 preview YAML 的引用，保留普通桌面打包覆盖）、`publish-aur.yml` + `packaging/aur/`（拆离 `release.yml` 本地构建与上游发布/Discord 推送）、`mobile-eas-*.yml` / `mobile-dev-client.yml` / `mobile-android-apk.yml` / `mobile-fingerprint-label.yml`；待 vouch 与 macOS preview 消费者全部退场后再删 `.github/VOUCHED.td`；
     - 先将 `scripts/mobile-e2e.ts` 实际导入的设备/夹具函数迁入保留的移动 E2E 底座，再退役 `mobile-showcase-screenshots.yml`、商店截屏脚本与营销场景。
5. **收紧 `check:structure` 棘轮与全路径刷新（收尾必做）**：
   - 同步删去 `scripts/ci/repository-structure-policy.json` 中 `contracts`、`shared` 与跨包泄漏对应的历史例外；
   - 协调者核对实际合入路径，逐卡刷新 `.do-it/plans/backend/B5–B14` 的精确写入范围与验证命令、更新 `docs/handbook/fork-baseline.md`，并正式关闭 `S36`。

## 范围外

- `packages/client-runtime/src/` 全量重整（后端触及域随 `B5–B12` 随卡清理，UI 状态随 `F0R` 彻底重整）。
- `apps/web/src/` 重整（`F0R`）；`apps/mobile/src/` 原生重构（二期）；`@exodus/*` 与 `EXODUS_*` 改名（`B14` 静默窗口）。

## 写入范围

`packages/contracts/`、`packages/shared/`、`packages/provider-core/`、`packages/source-control-{github,forgejo,bitbucket}/`、`packages/secret-provider-onepassword/`、`.github/`、`packaging/`、`scripts/`、根 `package.json`、`pnpm-lock.yaml`、`knip.jsonc`、`.vercelignore`、`scripts/ci/repository-structure-policy.json`、`docs/handbook/fork-baseline.md`、`.do-it/plans/backend/B5–B14`、`.do-it/plans/acceptance.md`。

## 分片与并行计划

| 波次                  | 切片               | 模型                             | 独占写入范围                                                                                                                     | 负责内容与独立自绿检查                                                                                                                         |
| --------------------- | ------------------ | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1（并行）        | `B4R3a1`           | AGY2 Hydrogen xhigh              | `packages/shared/src/streams/`、`packages/provider-core/`、`packages/source-control-{github,forgejo,bitbucket}/`                 | 迁出 `collectStreamText` 并清除 3 个 forge 对 `provider-core` 的源码与 manifest 依赖；跑绿受影响 forge 与 shared 测试                          |
| Wave 1（并行）        | `B4R3a2`           | AGY2 Hydrogen xhigh              | `packages/shared/src/host/`、`packages/provider-core/`（仅 `snapshotProbe` 通用进程段）、`packages/secret-provider-onepassword/` | 迁出通用进程辅助并清除 `onepassword` 对 `provider-core` 的依赖；跑绿 `onepassword` 与 `provider-core` 测试（与 `a1` 共享 lockfile 时串行收口） |
| Wave 1（并行）        | `B4R3u1`           | Grok 4.6 xhigh                   | `.github/` 社区治理 + 托管预览/AUR 流、`packaging/aur/`、`.vercelignore`、`scripts/build-desktop-artifact.test.ts`               | 完整消费者链退役上游社区/预览/AUR 流并保留改造型 `ci.yml`、`agent-context-budget.yml`、`windows-tests.yml` 与本地构建                          |
| Wave 1（并行）        | `B4R3u2`           | AGY2 Hydrogen xhigh              | `scripts/mobile-e2e.ts`、保留的移动 E2E 夹具与商店截屏 `mobile-showcase*`                                                        | 抽离 `mobile-e2e` 真实依赖的设备/夹具操作后退役商店截屏脚本与工作流；跑绿移动 E2E 工具 typecheck/单测                                          |
| Wave 2（基于 Wave 1） | `B4R3b`（`b1→b3`） | `b1` AGY2 Hydrogen；`b2–b3` Grok | `packages/contracts/`                                                                                                            | `b1` 切开 `orchestrationV2.ts` / `rpc.ts` 的 `B5`/`B8` 接缝；`b2–b3` 按 11 域纯移动并保持公开入口与全部 Schema 测试全绿                        |
| Wave 2（并行于 `b`）  | `B4R3c`（`c1→c2`） | Grok 4.6 xhigh                   | `packages/shared/`                                                                                                               | 按 12 域纯移动并更新 `package.json` `exports` 映射，保持 browser-safe 与 Node 宿主零串味、全包测试全绿                                         |
| Wave 3（收口）        | `B4R3d`            | Grok 4.6 xhigh                   | `pnpm-lock.yaml`、`knip.jsonc`、`scripts/ci/repository-structure-policy.json`、`scripts/` 目录归组                               | 统一刷新 lockfile/knip、收紧结构守卫棘轮基线；跑通 `pnpm check:structure` + 双评审 + 独立串行全量门禁                                          |
| 收尾（必做）          | 协调者             | 协调者                           | `docs/handbook/fork-baseline.md`、`.do-it/plans/backend/B5–B14`、`.do-it/plans/acceptance.md`                                    | 按最终真实路径逐卡刷新 `B5–B14` 写域与验收命令，登记台账并正式关闭 **S36**                                                                     |

## 验收

- **S36（本卡最终关闭）**：
  - `source-control-*` 与 `secret-provider-onepassword` 零反向依赖 `provider-core`；
  - `packages/contracts/src/`（11 域）与 `packages/shared/src/`（12 域）物理归拢清晰、`orchestrationV2`/`rpc` 的 `B5`/`B8` 接缝解耦，公开入口与浏览器/Node 边界通过 AST 守卫检验；
  - 上游社区/托管发布杂项清零，保留的 `ci.yml`/`agent-context-budget`/`windows-tests`/`mobile-fingerprint-check` 与本地构建链完整可用；
  - `pnpm check:structure`、双评审（Astra + Neon）与独立串行全量门禁全绿，`B5–B14` 路径刷新完成。

## 完成记录

（待填写）
