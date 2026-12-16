# 一期单主宿主与身份连续性

## 当前与边界

一个数据根只有一个 user。迁移为它分配随机 localSubjectId，保留 Bot、Main、项目与 personaAboutMe，旧资料的注册日期仍未知。Google 仅在显式 OAuth 成功后把 userinfo 的 sub 与本地主体存入同一份受保护资料。accountGetGoogleProfile.linkState 区分 unlinked、profile_only、linked。显示名、邮箱、头像均无授权效力。退出清除 Google 关联，不改本地归属。其他渠道尚未接入。

## 前端接线

- 用已确认的 environmentId、GET /api/auth/session 返回的 authenticated=true 与 localSubjectId、conversationId 分区草稿与缓存。任一身份未知时暂停读取和发送，不回退到其他分区。设备偏好和未发送草稿留在客户端。宿主 settings、keybindings、个人资料为共享数据。Web 的缓存分区和未知态展示待接。
- 普通配对由有 access:write 的签发者预授权，持码者一次兑换，没有 Connect 二次审批。POST /api/auth/pairing-token 默认仅 orchestration:read，续写需显式加 orchestration:operate。用 contracts/access 的 pairingPermissions(input) 预览，再核对返回 permissions。空集、重复或同时传 access 和 scopes 返回 invalid_scope，超出自身授权返回 insufficient_scope。操作权限覆盖多项 RPC，不能标成仅发送消息。配对不创建执行节点或项目授权。
- subscribeAuthAccess 需 access:read。clientSessions 看 current、connected、client、permissions 与有效期。pairingLinks 可撤销，只有带 connectDeviceRequest 的是待审批项。Connect 的设备密钥另见 connectDevices，审批不增加特权。clientRemoved 使对应会话失效。断线先停写，重新验证会话，authenticated=false 时隔离缓存并要求重配。查询失败保留未知态。
- 单主离线仅保留草稿。重连按投影游标补齐，snapshot_required 重取快照。发送结果未知时先对账，沿用原命令键和载荷，无第二写入点。

## 验收与缺口

隔离 SQLite 和回环 OAuth 验证关联、退出及旧资料。两条正式 WebSocket 读取同一 Main，撤销关闭订阅，重启拒绝旧会话。撤销前的加密备份恢复后也拒绝原令牌和未兑换码，新会话可读原 Main。默认与加密归档均清除配对、会话和设备信任，签名密钥不随包迁移。恢复前须停止原宿主，离线副本之间没有自动互斥。安装失败由原文件日志回退，回退也失败时保留恢复材料。

未验证真实 Google、公网 Connect、手机 UI、跨设备界面草稿或进程被强杀时的自动恢复。无多主同步、云账户中心或 Alaya。
