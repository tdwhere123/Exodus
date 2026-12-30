# 第 1 批 · 从动态关联一条变化

[返回六批计划](matter-continuity.md) · **已整合，代码复审通过。** 首个合并点只涉及本人、两件已有事项和一条已入账的公开 Feed 新增记录。见[验证记录](#验证记录)。

## 要演示的行为

本人在动态选中一条新增记录，关联到事项 A。从 A 回到原记录，刷新后从 A 再次点击仍能定位。重复关联 A，再关联 B。只从 A 解除，B 仍可回看，动态只显示 B。旧的整理回执、后退缓存和断线重试都不能让 A 的关系复活。

把采集和规则运行固定在演示开始之前。记录操作前后的订阅、正式事实、规则投递、工作派发和模型请求，**五项增量均为零**。正文仍归原来源，引用不授予 Bot 阅读权，也不意味着持续跟踪该订阅。

## 静态核对与首个失败样例

复用 [Feed 测试](../../apps/server/test/observation/feed/ObservationFeedLive.test.ts) 和[新闻披露测试](../../apps/server/test/observation/news/newsDisclosure.test.ts) 的真实 SQLite 写入路径。[跨域基线](../../apps/server/test/work/matter/matterEvidenceBaseline.test.ts)已确认首个快照入账但无投递。下一条 `external.news` 新增事件可定位，正式来源已提交，本人获准读取，动态只给脱敏标题和来源修订。整稿可解码，预览返回不可用，通用写入在草稿来源检查处拒绝。以下为改前机制。

| 现状                                                                                                                                        | 对实现的约束                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [事项契约](../../packages/contracts/src/work/matter/matters.ts) 的 `MatterDraft.sources` 已容纳 64 个带修订的引用，文档另有字段             | 沿用 `SourceRevisionRef`。仅在实测持久化无法保真时重议迁移                     |
| [事项服务](../../apps/server/src/work/matter/matters.ts) 的 `usableSources` 只接纳私聊消息、群聊消息、工作产物。`validDraft` 被多个入口共用 | 同时审查整理、整稿编辑、预览、增量编辑和回查。直接扩大白名单会扩大其他写入口   |
| `editText` 同时写正文、可追加来源并写整理回执。`readReceipts` 依赖回执和当前草稿，`discussionLinks` 只定位消息                              | 新关系不产生对话整理回执。从草稿查询当前关联，保持原有消息跳转语义             |
| [动态投影](../../apps/server/src/observation/awareness/observationProjectionRows.ts) 对 `user_private` 有脱敏处理                           | 公开网址不决定记录的可见范围。能定位事件、能读标题及正文、可向模型披露分别核准 |

若生产动态只能显示脱敏记录，先说明可回到哪一级、能展示哪些字段。若连本人也无法安全定位该条记录，先修正原查询的可见性或收窄样例，再验收回看。不得从底层账本拼出界面无权返回的内容。

## 实施顺序

### 1. 在已有读路径核对同一条事实

先在[深链测试](../../apps/server/test/observation/awareness/milestoneDeepLink.test.ts)验证首屏之外的记录。沿用[请求构造](../../packages/client-runtime/src/protocol/resource-ref/notifications.ts)、[服务端入口](../../apps/server/src/transport/ws/handlers/exodusQueryHandlers.ts)和[深链解析](../../apps/server/src/observation/awareness/milestoneDeepLink.ts)。已有的 [readExactObservationSummary](../../apps/server/src/observation/awareness/observationFocus.ts) 按订阅、事件、来源和修订精确取一条摘要，排除已撤销或删除的订阅，私有标题脱敏，不读正文。本批不翻遍历史，不新增事件定位 RPC。

- **写入独立核验。** 复用[正式来源](../../apps/server/src/source/reader/SourceReader.ts)、[观察来源解析](../../apps/server/src/observation/truth/observationSourceReader.ts)和[主体授权](../../apps/server/src/access/disclosure/SourceAuthorization.ts)。在事项事务中核对当前主体、归属及四项定位信息，限已发布、未删除的 Feed 新增事件。不得调用界面打开流程，也不采信客户端的标题、网址、替代订阅或旧回执。
- **每次回看重新解析。** 事项只存来源版本。服务端从正式来源还原完整目标，按当前权限解析。保留原请求的 `sourceRevision` 选择聚焦模式，经 [openWithVerifiedObservationFocus](../../apps/web/src/environments/observationFocusReceipts.ts) 打开。[详情页](../../apps/web/src/domains/environment/observation/observationFocus.tsx)只用同环境、会话、代次的有效回执。原详情页直接刷新不承诺恢复，若需支持则由导航重新解析，禁止持久化旧摘要或在详情页另行补查。
- 回看和反查均区分暂停采集与撤回读取权，历史可见性遵循原来源决定。删除、卸载、换代及重装不得借新身份复活旧权限。不可见与不存在对外一致，隐藏标题、命中数和旧缓存。
- 账户邮件、个人来源、工作报告、静默基线及整条订阅不进入本批。对已有消息和工作产物维持原验证。

### 2. 在原事项命令内增减单条引用

现有 `editText` 会改写正文并写整理回执，因此在 `MatterChange` 内增设关联和解除两种操作。沿用 `changeMatter` 的本人权限、`requestId`、命令指纹、`matterId`、`expectedVersion` 与事务。只传目标事项和单个来源版本，正文、其他引用、文档、分享、建议和整理回执保持原样。只触发已有的事项失效通知。

| 输入或竞态                               | 预期                                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 相同请求重放，或同一请求号换了参数       | 前者返回原回执，后者按原准入拒绝。解除后重放旧关联也不能重复执行                                                      |
| 新请求基于最新版本重复关联同一来源及修订 | 至多一个有效引用。无变化不增加版本。不同修订单独核验，禁止静默换成最新版                                              |
| 旧版本与用户编辑并发                     | 返回版本冲突，保留未提交的输入，重读后重新确认。不可用旧整稿覆盖新正文                                                |
| 第 65 个不同引用                         | 提示选择要移除的证据，不挤掉旧项，不泄露隐藏项详情。重复项在容量判定前处理                                            |
| 解除 A，或目标已不可见                   | 只改 A 的当前选择。不得靠猜来源 ID 探测存在性。保留无权回写的其他引用，失效项清理由事项持有者在不披露原文的前提下处理 |

把 `organize`、`edit`、`editText`、预览、撤销、接受建议和旧客户端整稿写入纳入回归。不得整体放宽 `usableSources`。旧编辑器仍可改正文，服务端保留既有环境引用，拒绝夹带新增或有损替换。失权后本人可按草稿已有引用解除，无需读取原来源。先证明旧读写路径安全，再开启新增。

### 3. 投影与交互

- 在 `queryMatters` 本人投影中返回获准的回看目标。反查复用 `readReceipts` 对当前草稿中 `sourceId` 和 `revision` 的匹配条件，去掉对整理回执存在的依赖。仅按需查当前打开的事件，避免全量拉取私稿。只有查询成本实测超标才考虑可重建索引。
- [共享事项入口](../../apps/server/src/work/matter/sharedMatters.ts) 继续使用已披露快照。测试关联前后、撤权前后，Bot、Room、Fork 均不能凭事项 ID 或旧快照取得未披露的事件、标题或数量。
- 在[动态详情](../../apps/web/src/domains/environment/observation/ObservationResourceView.tsx)复用[事项选择](../../apps/web/src/domains/work/matter/MatterTimeline.tsx)。从反查结果经本地资源导航打开原事项，按本人读权限取内容。在[事项详情](../../apps/web/src/domains/work/matter/MatterResourceView.tsx)回看或解除。成功后两端一致，失败保留选择。不复制正文，不建关联表或反向监听。
- **按[前五批复盘](matter-continuity.md#前五批复盘)简化。** 在「关联到事项」入口明确标明点击目标即关联，成功后可解除。普通选择不再重复确认。版本冲突时展示变化、保留选择，由用户重新决定。结果未知时先查关联状态。 Colab Chromium 已通过动态详情与活动页的 8 项浏览器测试，覆盖选择即关联、版本冲突和重试。
- [客户端查询](../../packages/client-runtime/src/work/item/matterQueries.ts)同时观察事项修订、本地刷新和 Feed 订阅状态。撤权时事项版本可能不变，须验证已打开的详情、反查数量、事项入口和后退缓存同步失效。

## 合入检查与撤回

1. 先在原测试里复现拒绝，再跑成功、重复、并发、满额、跨事项解除、过期修订、错配订阅、删除、暂停及撤权。覆盖事务回滚与提交后回执丢失。对照原消息整理和快照分享行为。
2. 用真实服务读回数据库，重启后再看 A、B。检查首屏外深链、脱敏投影和旧客户端修改正文。用本地可编程端点检查实际模型输入，区分验证分享所需的测试回合和演示自身的零调用。
3. 客户端依次打开 33 个不同事件，确认首条已从 32 项回执中淘汰。从仍关联它的 B 点击，重新核验并精确定位。再测刷新、断线重连换代和切换主体，旧回执均不可复用。保持页面打开撤权且不改事项，检查上列四处均不泄露，仍能清理失效引用。
4. 桌面和窄屏分别演示关联、取消、冲突、回看与失效。交接记录保留脱敏的前后计数、回执、授权结果、审查结论和未验项。

撤回时先关闭新增接纳和入口，保留原文、已存引用及安全读写保护。无法识别新引用的旧服务不可直接覆盖这些事项。首批不新增事件表、关联服务、订阅类型、授权体系、后台任务或 Pi 工具。

## 验证记录

2026-12-29，从 `fa1ae9e4c` 开始实施。服务端复审到 `d65b5cf94`，前端分享与聚焦修复复审到 `e4911ec16`，普通历史页修复复审到 `e9ecb36ec`。未遗留已确认的阻塞项。

- [事项回归](../../apps/server/test/work/matter/matterEvidence.test.ts)用本地 RSS 采集器和真实 SQLite。基线与新增共两次请求。关联 A、重复关联 A、关联 B、解除 A、重放 A 后只剩 B。采集请求、订阅、事实、投递、WorkItem、尝试、运行和 outbox 均无增量。数据库关闭重开后重放旧请求仍只剩 B。回执插入失败时正文、版本、事件和回执一并回滚，相同请求可再提交。
- [Pi 回归](../../apps/server/test/testkit/pi/piSharedMatters.integration.test.ts)用真实 Main 和本地可编程端点。上述关联与解除操作的模型请求增量为 0。另行发起的分享验证回合比对完整工具结果，关联前、关联后和来源撤权后均未披露私稿或事件。Room、Fork 和 Worker 在[工具策略](../../apps/server/test/access/tool-policy/toolExposurePolicy.test.ts)层不可搜索、不可调用。只读本人经[组合 WS 处理器](../../apps/server/test/transport/ws/handlers/handlers.test.ts)可查询、不可写。
- 独立审查后实测复现了隐藏消息丢失、无文件权限时文档丢失、编辑期间文档恢复后被覆盖、满额后无法释放失效消息四种情形。整稿编辑现在合并验证过的引用，省略不再表示删除。可读 Feed 按来源和修订解除，失效项仅按草稿版本和位置清理，服务端再次核验。未增加主动移除有效普通消息或文档的入口。
- 筛选动态按完整来源修订精确打开。聚焦摘要核对会话和 Feed 版本，换代后原回执失效。第 33 条淘汰首条、重新打开、临时同步、撤权、切环境和 280 像素窄栏均有 Chromium 回归。本人打开的详情与反查在任一 Feed 配置变化时刷新，不因普通事件或游标推进刷新。该范围比单条订阅更宽，暂未量化大量打开页面时的开销。

临时重读会隐藏敏感详情并保留未提交的进展、分享草稿、关联选择和分页。事项版本改变后重新确认，撤权或换代后清除相关状态。测试覆盖精确回看和普通历史第二页。

Colab 使用 Node 26.13.1、pnpm 12.14.0。各组有交集，测试数不累计。服务端定向 88 项，核心回归 54 项，客户端查询 3 项，动态投影 6 项，Chromium 39 项通过。

`7b9709c09` 整合检查包含第 2 批无归属回归。相对 `fa1ae9e4c` 的格式、lint、两项 Knip、结构、34 个包类型检查、19 个文件的 142 项测试和 12 项 React 编译检查均通过。全仓 lint 另有 16 条警告，改动文件 lint 无警告。浏览器夹具中有本地主环境发现警告。

```bash
pnpm --dir apps/server exec vp test run test/work/matter/ test/work/document/workbenchDocuments.test.ts test/observation/awareness/milestoneDeepLink.test.ts test/observation/news/newsDisclosure.test.ts test/observation/feed/ObservationFeedLive.test.ts test/integration/automationAndDisclosure.e2e.test.ts test/testkit/pi/piSharedMatters.integration.test.ts test/access/tool-policy/toolExposurePolicy.test.ts test/transport/ws/handlers/handlers.test.ts --maxWorkers 2
pnpm --dir apps/server exec vp test run CommandAdmission.test.ts SourceAuthorization.test.ts piToolCeiling piNodeTransportGuard executionMcp personaMcp personaInjection --maxWorkers 2
pnpm --dir packages/client-runtime exec vp test run test/work/item/matterQueries.test.ts --maxWorkers 1
pnpm --dir apps/web exec vp test run activityProjection.test.ts --maxWorkers 1
pnpm --dir apps/web exec vp test run --project browser ObservationEvidence.browser.test.tsx ConnectedContactsWorkspace.browser.test.tsx Matter.browser.test.tsx ObservationResourceView.browser.test.tsx ActivityObservation.browser.test.tsx --maxWorkers 2
pnpm typecheck
pnpm lint
pnpm check:structure --base-ref fa1ae9e4c
pnpm run knip:check:files && pnpm run knip:check:exports
pnpm check:changed fa1ae9e4c --concurrency 2
```

**NOT_VERIFIED** 包括真实外部 Feed、Room/Fork 模型回合、真实网络 WS 断线、Electron 桌面与真机。浏览器用例使用受控服务响应，WS 组合测试用 RpcTest。未把各层分开通过计作一条端到端人工演示。
