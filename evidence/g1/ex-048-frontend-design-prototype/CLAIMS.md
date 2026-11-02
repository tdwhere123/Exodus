# CLAIMS｜前端设计系统与可点击原型（复审修补）

- **code_tip**：`ea99d040f4f975816e70813dcbd01f8967ea75db`（React 原型功能提交）
- **HEAD**：`frontend-design-prototype-review` 轻量 tag → 本分支交接 tip（`git rev-parse frontend-design-prototype-review` / `git rev-parse HEAD`）
- 基线：`6ac0e85baedccff0eea7bc2be89ade9f8575e8b8`
- 权威证据：`evidence/g1/ex-048-frontend-design-prototype/`（`g1/frontend-design-prototype` WT 内；旁路目录非权威）
- 工程自测通过 ≠ 验证组 / 阿墨终验。假数据仅评审，不计功能接线。

## 本轮阻塞修复

1. **tokens.css** light `--ex-color-warning` → `#ef6c00`；移除 `will fix`；`tests/desktop/renderer-ui.test.mjs` 断言状态色 `/^#[0-9a-fA-F]{3,8}$/`。
2. 证据包与分支 tip 自洽（见 `raw/versions.txt`）。

## 拍板记录

① Vite in desktop PASS · ② TanStack Query sole cache PASS · ③ Vite preview 评审入口 PASS · ④ CSS resize 条件 PASS（**仅右检查器**可 resize；**左侧导航栏不可拖拽改宽**，见 `KNOWN-RISKS.md`）。

## 原主张（仍待复审确认）

1. React + tokens + 基础组件：`apps/desktop/renderer/src/**`
2. 三栏壳 + 窄屏 Drawer
3. §18.3 状态可点达（`STATES.md`）
4. 单一服务端缓存 TanStack Query（`CACHE.md`）
5. 边界测试保持；Vite 仅 renderer
6. 未做 Runtime/Pi 接线；未 push/PR
