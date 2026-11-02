# CLAIMS｜前端设计系统与可点击原型（视觉增量）

- **视觉增量 atop**：`9f6658dc7bc97822fa5463ea84859f289f9f0054`（rebase 前分支 tip；本轮在其证据与复审拍板之上做会话页视觉对齐）
- **code_tip**：`160e3da4b7267b2bace215f63921e9b3956a2454`（气泡 token + ChatPage 角色分泡功能提交）
- **HEAD**：`frontend-design-prototype-review` 轻量 tag → 本分支交接 tip（`git rev-parse frontend-design-prototype-review` / `git rev-parse HEAD`）
- **基线**：`96dc6ad25d8f80ebcb5d5c46b5b38ed06129425b`（`git merge-base --is-ancestor` 已确认）
- 权威证据：`evidence/g1/ex-048-frontend-design-prototype/`（`g1/frontend-design-prototype` WT 内；旁路目录非权威）
- 工程自测通过 ≠ 验证组 / 阿墨终验。假数据仅评审，不计功能接线。未 push / 未开 PR。

## 本轮视觉改版（墨线）

1. **tokens.css** 新增成对 bubble token（light + dark）：
   - `--ex-color-bubble-user: #149484`（青绿；参考图 dominant 采样 ≈ `#149484` / `#189884`，落在墨线 `#148f80`～`#109080`；白字 `--ex-color-bubble-user-fg: #ffffff`）
   - `--ex-color-bubble-assistant: #e8e8e8`（灰；参考图灰泡带；深字 `--ex-color-bubble-assistant-fg: #1a2332`）
   - dark：user 同色相 `#149484` / fg `#ecfdf5`；assistant `#2a3444` / fg `#e8eef7`
2. **accent 取舍**：`--ex-color-accent` / `--ex-color-focus` **保留蓝** `#2f6fed`（按钮、LeftNav 选中、焦点）；用户泡单独走 bubble-user，**不用** success 绿、**不用** accent 蓝冒充用户泡。
3. **浅灰壳**：`--ex-color-bg: #f0f0f0`（侧栏/壳贴近参考图约 `#f0f0f0`）；surface 白；surface-2 灰面。自有 token，非照搬品牌源码。
4. **ChatPage**：`author.startsWith("user:")` → bubble-user（右对齐）；否则 bubble-assistant（左对齐）。假数据与 Panel 结构不变；未接 Runtime。
5. **测试**：`tests/desktop/renderer-ui.test.mjs` 断言 bubble hex + Chat 消费；warning 等仍为合法 hex。

## 复审已拍板（仍守）

① Vite in desktop PASS · ② TanStack Query sole cache PASS · ③ Vite preview 评审入口 PASS · ④ CSS resize 条件 PASS（**仅右检查器**可 resize；**左侧导航栏不可拖拽改宽**，§18 宽约 240–280 / 检查器 320–400）。StatusChip = 色 + glyph + 文。禁止乐观「已批准 / 任务成功」。Composer IME composition 未拆。

## 原主张（仍待复审确认）

1. React + tokens + 基础组件：`apps/desktop/renderer/src/**`
2. 三栏壳 + 窄屏 Drawer
3. §18.3 状态可点达（`STATES.md`）
4. 单一服务端缓存 TanStack Query（`CACHE.md`）
5. 边界测试保持；Vite 仅 renderer
6. 未做 Runtime/Pi 接线；未 push/PR
