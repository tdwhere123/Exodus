# FE-09 — 模型提供商登录、API Key 与自定义端点配置闭环

| 阶段                             | 依赖                                        | 单写者共享文件 |
| -------------------------------- | ------------------------------------------- | -------------- |
| Stage 3 · 核心功能闭环（最高优） | `BE-07`、`FE-02`、`FE-04`、`FE-07`、`FE-08` | —              |

**规范与依据**：[product D01、D25](../../specs/product.md)、[前端准则 §§3–4](../../ui-ux/README.md)、升级后的 [DESIGN.md §4.4](../../ui-ux/DESIGN.md)。

## 目标

彻底解决当前「模型配置既无法登录配 Key、界面又简陋难用」的用户痛点：对接 `BE-07` 的 Pi 子提供商认证与自定义端点接口，并按 Stage 2 新北极星（`FE-06`/`FE-08`）重塑后的高质感交互，打通「设置 → 模型与连接」以及「首次进入/缺模型空态引导」中的账号 OAuth 登录、API Key 配置、自定义兼容端点接入与模型即时启用全链路。

## 范围内

- **重构模型与连接视图，告别粗糙单行 `"Pi"` 折叠盒（`domains/settings/providers/`、`domains/settings/connected/`）**：
  - 当前 `ProviderModelsAccordion.tsx` 把整个 Pi 运行时当成单一条目，点开 `ProviderConfigDialog`（`SettingsActionDialogs.tsx:226–570`）在 `canAuthenticate` 为假时只有一个无用的 `Enable provider` 开关，即便展开也是粗糙堆砌的按钮与裸输入框；
  - 按新北极星规范重构为清晰的**模型提供商矩阵与配置体验**：直观展示各上游提供商（Anthropic、OpenAI、Google Gemini、xAI、DeepSeek、OpenRouter、GitHub Copilot 等）的连接状态、已发现模型数与认证方式标签；
  - 提供高质感的提供商连接流：一键发起浏览器 OAuth / 设备码（含一键复制验证码与打开授权页、回调粘贴兜底、取消流）、掩码 API Key 保存/替换/清除、登出确认，以及**自定义 OpenAI 兼容端点**（名称、Base URL、API Key、模型 slug 添加与删除）配置。
- **打通首次启动（Onboarding）与缺模型空态就地恢复（`domains/relations/onboarding/`）**：
  - 当新环境尚未配置任何可用模型凭证时，在首次引导与会话空态恢复入口直接拉起同一套清晰的模型连接体验，配通后立即刷新可用模型列表并允许设为默认模型，零页面刷新、零终端手工命令。
- **凭证输入安全纪律**：API Key 与回调 URL/授权码仅保留在配置组件短生命周期局部内存中，关闭弹窗或提交成功后立即清空明文，绝不落本地存储、草稿或日志。

## 范围外

- 恢复非 Pi 运行时驱动切换；设置页其余分组（个人中心、空间组件、BotConfigModal 等）的整页收口归 `FE-18`。

## 写入范围

`apps/web/src/domains/settings/providers/**`、`apps/web/src/domains/settings/connected/{SettingsActionDialogs,useSettingsActions,settingsProjection}.ts*`、`apps/web/src/domains/relations/onboarding/`、`apps/web/src/gallery/` 对应提供商配置样板及单测/浏览器测试。

## 验收门禁

- 在隔离开发环境下完整实测：零凭证初始状态提示 → 配置 API Key 即刻点亮提供商并刷出模型 → OAuth / 设备码交互流展示、取消与回调完成 → 添加自定义兼容端点与自定义模型 → 设为默认模型并在 Composer 模型选择器立即可见 → 登出/移除凭证恢复未连接态。
- 界面完全对齐新北极星去 AI 味桌面工艺（零拥挤裸按钮堆、清晰错误诊断、完整键盘/焦点/无障碍支持）；通过 `pnpm check:structure`、`reactCompilerCoverage.test.ts`、`vp run typecheck` 与 `pnpm check:changed`。验收通过后删卡。
