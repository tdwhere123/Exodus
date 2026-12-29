# 第 1 批 · 从动态关联一条变化

[返回六批计划](matter-continuity.md) · **第 1 批待实施，起点为同一主体的跨域回归。** 首个合并点只涉及本人、两件已有事项和一条已入账的公开 Feed 新增记录。先做后端，后接界面。无须先调整 Main、Pi 或自动工作。

## 要演示的行为

本人在动态选中一条新增记录，关联到事项 A。从 A 回到原记录，刷新后从 A 再次点击仍能定位。重复关联 A，再关联 B。只从 A 解除，B 仍可回看，动态只显示 B。旧的整理回执、后退缓存和断线重试都不能让 A 的关系复活。

把采集和规则运行固定在演示开始之前。记录操作前后的订阅、正式事实、规则投递、工作派发和模型请求，**五项增量均为零**。正文仍归原来源，引用不授予 Bot 阅读权，也不意味着持续跟踪该订阅。

## 静态核对与首个失败样例

从 [Feed 测试](../../apps/server/test/observation/feed/ObservationFeedLive.test.ts) 和[新闻披露测试](../../apps/server/test/observation/news/newsDisclosure.test.ts) 复用真实 SQLite 写入路径。先提交静默基线，再产生一条可定位的 `external.news` 新变化。在[事项测试](../../apps/server/test/work/matter/matters.test.ts) 内让同一人经生产查询看到动态，核对正式来源与修订，尝试将它加入 A。分别记录解码、来源定位、授权、写入、投影的结果，确认第一处拒绝。以下是代码检查所得，尚未跑这个跨域样例。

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
- [客户端查询](../../packages/client-runtime/src/work/item/matterQueries.ts)目前观察事项修订和本地刷新。撤权时事项版本可能不变，须验证已打开的详情、反查数量、事项入口和后退缓存同步失效。必要时接入既有来源失效通知，只刷新受影响的查询。

## 合入检查与撤回

1. 先在原测试里复现拒绝，再跑成功、重复、并发、满额、跨事项解除、过期修订、错配订阅、删除、暂停及撤权。覆盖事务回滚与提交后回执丢失。对照原消息整理和快照分享行为。
2. 用真实服务读回数据库，重启后再看 A、B。检查首屏外深链、脱敏投影和旧客户端修改正文。用本地可编程端点检查实际模型输入，区分验证分享所需的测试回合和演示自身的零调用。
3. 客户端依次打开 33 个不同事件，确认首条已从 32 项回执中淘汰。从仍关联它的 B 点击，重新核验并精确定位。再测刷新、断线重连换代和切换主体，旧回执均不可复用。保持页面打开撤权且不改事项，检查上列四处均不泄露，仍能清理失效引用。
4. 桌面和窄屏分别演示关联、取消、冲突、回看与失效。交接记录保留脱敏的前后计数、回执、授权结果、审查结论和未验项。

```bash
pnpm exec vp test run apps/server/test/work/matter/matters.test.ts apps/server/test/observation/news/newsDisclosure.test.ts apps/server/test/observation/feed/ObservationFeedLive.test.ts apps/server/test/observation/awareness/milestoneDeepLink.test.ts --maxWorkers 1
pnpm exec vp test run apps/server/test/testkit/pi/piSharedMatters.integration.test.ts apps/server/test/integration/automationAndDisclosure.e2e.test.ts --maxWorkers 1
```

以上是起跑入口，新增跨域和界面样例后纳入同批验证。撤回时先关闭新增接纳和入口，保留原文、已存引用及安全读写保护。无法识别新引用的旧服务不可直接覆盖这些事项。首批不新增事件表、关联服务、订阅类型、授权体系、后台任务或 Pi 工具。
