# F0 — 前端产品架构、信息架构与设计契约

| 状态 | 依赖 | 负责          | 评审                                    |
| ---- | ---- | ------------- | --------------------------------------- |
| done | —    | 协调者 + 用户 | Neon（独立终审 + 4 P1 / 5 P2 全部收口） |

**输入与产出**：[ui-ux/README.md](../../ui-ux/README.md)、[ui-ux/space-architecture.md](../../ui-ux/space-architecture.md)、[ui-ux/DESIGN.md](../../ui-ux/DESIGN.md)、[product.md](../../specs/product.md) D29–D33 及修订后的 D14、D18、D19、D27、[conversations.md](../../specs/conversations.md)、[rich-content.md](../../specs/rich-content.md)。

## 目标

与用户定稿以 Space 为基础的前端产品架构、信息架构、核心交互规则、「拆积木 + 新旧 UI 物理隔离」工程路线与 [DESIGN.md](../../ui-ux/DESIGN.md)，定稿前端五轨子智能体编排与双轨看图评审纪律，并据此拆出紧凑执行卡片：**`F0R1`（工程骨架、依赖/素材/字体与旧页保活）→ `F0R2`（4 组好积木全面拆洗、交互权威与结构守卫）→ `F0R3`（`Opus 5.5` 零读旧巨石代码，统一定皮肤、精雕四大招牌件与高保真北极星样板，用户实机拍板）→ `F1a–F1i`（按能力域乐高组装与 `F1i` 整包删旧）→ `F2`（精修与全局审计）**，以及后端回补卡 `B15–B17`（`B15`、`B16` 已完成）。

## 范围内

1. **产品理念与架构（已完成）**：对话是接入形态；以 Space 组织前端；三种切换分离与交互目标；Worker 与 Bot 身份分离及派发、回报、提问、准入、送达语义；待处理与动态；阅读游标；组件启用独立于授权；动效分层。写入 `product.md`、`conversations.md`、`architecture.md` 与 `ui-ux/` 文档。
2. **默认空间、核心交互与议题 B–E（已完成）**：顶部极致清空（仅留 Exodus 字标/空间下拉与有事才现的待处理暖点；设置与工作/动态收缩入口沉至导航槽底角，点击在右栏或临时层打开）、导航槽通讯录（支持 `52–54px` 窄图标轨）、进化版智能分支轨道与 `B16` 视口阅读游标、悬浮毛玻璃伴侣小卡 vs 低频右键管理（Room 同构）、液态毛玻璃 Composer 与暂停队列条、Open Vetta 外展凹弧连接右栏与单写者只读提示/三选一冲突条。
3. **视觉契约 `DESIGN.md`、四大招牌件与品牌去 T3 化（2026-11-28 视觉北极星对齐定稿）**：
   - **书房感 → 精密工具**，彻底脱离 T3 品牌语言，新外壳独立沉淀在 `apps/web/src/exodus/ui/` + `exodus.css`（旧 `components/ui/` 与旧 90 KB `index.css` 保留至 `F1i` 整包删）；
   - 主题收口为浅色默认 **`Ember`（暖纸书房）** + 可选 **`Grove`（林间）/ `Ocean`（海雾）** + 唯一**纯黑暗黑（林雾松绿 Sage `#82ba9c` 主强调，告别 `#346bf1` 与紫调墨色）**；淘汰其余内置旧主题与 OpenVSX 导入；
   - 全站新壳图标统一采用 **`@phosphor-icons/react`（MIT，6 字重）**；引入 **`motion`（`motion/react`）** 支撑凹弧连接页签 `layoutId`、进化版分支轨道与悬浮微卡过渡；
   - 四大招牌件工艺定标：① 保留 T3 `ComposerSurface` / `ComposerBanner` 液态毛玻璃浮岛；② 以 `kokonut:ai-branches` 曲线分支树 + T3 `TimelineMinimap` 鱼眼渐变几何进化智能轨道；③ 对齐 T3 `ThreadDetailsCard` 的 `280px` 内容贴合悬浮毛玻璃伴侣小卡；④ 借鉴 Open Vetta SVG 外展凹弧连接页签 + 左上 `1px` 描边 `rounded-tl-xl` 右栏；
   - 12 位暖水粉邻居（`headshot` + `half-body`）经 PNG + 内缩 `silhouette` 三步管线编译为透明 WebP（实测 `475.9 KB < 500 KB`，纯黑零白边）；空态摆位定案为 **方案 C（居中精巧留白）**；「关于我」默认类 Google 首字头像 + 上传/同步。
