# Exodus UI/UX 规范镜像

本目录是 Notion 现行 **交互、视觉与组件参考** 三页的仓库内完整原文镜像，供离线阅读与交叉引用。产品对象与运行语义见 [`../specs/README.md`](../specs/README.md)；启动计划与任务卡见 [`../plans/README.md`](../plans/README.md)。

每条规则只在职责所属文档维护完整定义。遇到表述差异时按职责归口，禁止实现自行挑选有利版本，也禁止把候选素材、Demo 或历史源码线索当成已接通能力。

## 分区作战规范（`zones/`，推荐首读）

为避免单次通读超大完整镜像（`AGENTS.md` 规定禁止单次整读 `>30 KB` 文件），日常前端实现与审查**优先单次通读对应分区文件（每份均 `<15 KB`）+ [visual-spec.md](visual-spec.md)**；下方三份完整原文镜像继续保留作归档与溯源对照。

| 分区文件 | 负责区域 | 对应原规范章节 |
| --- | --- | --- |
| [zones/01-shell-and-left-rail.md](zones/01-shell-and-left-rail.md) | 应用骨架、三层权威、首次/日常创建、左栏导航、徽标语义与 Mint Mist / 油画微缩天象光球基础 | UX §1、§2、§4；Visual §1–§6 |
| [zones/02-center-chat-and-identity.md](zones/02-center-chat-and-identity.md) | 中央三视图（`Main`/`Fork`/`Worker` 只读）、与右栏分支图双向同步、身份块迁移、`记忆` 浮层、过程折叠与富表达 | UX §5、§6（记忆）、§8；Visual §4、§6–§7 |
| [zones/03-right-panel-and-work-tracks.md](zones/03-right-panel-and-work-tracks.md) | 右栏 4 纯图标 Tab、顶部大/中/小「光球在上 + 名称在下」身份条与右键菜单、下部 `Main`/`Fork`/`Worker` 分支拓扑图直切中央视图、工作轨道与 `待处理` | UX §9、§10、§11（L278–280）；Visual §6–§7（2026-11-20 同步） |
| [zones/04-composer-and-queue.md](zones/04-composer-and-queue.md) | Context 用量环与真实快照、Composer 主体、Model/Effort 与整 Turn 冻结、`@` 类型引用与附件、`cwd` 归属、per-Session FIFO 队列 / Steer / Stop 与 IME | UX §6（Context）、§7；Visual §5–§7 |
| [zones/05-room-collaboration.md](zones/05-room-collaboration.md) | Room 创建与 `Coordinator` 交接、`@` 精准路由、共享时间线 `seq` 与原位流式、跨 Bot 选择性同步、多收件人忙闲与追加更正、Room 共享记忆与撤权 | UX §11；Visual §3.1、§3.4 |
| [zones/06-profile-memory-and-settings.md](zones/06-profile-memory-and-settings.md) | 历史导入与脱敏、个人中心四 Tab（总览/用量/记忆/模型连接）、Alaya 有界图谱与治理、权限/Skills、Bot 归档/永久删除、恢复与后置 Rewind | UX §3、§12–§15；Visual §2.2、§8 |

## 完整原文镜像（归档与溯源）

| 本地文件 | 对应规范 | 负责回答 |
| --- | --- | --- |
| [ux-ui-design.md](ux-ui-design.md) | Exodus｜前端 UX/UI 设计 | **交互与行为权威**：每个用户操作的对象、触发、生效时点、真实回执反馈、异常与返回路径。视觉微调不得改变其路由与状态语义。 |
| [visual-spec.md](visual-spec.md) | Exodus｜视觉规范 | **视觉落地权威**：Mint Mist（薄荷雾）色板与语义 Token、Bot 身份光球、打包 OFL 字体（Inter / 思源黑体 / JetBrains Mono / 霞鹜文楷）、布局尺寸与圆角、Lucide 图标、分级动效与状态外观。不改变权限、执行顺序或成功判定。 |
| [ui-components-and-api-reference.md](ui-components-and-api-reference.md) | Exodus｜UI 组件与接口参考 | **参考索引而非需求清单**：UI-Vault / Leibox 候选交互与动效、许可证与采用边界，以及历史 DSH 源码线索（如 `fcc0ad462`、`e8f7b93`）。源码存在或 Demo 可跑不代表已接通，也不代表已获商用/分发授权。 |

## 使用约定

- 开发特定界面区域时，优先一次读完对应的 `zones/*.md` 与 [visual-spec.md](visual-spec.md)；需要追溯历史完整表述或原始链接时，再用 `rg` 定位并分段查阅 [ux-ui-design.md](ux-ui-design.md) 与 [ui-components-and-api-reference.md](ui-components-and-api-reference.md)。
- 实现界面行为时以 [ux-ui-design.md](ux-ui-design.md)（及各分区规范中同步的已确认修订）为准；实现外观、字体、光球与动效时以 [visual-spec.md](visual-spec.md) 为准并按本页 Token 重绘。
- [ui-components-and-api-reference.md](ui-components-and-api-reference.md) 只提供候选与证据。**Leibox 不授予任何代码、设计或素材的复制、分发或商用权**（见其 [来源与使用说明](https://leibox.pantoria.cn/copyright)）；不得把整站当作 MIT，不得把参考代码直接迁入仓库。UI-Vault 条目仍须按拟采用的固定版本逐项核对许可与版权/修改说明。
- 文中 DSH `master` / 历史提交链接是接线线索，不是当前锁定部署版本的证明。
- 本目录文件为 Notion 原文的仓库内完整权威副本（含最后编辑时间），日常开发与审查直接以本地文件为准，无需在线依赖 Notion；确需调整规范语义时就地更新职责所属文件，避免另起第二套竞争文档。
