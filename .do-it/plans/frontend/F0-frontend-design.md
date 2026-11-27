# F0 — 前端产品架构、信息架构与设计契约

| 状态        | 依赖 | 负责          | 评审 |
| ----------- | ---- | ------------- | ---- |
| in_progress | —    | 协调者 + 用户 | Neon |

**输入与产出**：[ui-ux/README.md](../../ui-ux/README.md)、[ui-ux/space-architecture.md](../../ui-ux/space-architecture.md)、[ui-ux/DESIGN.md](../../ui-ux/DESIGN.md)、[product.md](../../specs/product.md) D29–D33 及修订后的 D14、D18、D19、D27、[conversations.md](../../specs/conversations.md)、[rich-content.md](../../specs/rich-content.md)。

## 目标

与用户定稿以 Space 为基础的前端产品架构、信息架构、核心交互规则、复用策略与 [DESIGN.md](../../ui-ux/DESIGN.md)，定稿前端五轨子智能体编排与双轨看图评审纪律，并据此拆出紧凑执行卡片：`F0R1`（空间与视觉底座）→ `F0R2`（交互权威、内核抽取与结构守卫）→ `F1a–F1i`（按能力域实现与随卡替代）→ `F2`（精修与全局审计），以及前端设计引出的后端回补卡 `B15–B17`。

## 范围内

1. **产品理念与架构（已完成）**：对话是接入形态；以 Space 组织前端；三种切换分离与交互目标；Worker 与 Bot 身份分离及派发、回报、提问、准入、送达语义；待处理与动态；阅读游标；组件启用独立于授权；动效分层。写入 `product.md`、`conversations.md`、`architecture.md` 与 `ui-ux/` 文档。
2. **默认空间、核心交互与议题 B–E（已完成）**：顶部极致清空（仅留字标/空间下拉与有事才现的待处理暖点；设置与工作/动态收缩入口沉至导航槽底角，点击在右栏或临时层打开）、导航槽通讯录（支持 `52px` 窄图标轨）、左缘 `18px` 静息智能细轨与 `B16` 视口阅读游标、高频伴侣卡 vs 低频右键管理（Room 同构）、Composer 极简与暂停队列条、Open Vetta 连接式右栏与单写者只读提示/三选一冲突条。全部沉淀至 [ui-ux/README.md](../../ui-ux/README.md) 与 [space-architecture.md](../../ui-ux/space-architecture.md)。
3. **视觉契约 `DESIGN.md` 与主题收口（已完成）**：复用 `packages/shared/src/appearance/themePalettes.ts`——浅色提供 **`Grove`（默认）/ `Ember`（暖纸）/ `Ocean`（清蓝）**，暗黑模式统一取**纯黑中性暗黑（`T3_CODE_DARK_THEME_COLORS`，弃用有色深绿/深棕/深蓝暗底）**；淘汰 `t3-chat`、`iris` 与 OpenVSX 主题导入；确定中文字体本地切片管线、六档字阶、空间比例、三层动效与邻居双构图头像规范；清理重写 `.agents/skills/` 三份前端技能消除营销页冲突。
4. **拆卡与前端五轨子智能体配比（已完成）**：拆出 `F0R1`、`F0R2`、`F1a–F1i`、`F2`、`B15–B17`，对齐 `B13R2` 12+2 领域路径，更新 [plans/README](../README.md) 总表与 §4.1（审美主笔 `AGY1 Opus 5.5 high → AGY2/1 Neon high`、硬注 `cursor` 不可自动编排、硬状态机 `Sol high`、拼装 `AGY2/1 Hydrogen xhigh`、清理与门禁 `AGY2/1 Hydrogen high` 替代 Grok、双轨看图评审）。
5. **视觉素材定调（一期基线已就绪）**：用户在 `.do-it/tmp/asset-inbox/` 完成 **12 位暖水粉邻居（`headshot` + `half-body`）** 基线素材（一期先以此 12 位 + 自定义上传为准，后续按需扩充）；空态/欢迎页直接由 `half-body` 承载，头像与 `half-body` 具体空间摆位（如居中对齐 Composer 正上方）留待 `F1a`/`F2` 实机调优；「关于我」默认类 Google 首字头像 + 上传/同步。

## 范围外

- 生产代码修改（`F0R1` 起执行）。
- 后端行为合同的具体实现（归 `B15–B17`）。

## 验收

- 用户确认 `ui-ux/README.md`、`space-architecture.md`、`DESIGN.md`、前端五轨编排与全部前端卡片。
- Neon 单评审一轮：设计与行为合同一致、遵守十条前端工程准则、无为展示虚构的状态。
- `F0R1`、`F0R2`、`F1a–F1i`、`F2`、`B15–B17` 卡片具备互斥自绿分片、删旧清单、看图审美验收与门禁边界。

## 完成记录

- **2026-11-26 架构定稿与初版拆卡**：更新 `product.md`、`conversations.md`、`architecture.md`、`ui-ux/space-architecture.md`、`ui-ux/README.md`，初拆 `F0R`、`F1a–F1i`、`F2`、`B15–B17`。
- **2026-11-27 议题 B–E 收口、`DESIGN.md` 落盘与前端细化**：
  - 确定顶部极致清空 + 导航槽底角收缩入口 + 右栏承载、左缘静息智能细轨、高频伴侣卡 vs 低频右键管理、`B16` 视口游标、单写者只读与三选一冲突条；
  - `DESIGN.md` 收口为浅色 **`Grove`（默认）/ `Ember`（暖纸）/ `Ocean`（清蓝）** + 唯一**纯黑中性暗黑（`T3_CODE_DARK_THEME_COLORS`）**，淘汰其余内置主题与 OpenVSX 导入；完成 12 位暖水粉邻居（`headshot` + `half-body`）双构图与「关于我」首字/上传头像收口；
  - 将 `F0R` 拆为 `F0R1`（空间与视觉底座）+ `F0R2`（交互权威、内核抽取与结构守卫），全部前端卡对齐 `B13R2` 12+2 领域路径与前端五轨子智能体配比，重写三份前端技能，清理 `.do-it/tmp/f0-{design,research}/`。
- **待完成**：Neon 独立评审（用户安排）。
