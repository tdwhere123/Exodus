# INTERACTIONS｜交互说明

## 布局

- 宽屏（≥1100px）：左导航（约 240–280px）+ 中栏 + 右检查器（约 320–400px，`resize: horizontal`）。
- 窄屏：检查器改为 Drawer；中栏提供「打开检查器」。

## 键盘与焦点

- 全局 `:focus-visible` 轮廓（`styles/base.css`）。
- 列表（`List`）支持 ArrowUp/Down + listbox 语义。
- 按钮/输入/Tab/导航均可 Tab 聚焦。

## 中文 IME

- `Input` / `TextArea` 在 `isComposing` 或 `key === "Process"` 时不拦截按键。
- Composer 仅在 **非 composing** 时响应 Ctrl/⌘+Enter 发送。
- 长中文使用 `.ex-wrap-cjk`（`overflow-wrap: anywhere`）。

## Composer

- 草稿存于 UI-only `uiStore.draftByRoom`（非服务端真源）。
- 发送走 mock `enqueuePendingSend`：允许乐观 **pending-send**；**禁止**乐观「已批准 / 任务成功」（批准页按钮会 alert 说明）。

## 主题

- 顶栏切换 light/dark（`data-theme` + CSS 变量）。

## 状态非颜色线索

- `StatusChip` = 颜色变量 + glyph + 文本 + `aria-label`。

## 紧急停止 / 搜索

- 顶栏控件可点；原型仅 alert / 占位，未接 Runtime。

## IME 披露

组件层已处理 composition；**实机中文输入法未在本环境核验**，交复审机实测。
