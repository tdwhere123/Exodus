# F0 — 前端产品架构、信息架构与设计契约

| 状态        | 依赖 | 负责          | 评审 |
| ----------- | ---- | ------------- | ---- |
| in_progress | —    | 协调者 + 用户 | Neon |

**输入与产出**：[ui-ux/README.md](../../ui-ux/README.md)、[ui-ux/space-architecture.md](../../ui-ux/space-architecture.md)、[product.md](../../specs/product.md) D29–D33 及修订后的 D14、D18、D19、D27、[conversations.md](../../specs/conversations.md)、[rich-content.md](../../specs/rich-content.md)。

## 目标

与用户定稿以 Space 为基础的前端产品架构、信息架构、核心交互规则、复用策略与 `DESIGN.md`，并据此拆出紧凑执行卡片：`F0R`（Space 基座与集中减负）→ `F1a–F1i`（按能力域实现与随卡替代）→ `F2`（精修与全局审计），以及前端设计引出的后端回补卡 `B15–B17`。

## 范围内

1. **产品理念与架构（已完成）**：对话是接入形态；以 Space 组织前端；三种切换分离与交互目标；Worker 与 Bot 身份分离及派发、回报、提问、准入、送达语义；待处理与动态；阅读游标；组件启用独立于授权；动效分层。写入 `product.md`、`conversations.md`、`architecture.md` 与两份 ui-ux 文档。
2. **默认空间与核心交互（已完成）**：壳层、通讯录与 Presence、Worker、Fork、Room 的流程与状态呈现（ui-ux README §3）。
3. **调研与候选方向（已完成）**：参考产品、布局引擎、多主体信息架构、依赖、现存界面盘点、Open Vetta 资源区与 Git、油画风格与头像、中文字体（本地 `.do-it/tmp/f0-research/R1–R8`、`R2b`），结论以候选方向记录，不锁定。
4. **拆卡（已完成）**：本卡收尾时拆出 `F0R`、`F1a–F1i`、`F2`、`B15–B17` 并更新 [plans/README](../README.md) 总表。
5. **待设计议题（进行中）**：按 [ui-ux README §5](../../ui-ux/README.md#5-待设计议题f0-内继续作为-f1-设计门) 的议题 B–E 与用户逐项确认；每个议题定稿即解锁对应 F1 卡的设计门，结论写入 ui-ux 文档。
6. **`DESIGN.md` 定稿（进行中）**：语义 Token 终值（浅色、深色）、字阶、间距、圆角、图标、动效曲线、头像素材规范（纹章库制作与验收标准）、OpenVSX 主题导入的去留；保持精简 `<20 KB`。可在 F0R 新外壳与开发期画廊中迭代原型。

## 范围外

- 生产代码修改（`F0R` 起执行）。
- 后端行为合同的具体实现（归 `B15–B17`）；若后续议题需要新的后端合同，先改 specs 与对应后端卡。

## 验收

- 用户确认 ui-ux README、`space-architecture.md`、议题 B–E 结论与 `DESIGN.md`。
- Neon 单评审一轮：设计与行为合同一致、遵守十条前端工程准则、无为展示虚构的状态。
- `F0R`、`F1a–F1i`、`F2`、`B15–B17` 卡片具备互斥自绿分片、删旧清单与评审/门禁边界。

## 完成记录

- **2026-11-26 架构定稿与拆卡**：确认决定记录于本地 `.do-it/tmp/f0-design/decisions.md`；规范更新 `product.md`（§1 原则、§2、§3、D14、D18、D19、D27、D29–D33、§5、§7）、`conversations.md`（§3、§7、§8、§10）、`architecture.md`（流图、Automation 行、WorkItem origin、受控 Automation 执行）；新增 `ui-ux/space-architecture.md`，重写 `ui-ux/README.md`；拆出 `F0R`、`F1a–F1i`、`F2`、`B15`、`B16`、`B17`。
- **待完成**：议题 B–E、`DESIGN.md`；独立评审（用户安排）。
