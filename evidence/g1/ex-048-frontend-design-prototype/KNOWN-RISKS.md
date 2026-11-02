# KNOWN-RISKS / GAPS

- Electron 实机窗口依赖本机 display + electron 二进制；默认以 Vite preview 作为评审入口（阿墨拍板 PASS）。
- **检查器**宽屏可用 CSS `resize: horizontal` 调整（阿墨拍板：条件 PASS）。**左侧导航栏不可拖拽改宽**（固定约 240–280px / `--ex-sidebar-width`），非完整双分隔条实现。
- 列表虚拟化、大消息性能未做。
- mock 增量同步仅有演示函数，无真实 SSE。
- 根 `package.json` 含 `pnpm.onlyBuiltDependencies`（esbuild/electron）以便 Vite 构建。
- **中文 IME**：组件层已对 composition / Process 键避让（Input/TextArea/List）；**实机输入法未在本环境核验**，需评审机实测。本轮未改 Composer IME 路径。
- 泡色取自会话页参考截图像素采样（dominant `#149484`），与墨线区间一致；暗色主题助手泡为自有 surface 灰，非参考图（参考图为浅色会话）。
- 本分支 HEAD / tag `frontend-design-prototype-review` 上的 `evidence/g1/ex-048-frontend-design-prototype/` 为权威证据包。
- 未 push；远端 tip 可能仍停在旧提交。
