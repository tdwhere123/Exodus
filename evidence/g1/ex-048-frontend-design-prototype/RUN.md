# RUN｜前端设计原型（视觉增量）

时区：Asia/Taipei。版本见 `raw/versions.txt`。

## 打开可点击原型（推荐）

在仓库根目录：

```bash
pnpm install --frozen-lockfile
pnpm --filter @exodus/contracts build
pnpm --filter @exodus/desktop build
pnpm --filter @exodus/desktop preview:renderer
```

浏览器打开 `http://127.0.0.1:5173/`。顶栏有「假数据原型 · review-only」横幅。

进入「会话 / Chat」页核对：用户消息青绿泡（右）、助手灰泡（左）；浅灰三栏壳。

开发热更新：

```bash
pnpm --filter @exodus/desktop dev:renderer
```

Electron 空壳（可选，需本机显示与 electron 已安装）：在 `pnpm --filter @exodus/desktop build` 后，由 main 优先加载 `apps/desktop/dist/renderer-ui/index.html`。

## 验收命令

```bash
pnpm typecheck
pnpm --filter @exodus/desktop build
pnpm --filter @exodus/desktop test
pnpm test
```

原始输出：`raw/desktop-typecheck.log`、`raw/desktop-build.log`、`raw/desktop-test.log`、`raw/root-typecheck.log`、`raw/root-test.log`。

## 说明

- 原型 **不计功能接线**；mock 适配器无 Runtime HTTP。
- Vite 仅用于 React 渲染层打包；main/preload 仍为 `tsc`。原因见 `apps/desktop/vite.config.ts` 注释与 `CACHE.md`。
- 视觉真源在 `apps/desktop/renderer/src/styles/tokens.css`；ChatPage 只消费 bubble token。
