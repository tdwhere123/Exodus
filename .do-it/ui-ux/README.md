# Exodus UI/UX 规范镜像

本目录是 Notion 现行 **交互、视觉与组件参考** 三页的仓库内完整原文镜像，供离线阅读与交叉引用。产品对象与运行语义见 [`../specs/README.md`](../specs/README.md)；启动计划与任务卡见 [`../plans/README.md`](../plans/README.md)。

每条规则只在职责所属文档维护完整定义。遇到表述差异时按职责归口，禁止实现自行挑选有利版本，也禁止把候选素材、Demo 或历史源码线索当成已接通能力。

## 本目录文件

| 本地文件 | 对应规范 | 负责回答 |
| --- | --- | --- |
| [ux-ui-design.md](ux-ui-design.md) | Exodus｜前端 UX/UI 设计 | **交互与行为权威**：每个用户操作的对象、触发、生效时点、真实回执反馈、异常与返回路径。视觉微调不得改变其路由与状态语义。 |
| [visual-spec.md](visual-spec.md) | Exodus｜视觉规范 | **视觉落地权威**：Mint Mist（薄荷雾）色板与语义 Token、Bot 身份光球、打包 OFL 字体（Inter / 思源黑体 / JetBrains Mono / 霞鹜文楷）、布局尺寸与圆角、Lucide 图标、分级动效与状态外观。不改变权限、执行顺序或成功判定。 |
| [ui-components-and-api-reference.md](ui-components-and-api-reference.md) | Exodus｜UI 组件与接口参考 | **参考索引而非需求清单**：UI-Vault / Leibox 候选交互与动效、许可证与采用边界，以及历史 DSH 源码线索（如 `fcc0ad462`、`e8f7b93`）。源码存在或 Demo 可跑不代表已接通，也不代表已获商用/分发授权。 |

## 使用约定

- 实现界面行为时以 [ux-ui-design.md](ux-ui-design.md) 为准；实现外观、字体、光球与动效时以 [visual-spec.md](visual-spec.md) 为准并按本页 Token 重绘。
- [ui-components-and-api-reference.md](ui-components-and-api-reference.md) 只提供候选与证据。**Leibox 不授予任何代码、设计或素材的复制、分发或商用权**（见其 [来源与使用说明](https://leibox.pantoria.cn/copyright)）；不得把整站当作 MIT，不得把参考代码直接迁入仓库。UI-Vault 条目仍须按拟采用的固定版本逐项核对许可与版权/修改说明。
- 文中 DSH `master` / 历史提交链接是接线线索，不是当前锁定部署版本的证明。
- 本目录文件为 Notion 原文的仓库内完整权威副本（含最后编辑时间），日常开发与审查直接以本地文件为准，无需在线依赖 Notion；确需调整规范语义时就地更新职责所属文件，避免另起第二套竞争文档。
