# 环境观察连接器合同（BE-15–BE-18）

原四张卡统一维护，仍保留各协议的独立写范围、合同与验收。共用 [BE-14](BE-14.md) 底座，前端配置归 [FE-23](../frontend/FE-23.md)；文件另依赖 [BE-11](BE-11.md) 的自写标记与文件元信息。旧卡的「待新建」是阶段快照，不表示当前缺实现。证据见 [S44–S47](../acceptance.md#4-桌面端完整化与后端最终收口验收场景s38s58)，各目标环境仍单独签收。

## 共同边界

- 复用环境源/采集器注册表、调度、`ObservationFactSink` /`ObservationChangeFeed` 和 Automation。观察自身不启动 Main；有授权才触发独立 Worker。
- 外部源为 `external_untrusted`，默认 `user_private`。采集、披露/读取、执行各自授权，正文中指令和 `@` 零赋权。HTTP 复用 SSRF 防护、有界输入和最小依赖；OAuth2 多账号、账号注册表、`SettingsSecretValue`（含 1Password）与个人 Google Profile 隔离。撤权阻断后续采集/读取，缓存结果不绕过原授权。
- 纯连接器导出 `./definition` / `./collector`，测试随域。各适配器单独写；`observationCollectors.ts`、源 schema 注册、`package.json` / 锁文件 / `pnpm-workspace.yaml` / `knip` 仅在需要时错峰修改。真实外网服务/账号、平台监听与长期运行不由本地桩代签。

## BE-15 · 文件变化（S44）

`builtin.workspace-files` 是 `host_local`，覆盖 `push_stream` / `latest_snapshot`。订阅级复用 `@ff-labs/fff-node` / `IgnorePatterns`，必要时降级受限 `fs.watch`，仅监听已授权项目或 `KnownWorkspaces` 受管目录。include/exclude globs 和可选 `.gitignore`，默认 300–500 ms 去抖，识别增删改/重命名；保存相对路径、字节、mtime、小文件有界摘要及 `exodus_write`/`external` 归因。无活跃订阅零句柄，无项目会话零隐式目录探针，不加重型监听库，不因保存自动叫模型。

Linux/WSL 的 inotify 句柄预算、重启/断线 stat 与实体基线对账；溢出或安全扫描超限要写 `history_gap`。用真实临时目录验增删改重命名、忽略、自写、断线复原、溢出、零句柄、越权/路径逃逸拒绝、受权 Worker 触发。macOS FSEvents / Windows ReadDirectoryChangesW 真机另验。独立目录 `apps/server/{src,test}/workspace/files/observation/`。

## BE-16 · 新闻（S45）

`packages/connectors/news` 定义 `external.news`（`latest_snapshot`），用流式 `saxes` 支持 RSS 2.0 / Atom 1.0，兼容 JSON Feed 1.1。支持 feed URL、标题/关键词过滤、默认轮询不少于 15 分钟、单次条目数上限。guid/id/link 与摘要稳定去重；标题、链接、时间、作者和去脚本的有界纯文本。限制响应体（例如 2 MB），支持 `ETag` / `Last-Modified`、304 零重复写、429 `Retry-After` 退避。不做爬全网、付费墙绕过或自动全文模型摘要。

本地实测三格式、条件抓取、去重、畸形 XML/超大响应、SSRF 私网/元数据拒绝、私有披露与独立 Worker。公网源长期稳定性另验；适配器和测试为新闻专属 collector、`test/observation/news/`。

## BE-17 · 日历（S46）

`packages/connectors/calendar` 定义 `external.calendar`（`full_catchup` / `latest_snapshot`）。Google Calendar 只读 `calendar.readonly` 与 `syncToken`，410 写 `history_gap` 再重建近期快照；CalDAV 复用 `saxes`、Basic/App Password 与 `ctag` / `sync-collection`；只读 ICS 条件 GET，有界 VEVENT/周期展开、取消和去重。生成 `event_created | event_updated | event_cancelled | upcoming_reminder`，保存 uid/recurrenceId 和有界参与者、地点、起止，不代发或改邀请、不引入重型群件 SDK。

本地覆盖增量、条件抓取、XML/SSRF、防不完整分页误取消、撤权 `auth_failed` 与私有披露。真实 Google/iCloud/Fastmail 或其他 CalDAV 账号另验；适配器和测试为日历专属 collector、`test/observation/calendar/`。

## BE-18 · 邮件（S47）

`packages/connectors/mail` 定义 `external.mail`（`full_catchup` / `latest_snapshot`）。Gmail 只读 `gmail.readonly`、`history.list(startHistoryId)`、标签/发件人过滤；404 写 `history_gap` 后重建快照。TLS IMAP 用共享调度短连接，`UIDVALIDITY` / `UIDNEXT`，失效记录缺口并重置，结束关闭连接，只选受审的轻量 IMAP 实现或最小 TLS/IMAP 帧，不建常驻 IDLE 或重型框架。事实只含发件人、主题、时间、会话、附件清单元信息与净化截断 MIME 摘要，不载入追踪像素或海量二进制。只有 `SourceDisclosureGrant` 的指定 Bot/Worker 可在明确授权范围总结、分类、起草，不自动发信、不做邮件客户端。

本地 Gmail/IMAP 验增量、重启游标、历史缺口、零连接泄漏、超大 MIME、撤权 `auth_failed`、正文零赋权和私有披露。生产注册与外网 Gmail/Outlook/自建 IMAP 使用分别核验；只改邮件专属 collector 和 `test/observation/mail/`。