4. **“先搭净台拆积木 → 再由 Opus 5.5 零读烂代码立风格”拆卡重排（已完成）**：
   - 将原 `F0R1`/`F0R2` 升级拆分为 `F0R1`（工程骨架/依赖/字体/WebP/旧页保活）→ `F0R2`（4 组现成好积木全面拆洗 + 交互权威 + AST 结构守卫 + 旧页保活）→ `F0R3`（`Opus 5.5` 零读 T3 巨石代码，专攻 `exodus/ui/` 皮肤、四大招牌件与高保真北极星样板，用户实机拍板），并同步刷新 `F1a–F2` 卡片、三份 `.agents/skills/` 前端技能与 [plans/README](../README.md)。

## 范围外

- 生产代码修改（`F0R1` 起执行）。
- 后端行为合同的具体实现（`B15`、`B16` 已完成，`B17` 归 `F1i` 之后）。

## 验收

- 用户确认 `ui-ux/README.md`、`space-architecture.md`、`DESIGN.md`、前端五轨编排与全部前端卡片（`F0R1–F0R3`、`F1a–F1i`、`F2`）。
- Neon 单评审一轮：设计与行为合同一致、遵守十条前端工程准则、无为展示虚构的状态、卡片依赖与边界自洽。
- `F0R1–F0R3`、`F1a–F1i`、`F2`、`B17` 卡片具备互斥自绿分片、删旧清单、看图审美验收与门禁边界。

## 完成记录

- **2026-11-26 架构定稿与初版拆卡**：更新 `product.md`、`conversations.md`、`architecture.md`、`ui-ux/space-architecture.md`、`ui-ux/README.md`，初拆 `F0R`、`F1a–F1i`、`F2`、`B15–B17`。
- **2026-11-27 议题 B–E 收口与初版 `DESIGN.md`**：确定顶部清空、底角收缩入口、伴侣卡/右键分层、12 位邻居双构图资产就绪（commit `d55108f8`）。
- **2026-11-28 视觉北极星对齐、「拆积木 + 新旧隔离」重排与依赖/图标定案**：
  - 通过隔离北极星预览与真实源码对照（T3 `ComposerSurface` / `ThreadDetailsCard` / `TimelineMinimap`、UI-Vault `kokonut:ai-branches`、Open Vetta `ActivityPanelFrame` / `connected-tab-outline`），锁定：`Ember 暖纸` 默认、纯黑 `松绿` 强调、空态 `方案 C`、`@phosphor-icons/react` 图标、`motion/react` 动效、独立 `exodus/ui/` + `exodus.css`、以及 12 邻居像素对齐内缩去边 WebP 管线（实测 `475.9 KB`）；
  - 将前端底座重排为 `F0R1`（骨架/底座/旧页保活）→ `F0R2`（4 组好积木全面拆洗 + 交互权威 + 守卫 + 旧页保活）→ `F0R3`（`Opus 5.5` 零读旧巨石代码立风格 + 用户真机拍板），并同步刷新全部前端卡片与三份前端技能。
- **2026-11-28 Neon 独立终审收口（`done`）**：
  - 独立评审（`antigravity_2 · gemini-4-neon · high`）核验全部 `D01–D33` 语义、外链、post-`B13R2` `@exodus/client-runtime/*` 符号均无违约，检出 4 项 P1（`exodus.css` `:root` 兜底桥与 `exodus/debug/` 迁移、`F0R2` 波次串行与 `F1h`/`F1i1` 115 个存续 `components/ui/*` 迁移归属、`F1f` 注意力权威指向 `work/attention/attention.ts`、`BotProfileResourceRef` 严守无 `mode` 扩展、`F0R2f` 硬编码色值规则迁至 `oxlint-plugin-exodus` 与 `exodus/ui/` 四子域 ≤12 同级约束 + 新建 `tabs`）及 5 项 P2（移动端 `themePalettes.ts` 保留至二期、`F0R1` 删旧调用点与离线生成工具边界、`plans/README.md` 单写者清单、统一 `ex-*` 玻璃工具类名、清理 6 处过时引用），现已全部实改闭环。`F0` 正式封板，解锁 `F0R1`。
