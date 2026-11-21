# E10 — 前沿主流对标精修、共享元素物理与全量有机动效编排

**状态：已验收归档（2026-11-21；Wave 1 `c1e10ea` 落盘，全栈收口整合于 `main` `0e6fadd`，并入 [`E11`](E11-end-to-end-zero-mock-closeout-and-ux-signoff.md) 签收）。**

> **已验证边界：** `identity-shared-flight.ts` WAAPI FLIP、定宽 `名称 ⇅ 记忆`、`scroll-index-ruler` 高斯波浪刻度条与拖拽吸附、Composer 三态形变、队列弹簧抽屉与等宽数字翻滚、`TurnProcessRow` CSS Grid 展开与 SVG 描边、滑动页签指示器、`rail-fluid-tooltip.tsx`、`usePresence` 双向退场以及 `prefers-reduced-motion` 降级均已在单测与真实 Chromium 中验证；外部付费 LLM 云端联调与未种子化 Garden 自动成忆同属 [`E09`](E09-live-session-streaming-workspace-and-ide-wiring.md) / [`E04`](E04-alaya-integration-acl-and-import-pipeline.md) 标明的 `NOT_VERIFIED` 外界边界。

本卡针对首轮静态精修后仍存在的**“静态截图好看、动态操作生硬、关键规范动效缺失”**痛点，全面对标 **Linear、Apple macOS/iPadOS、Dots、Cursor、T3 Code、Heptabase、Kokonut UI、SmoothUI、Leibox** 的交互手感与空间连续性，逐项落地 [`visual-spec.md §7`](../../ui-ux/visual-spec.md#7-动效系统) 全部动效清单与精细视觉反馈。

## 核心工程与性能铁律

- **GPU-Safe 唯一法则**：严禁对 `width`、`height`（除 CSS Grid `grid-template-rows: 0fr → 1fr` 外）、`top`、`left` 做逐帧过渡；位移、缩放、跨容器飞行一律走 `transform`、`opacity` 或 WAAPI FLIP。
- **不阻塞输入与流式阅读**：退场动画期间立即释放交互焦点，绝不阻挡点击或键盘输入；流式正文自然平滑追加，严禁做逐字淡入或假打字机延迟。
- **高刷与无障碍守卫**：失焦窗口与屏外元素暂停循环动画；`prefers-reduced-motion: reduce` 下所有弹簧位移/缩放/飞行自动降级为 `≤150ms` 纯透明度切换，状态语义完全保留。
- **零硬编码色值与体积红线**：所有颜色一律引用 `tokens.css` 语义变量；单文件严格 `<500` 行。

## 分步可执行切片

### 切片 10.1 — 身份块跨容器共享元素飞行（FLIP）与定宽「名称 ⇅ 记忆」交叉淡换

- **跨容器共享身份迁移（`visual-spec §7.3 #1`）**：
  - 新增独立几何桥模块 `packages/native-client/src/client/shell/identity-shared-flight.ts`：当伴侣栏（面 A，`272px`）开合切换时，采样 Dots 居中悬浮顶栏（`56px` 舞台）与伴侣栏顶部主舞台的光球及身份胶囊包围盒，通过 WAAPI FLIP（`380ms` 低回弹弹簧，`回弹 ≤4%`）实现光球与身份块的连续空间飞行，消除原先“一边瞬时消失、另一边硬切出现”的割裂感。
- **定宽垂直交叉淡换（`visual-spec §7.3 #2`）**：
  - 悬停或键盘聚焦 Bot 身份名称按钮时，在锁定外框宽度（零水平抖动）的前提下，原名称上移淡出、`记忆` 入口自下轻浮淡入（`180ms ease-out`）。

### 切片 10.2 — 长对话右侧比例刻度定位条（Kokonut 高斯波浪放大 + 拖拽吸附）

- **新增 `packages/native-client/src/client/shell/scroll-index-ruler.tsx` + `scroll-index-ruler.css`（`visual-spec §7.3 #5`）**：
  - 在 `Main`、`Room` 与 `Fork` 阅读流右缘停靠极克制的细矿石刻度条（消息数 `>= 4` 或内容超一屏时悄然浮现，静止态不抢正文视觉）；
  - 按真实消息块高度与位置比例排布刻度，当前视口锚点高亮为松绿长刻度；
  - 指针靠近时按高斯核函数 $\exp(-d^2 / 2\sigma^2)$ 平滑呈波浪状横向伸展刻度宽度，并浮现轻毛玻璃单行摘要胶囊（发言者 + 首句摘录）；
  - 支持点击直达与按住上下拖拽实时吸附定位，完美解决长对话迷航痛点。

### 切片 10.3 — Composer 同槽三态形变、等待队列弹簧抽屉/数字翻滚与工具过程弹簧折叠

- **发送 / 空闲 / 停止同槽弹性形变（`visual-spec §7.3 #6`）**：
  - 重构 Composer 主动作按钮：在固定槽位内平滑完成「空态静默圆标 ⇄ 就绪态 `accent-strong` 圆润上箭头 ⇄ 运行态圆角方块停止键」的圆角、底色与图标交叉缩放过渡，配合按下 `scale(0.95)` 微物理反馈。
- **等待队列向上弹簧抽屉与数字翻滚（`visual-spec §7.3 #7, #8`）**：
  - `SessionQueueStrip` 自 Composer 上沿通过弹簧展开/收起，不再瞬时跳变顶起页面；队列条数与左栏未读数字增减统一使用等宽数字上下翻滚过渡（Tabular Rolling Counter）。
- **工具过程折叠弹簧与完成勾号描边（`visual-spec §7.3 #9`）**：
  - `TurnProcessRow` 展开/收起升级为平滑 CSS Grid `0fr → 1fr` 高度插值 + 箭头顺滑旋转；步骤转为 `completed` 时触发 SVG `stroke-dashoffset` 勾号描边动画。

### 切片 10.4 — 滑动页签指示器、左栏流体跟随提示、Room 聚焦聚簇与全站双向退场/骨架微光

- **滑动页签指示块（Linear / Apple 级页签手感）**：
  - 右侧 IDE 五页签顶栏（`文件 / 预览 / 更改 / 终端 / PR`）与个人中心用量时间分段切换升级平滑滑动胶囊/底线指示器，跟手无闪烁。
- **收起态 `64px` 左栏流体跟随提示胶囊（`visual-spec §7.3 #11`）**：
  - 新增 `packages/native-client/src/client/rail/rail-fluid-tooltip.tsx`：左栏收起为 `64px` 图标栏时，悬停不同 Bot/Room 光球由**同一个**浮层胶囊沿纵轴平滑滑移（`translateY`）并自适应插值宽度，替代生硬的原生 `title` 或闪烁重挂载。
- **Room 成员聚焦液态聚簇与 Worker 新生吸附（`visual-spec §7.3 #13, #14`）**：
  - Room 顶栏点击切换聚焦成员时，被聚焦光球通过 FLIP 平滑放大至主位，其余成员柔和收拢成簇；新派发后台 Worker 时，小光球自父 Bot 光球右侧分裂滑出并吸附就位。
- **双向退场编排（`usePresence`）、路由柔光切换、薄荷雾骨架屏与确认回执柔光（`visual-spec §7.3 #18, #19, #20`）**：
  - 新增轻量 `usePresence` 钩子：让模态框、`MemoryDetailDrawer`、各类 `.ex-morph` 浮层具备优雅的 `150ms` 收回原位退场过渡（退场期 `pointer-events: none` 零阻塞）；
  - 路由切换（`Main` ↔ `Room` ↔ `Fork/Worker` ↔ `个人中心` ↔ `全局设置`）加入克制的 `180ms` 空间淡入微位移；
  - 为实时会话加载、IDE 文件/Diff 读取、记忆图谱加载提供统一的薄荷雾微光扫掠骨架（Skeleton Shimmer），并为归档交接/彻底删除/导入提交确认窗加入收到真实回执前的柔光流转态。

## 验收门禁（Done Means）

1. Playwright 实机浏览器交互与动效专项测试覆盖：伴侣栏开合 FLIP 共享飞行不丢帧不遮挡、定宽 `名称 ⇅ 记忆` 零水平位移、右侧刻度条高斯波浪响应与点击跳转准确、队列抽屉与 `TurnProcessRow` 折叠顺滑、收起态左栏流体提示跟随、浮层退场动画完成后正常卸载、以及 `prefers-reduced-motion: reduce` 降级断言全绿。
2. 全部改动源码单文件 `<500` 行，`tokens.css` 外零硬编码色值，零 emoji，通过 `pnpm build && TMPDIR=/tmp pnpm check`。
