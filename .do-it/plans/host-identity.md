# 一期单主宿主与身份连续性

## 当前与边界

一个数据根只有一个 user。迁移为它分配随机 localSubjectId，保留 Bot、Main、项目与 personaAboutMe，旧资料的注册日期仍未知。Google 仅在显式 OAuth 成功后把 userinfo 的 sub 与本地主体存入同一份受保护资料。accountGetGoogleProfile.linkState 区分 unlinked、profile_only、linked。显示名、邮箱、头像均无授权效力。退出清除 Google 关联，不改本地归属。其他渠道尚未接入。

## 前端接线

- 用已确认的 environmentId、GET /api/auth/session 返回的 authenticated=true 与 localSubjectId、conversationId 分区草稿与缓存。任一身份未知时暂停读取和发送，不回退到其他分区。设备偏好和未发送草稿留在客户端。宿主 settings、keybindings、个人资料为共享数据。
- 普通配对由有 access:write 的签发者预授权，持码者一次兑换，没有 Connect 二次审批。POST /api/auth/pairing-token 默认仅 orchestration:read，续写需显式加 orchestration:operate。用 contracts/access 的 pairingPermissions(input) 预览，再核对返回 permissions。空集、重复或同时传 access 和 scopes 返回 invalid_scope，超出自身授权返回 insufficient_scope。操作权限覆盖多项 RPC，不能标成仅发送消息。配对不创建执行节点或项目授权。
- subscribeAuthAccess 需 access:read。clientSessions 看 current、connected、client、permissions 与有效期。pairingLinks 可撤销，只有带 connectDeviceRequest 的是待审批项。Connect 的设备密钥另见 connectDevices，审批不增加特权。clientRemoved 使对应会话失效。断线先停写，重新验证会话，authenticated=false 时隔离缓存并要求重配。查询失败保留未知态。
- 单主离线仅保留草稿。重连按投影游标补齐，snapshot_required 重取快照。发送结果未知时先对账，沿用原命令键和载荷，无第二写入点。

## 验收与缺口

隔离 SQLite 和回环 OAuth 验证关联、退出及旧资料。两条正式 WebSocket 读取同一 Main，撤销关闭订阅，重启拒绝旧会话。撤销前的加密备份恢复后也拒绝原令牌和未兑换码，新会话可读原 Main。默认与加密归档均清除配对、会话和设备信任，签名密钥不随包迁移。恢复前须停止原宿主，离线副本之间没有自动互斥。安装失败由原文件日志回退，回退也失败时保留恢复材料。

未验证真实 Google、公网 Connect、手机 UI、跨设备界面草稿或进程被强杀时的自动恢复。无多主同步、云账户中心或 Alaya。

## Web 收口卡（2026-12-19）

- 身份与命令授权：沿用真实 HTTP session 与当前 socket 的 verifiedSessionAtom；查询失败、断线及重验证期间不借用 SWR 历史权限。命令等待本次验证后再次检查权限；未知态不能发送。原有 Composer 区分验证中、断线及需认证，草稿按宿主、主体与对话分区，跨会话迟到发送回执不能清除当前草稿。
- 查询与订阅缓存：统一 runtime query/subscription 入口按 environmentId、localSubjectId 与输入分区；身份未知时返回无历史数据的 Initial，并停止旧主体的查询与订阅。持久查询缓存增加主体键，不读取原未分区条目。完成态订阅缓存也分区。原生 domain/observation 投影 follower 随主体分区保留，重连继续以游标请求，snapshot_required 仍由原 reducer 处理。Web 权限展示和命令前置读取使用 verifiedSessionAtom。
- 回归修复：协调者复验发现 11 项回归，已修复刷新注册（使用 Atom.readable）、无订阅式中间刷新层的挂载/空闲生命周期、缓存存活期间的 public member 身份，以及 VCS 的确认主体夹具。保持原有断言；身份撤销使旧查询明确退出，不新增 Effect.never 等待点。订阅包装保留原 NoSuchElementError 类型。
- 持久化原语：queryPersistenceKey 保留 label/input 格式；persistQuery 在实际存储边界按 QueryPersistenceSubject 分区，未知主体不读写。query/command 入口统一提供已验证主体，覆盖 PR action 回执直接保存和 PR stats 的逐行读写；不再把额外主体包进 stats 的输入 codec。
- 验证：Node 26.13.1，在 packages/client-runtime 执行 `node_modules/.bin/vp test run --maxWorkers 1 test/access/session/session.test.ts test/transport/rpc/commandPermissions.test.ts test/transport/rpc/runtime.test.ts test/workspace/source-control/git/vcs.test.ts`，最终 4 文件 85/85 通过（含真实 session HTTP codec、未知/换主体/撤权、显式刷新及逐行持久化分区）。先前失败及夹具缺失已修复；不是浏览器或真实 WebSocket 验收。`git diff --check` 通过。
- 主区扩大回归时，PR 与项目文件测试仍模拟旧会话接口，且 PR 回执断言仍读取无主体的旧缓存键。已改为挂载当前主体，保留拒绝写入、读写竞争和持久化断言。仓库根目录 `pnpm --dir packages/client-runtime exec vp test run --maxWorkers 2 test/access/session/session.test.ts test/transport/rpc/commandPermissions.test.ts test/transport/rpc/queryPersistence.test.ts test/transport/rpc/runtime.test.ts test/workspace/source-control/git/vcs.test.ts test/workspace/source-control/git/vcsAction.test.ts test/workspace/project/commands/projectCommands.test.ts test/workspace/source-control/pull-request/state/pullRequests.test.ts projectionSubscription.test.ts projectionReducer.test.ts` 通过 10 文件 224 项。正式浏览器重连、跨设备与原生草稿交互仍待验。
