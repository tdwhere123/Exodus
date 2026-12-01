# FE-02 — 启动管线、单一外观权威与宿主/连接边界归拢

| 阶段                   | 依赖                                                                                                                                                                                 | 单写者共享文件                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Stage 1 · 底层架构重构 | `FE-01`（须待 `FE-01` 评审通过并合入 `main` 后解锁；二者均需单写者修改 `scripts/ci/repository-structure-policy.json`，且 `FE-01` 涉及 `state/**` / `hooks/` / `components/` 消费点） | `apps/web/src/routes/routeTree.gen.ts`、`scripts/ci/repository-structure-policy.json` |

**规范与依据**：[AGENTS.md](../../../AGENTS.md)、[前端准则 §§2、4](../../ui-ux/README.md)、[space-architecture §§2–3、§11](../../ui-ux/space-architecture.md)、[DESIGN.md §§2–3](../../ui-ux/DESIGN.md)。

## 目标

解决 `appInit.tsx` 中三套新旧主题/外观初始化管线并跑与反向导入业务设置组件的问题，确立全站唯一的外观状态权威；并将散落在 `apps/web/src/` 顶层的宿主、连接、认证与桌面协调器（`components/`、`connection/`、`environments/`、`host/`、`cloud/`）按清晰职责边界归拢并清退历史残余。

## 范围内

- **收敛唯一外观与字体启动权威**：
  - 当前 `apps/web/src/appInit.tsx:6–58` 同时运行三套逻辑：① 旧 T3 `startClientAppearance()`（读取 `hooks/useSettings` 的 `diffColorScheme` / `chatWidth` / `appearanceContrast` / `glassOpacity` 及 `appearance/{appearanceContrast,appearanceFonts}.ts`）、② `hooks/useTheme.ts` 的 `startExodusTheme`、③ 反向从业务层 `./domains/settings/connected/ConnectedSettingsOverlay` 导入 `restorePersistedExodusAppearance`；
  - 将主题、色板（`Ember` / `Grove` / `Ocean` / 纯黑松绿）、字阶缩放与离线字体变量同步统一收口至 `apps/web/src/ui/theme.ts`（或纯底座外观启动模块），切断 `appInit → domains/settings` 反向依赖，清理与现行四主题契约冲突的旧 T3 外观残留及 `domains/settings/theme-editor/`（504 行 CSS）中的退役主题编辑包袱。
- **归拢顶层宿主/连接/认证边界与清退 `apps/web/src/components/`（当前 32 文件 / 4,876 行）**：
  - 盘点 `routes/__root.tsx` 及独立路由（`/pair`、`/connect`、`/connect-agent`、`/approve-agent`）挂载的 `components/{auth,clerk,cloud,desktop}/*`；
  - 删除已无实际产品入口或被新壳层替代的遗留协调器/死组件；对保留的 Connect/配对/桌面宿主协调能力，按职责归入明确的平台/连接/认证域边界（不再保留杂乱的顶层 `components/` 兜底目录），并消除其中对旧全局样式的依赖。
- **理顺 `connection/`、`environments/`、`host/`、`cloud/`、`rpc/` 依赖方向**：确保底层连接与平台适配单向服务于 `state` / `shell` / `domains`，无反向耦合业务视图。

## 范围外

- 新增远程 Connect 协议能力或移动端配对新特性（归 [backlog.md](../backlog.md)）。
- 新视觉风格探索（归 Stage 2 `FE-06`）。

## 写入范围

`apps/web/src/{appInit.tsx,AppRoot.tsx,index.css}`、`apps/web/src/routes/**`、`apps/web/src/{appearance,components,connection,environments,host,cloud}/`、`apps/web/src/hooks/{useTheme,useSettings}.ts`、`apps/web/src/ui/theme.ts`、`apps/web/src/domains/settings/theme-editor/`、`scripts/ci/repository-structure-policy.json` 及相关测试。

## 关键源码事实

- `space-architecture.md §11` 规定新架构不得依赖旧 `components/`，但 `appInit.tsx`、`AppRoot.tsx` 与 `routes/__root.tsx` 仍直接挂载 10 余个 `components/*` 模块。
- `index.css` 仅应承担 Tailwind 层声明、`ui/tokens.css` 引入与零特异度根变量桥接，不得回流旧全局组件样式。

## 验收门禁

- 启动初始化路径单一清晰，`appInit.tsx` 零 `domains/*` 反向导入，主题与字阶在冷启动首帧无闪烁、无相互覆盖。
- 顶层 `apps/web/src/components/` 完成清退或归域并在 `repository-structure-policy.json` 锁死；保留的桌面宿主协调、本地认证门控与 `/_gallery` 路由正常工作。
- 通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`knip`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。
