import {
  botId,
  importBatchId,
  importScanId,
  importSessionKey,
  roomId,
  roomMessageId,
  sourceRef,
  type ActionRequiredItem,
  type AlertCounts,
  type BotRecord,
  type ImportBatchItemView,
  type ImportBatchView,
  type ImportScanView,
  type ImportSessionCandidate,
  type ImportToolEntry,
  type LatestPreview,
  type ModelEntry,
  type RedactionReview,
  type RoomMember,
  type RoomMessage,
  type RoomRecord,
  type SessionBinding,
  type WorkItem,
  type WorkspaceSettings,
} from '@exodus/protocol'
import type { RailRuntimeStatus } from '../../rail/left-rail.tsx'
import type { BatchCardState, ChatMessageView } from '../../shell/center-workspace.tsx'

export const SAMPLE_PHOTO_DATA_URL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='128' height='128' viewBox='0 0 128 128'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%235E7F62'/%3E%3Cstop offset='100%25' stop-color='%23CFE3D6'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='128' height='128' fill='url(%23g)'/%3E%3Ccircle cx='64' cy='52' r='22' fill='%23FFF8EC' opacity='0.88'/%3E%3Cpath d='M28 114c6-24 22-34 36-34s30 10 36 34' fill='%2326302B' opacity='0.78'/%3E%3C/svg%3E"

const NOW = 1_760_000_000_000

export const MOCK_CATALOG: readonly ModelEntry[] = [
  {
    providerId: 'deepseek',
    modelId: 'deepseek-chat',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
  {
    providerId: 'deepseek',
    modelId: 'deepseek-reasoner',
    efforts: ['medium', 'high'],
    defaultEffort: 'high',
  },
]

export const MOCK_BOTS: readonly BotRecord[] = [
  {
    botId: botId('bot-moss'),
    name: 'Moss',
    avatarSpec: { kind: 'hue', hueIndex: 3 },
    defaultProviderId: 'deepseek',
    defaultModelId: 'deepseek-chat',
    defaultEffort: 'medium',
    skillFilterPolicy: null,
    readinessState: 'ready',
    lifecycleState: 'active',
    version: 1,
    createdAt: NOW - 500_000,
    updatedAt: NOW - 10_000,
  },
  {
    botId: botId('bot-linus'),
    name: 'Linus',
    avatarSpec: { kind: 'hue', hueIndex: 1 },
    defaultProviderId: 'deepseek',
    defaultModelId: 'deepseek-reasoner',
    defaultEffort: 'high',
    skillFilterPolicy: null,
    readinessState: 'ready',
    lifecycleState: 'active',
    version: 1,
    createdAt: NOW - 400_000,
    updatedAt: NOW - 20_000,
  },
  {
    botId: botId('bot-coral'),
    name: 'Coral',
    avatarSpec: { kind: 'orb', hue: '#E07A5F' },
    defaultProviderId: 'deepseek',
    defaultModelId: 'deepseek-chat',
    defaultEffort: 'low',
    skillFilterPolicy: null,
    readinessState: 'ready',
    lifecycleState: 'active',
    version: 1,
    createdAt: NOW - 350_000,
    updatedAt: NOW - 30_000,
  },
  {
    botId: botId('bot-unready'),
    name: 'Iris',
    avatarSpec: { kind: 'hue', hueIndex: 4 },
    defaultProviderId: null,
    defaultModelId: null,
    defaultEffort: null,
    skillFilterPolicy: null,
    readinessState: 'model_unavailable',
    lifecycleState: 'active',
    version: 1,
    createdAt: NOW - 300_000,
    updatedAt: NOW - 40_000,
  },
  {
    botId: botId('bot-photo'),
    name: 'Qing',
    avatarSpec: { kind: 'photo', resourceRef: SAMPLE_PHOTO_DATA_URL, crop: { x: 0, y: 0, scale: 1 } },
    defaultProviderId: 'deepseek',
    defaultModelId: 'deepseek-chat',
    defaultEffort: 'medium',
    skillFilterPolicy: null,
    readinessState: 'ready',
    lifecycleState: 'active',
    version: 1,
    createdAt: NOW - 250_000,
    updatedAt: NOW - 50_000,
  },
  {
    botId: botId('bot-archived'),
    name: 'ArchiveOld',
    avatarSpec: { kind: 'hue', hueIndex: 6 },
    defaultProviderId: null,
    defaultModelId: null,
    defaultEffort: null,
    skillFilterPolicy: null,
    readinessState: 'model_unavailable',
    lifecycleState: 'archived',
    version: 2,
    createdAt: NOW - 600_000,
    updatedAt: NOW - 100_000,
  },
]

export const MOCK_SETTINGS: WorkspaceSettings = {
  primaryBotId: 'bot-moss',
  permissionPresetRef: 'workspace-write-ask',
  globalEmergencyStop: false,
  version: 1,
}

export const MOCK_BINDINGS: readonly SessionBinding[] = [
  ...[
    { name: 'moss', cwd: '/workspace/notes' },
    { name: 'linus', cwd: null },
    { name: 'coral', cwd: null },
  ].map(({ name, cwd }): SessionBinding => ({
    bindingId: `bind-${name}`,
    kind: 'bot_main',
    botId: `bot-${name}`,
    callerBotId: null,
    roomId: null,
    workItemId: null,
    dshSessionId: `dsh-${name}-main`,
    parentBindingId: null,
    cutPointRef: null,
    cwd,
    workspaceTarget: null,
    status: 'active',
    leaseVersion: 1,
    version: 1,
  })),
  {
    bindingId: 'bind-moss-worker-notes',
    kind: 'ephemeral_worker',
    botId: null,
    callerBotId: 'bot-moss',
    roomId: null,
    workItemId: 'wi-1',
    dshSessionId: 'dsh-moss-worker-notes',
    parentBindingId: 'bind-moss',
    cutPointRef: null,
    cwd: '/workspace/notes/archive',
    workspaceTarget: null,
    status: 'active',
    leaseVersion: 1,
    version: 1,
  },
]

export const MOCK_ROOMS: readonly RoomRecord[] = [
  {
    roomId: roomId('room-garden'),
    name: 'Garden Study',
    coordinatorBotId: botId('bot-moss'),
    coordinatorRoleVersion: 1,
    lifecycleState: 'active',
    version: 1,
    createdAt: NOW - 200_000,
    updatedAt: NOW - 15_000,
  },
]

export const MOCK_ROOM_MEMBERS: readonly RoomMember[] = [
  { roomId: roomId('room-garden'), botId: botId('bot-moss'), status: 'active', roleVersion: 1, joinedAt: NOW - 200_000, removedAt: null },
  { roomId: roomId('room-garden'), botId: botId('bot-linus'), status: 'active', roleVersion: 1, joinedAt: NOW - 200_000, removedAt: null },
  { roomId: roomId('room-garden'), botId: botId('bot-coral'), status: 'active', roleVersion: 1, joinedAt: NOW - 200_000, removedAt: null },
  { roomId: roomId('room-garden'), botId: botId('bot-photo'), status: 'active', roleVersion: 1, joinedAt: NOW - 200_000, removedAt: null },
]

const ROOM_MESSAGE_BASE = {
  richAnchors: [],
  contentVersion: 1,
  finalityState: 'committed_complete',
  bindingId: null,
  dshSessionId: null,
  nativeTurn: null,
  nativeStep: null,
  nativeAttemptId: null,
  nativeMessageId: null,
  dshSourceRef: null,
  delegationChainId: null,
} as const

export const MOCK_ROOM_MESSAGES: readonly RoomMessage[] = [
  {
    ...ROOM_MESSAGE_BASE,
    roomMessageId: roomMessageId('rm-1'),
    roomId: roomId('room-garden'),
    seq: 1,
    authorKind: 'user',
    authorId: 'owner',
    replyToMessageId: null,
    body: '请一起整理这周阅读笔记的交叉线索。',
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
  },
  {
    ...ROOM_MESSAGE_BASE,
    roomMessageId: roomMessageId('rm-2'),
    roomId: roomId('room-garden'),
    seq: 2,
    authorKind: 'bot',
    authorId: 'bot-moss',
    replyToMessageId: roomMessageId('rm-1'),
    body: '我已整理出三条主线；历史片段由已离席成员留下，边界保持只读。',
    createdAt: NOW - 45_000,
    updatedAt: NOW - 45_000,
  },
  {
    ...ROOM_MESSAGE_BASE,
    roomMessageId: roomMessageId('rm-3'),
    roomId: roomId('room-garden'),
    seq: 3,
    authorKind: 'deleted_bot_tombstone',
    authorId: 'deleted-bot-9',
    replyToMessageId: null,
    body: '此条历史发言来自已永久删除的成员，仅保留不可反查的墓碑标识。',
    createdAt: NOW - 30_000,
    updatedAt: NOW - 30_000,
  },
]

export const MOCK_ALERTS: Readonly<Record<string, AlertCounts>> = {
  'bind-linus': { unreadMessageState: 3, actionRequiredCount: 1, workPendingReview: 1 },
  'bind-coral': { unreadMessageState: 1, actionRequiredCount: 0, workPendingReview: 0 },
  'room:room-garden': { unreadMessageState: 2, actionRequiredCount: 1, workPendingReview: 0 },
}

export const MOCK_PREVIEWS: readonly LatestPreview[] = [
  { scopeKind: 'binding', scopeId: 'bind-moss', excerpt: '已整理好薄荷雾色阶与字体尺度对照。', updatedAt: NOW - 10_000 },
  { scopeKind: 'binding', scopeId: 'bind-linus', excerpt: '请确认是否继续运行独立代码审阅工作流。', updatedAt: NOW - 20_000 },
  { scopeKind: 'binding', scopeId: 'bind-coral', excerpt: '第二条线索已补充到参考摘录中。', updatedAt: NOW - 30_000 },
  { scopeKind: 'room', scopeId: 'room-garden', excerpt: 'Moss：我已整理出三条主线。', updatedAt: NOW - 15_000 },
]

export const MOCK_BOT_ACTIVITY: Readonly<Record<string, RailRuntimeStatus>> = {
  'bot-moss': { activity: 'running', attention: 'none' },
  'bot-linus': { activity: 'idle', attention: 'waiting_user' },
  'bot-coral': { activity: 'failed', attention: 'none' },
}

export const MOCK_MESSAGES_BY_BOT: Readonly<Record<string, readonly ChatMessageView[]>> = {
  'bot-moss': [
    { id: 'm-1', role: 'user', text: '把今天要梳理的三位新助手一次建立好吧，其中一个先不连模型。', createdAt: NOW - 40_000 },
    { id: 'm-2', role: 'bot', text: '已按你的指令发起批量创建，并保留了未成功项的单独重试入口。', createdAt: NOW - 35_000 },
    { id: 'm-3', role: 'user', text: '继续把薄荷雾字体与对比度层级顺一遍，需要并行校对的话可以派临时 Worker。', createdAt: NOW - 28_000 },
    { id: 'm-4', role: 'bot', text: '已派发只读 Worker 校对色阶与字体清单，同时切出一份高对比排版对照分支供你切换。', createdAt: NOW - 22_000 },
  ],
  'bot-linus': [
    { id: 'l-1', role: 'user', text: '帮我复核一下这次 Room 并发派发与 SQLite 事务边界，重点看会不会把外部发送和租约更新混在同一个锁里。', createdAt: NOW - 290_000 },
    { id: 'l-2', role: 'bot', text: '我先通读了派发入口和 Outbox 持久层。当前写事务只覆盖消息定序、目标成员快照和 Delivery 初始记录，外部推送发生在事务提交之后，这一点符合短事务约束。\n\n唯一需要警惕的是重启恢复路径：若进程在拿到原生回执前退出，重新认领租约时必须先向会话控制器核对已提交序号，不能直接视为未执行并重发。', createdAt: NOW - 265_000 },
    { id: 'l-3', role: 'user', text: '租约核对失败的时候，状态应该怎么落？直接标失败会不会误导用户去重试？', createdAt: NOW - 235_000 },
    { id: 'l-4', role: 'bot', text: '不能直接标成 failed，因为超时或连接中断并不证明外部副作用没有发生。正确做法是落到 unknown_pending_reconcile，并保留原生请求键以便后续对账。\n\n界面层同时要区分「已停止」与「结果未知」：停止只中止当前轮次并保留 FIFO 等待队列，结果未知则以灰色问号与虚线描边提示正在核实。', createdAt: NOW - 205_000 },
    { id: 'l-5', role: 'user', text: '再看下撤销成员权限之后的会话重放，老的 Room 成员在被移出后还能看到历史摘要吗？', createdAt: NOW - 175_000 },
    { id: 'l-6', role: 'bot', text: '在 Context 组装边界做了双向交集校验：必须同时满足 Bot 自身可读与 Room 当前可投递。被移出或被撤销授权的成员，即便本地仍持有旧的 SessionBinding，下一次请求重放历史前也会在 Host 入口被拦截。\n\n此外，永久删除 Bot 只清理它的独占私有数据；Room 内的公共发言保留在共享时间线里，作者字段不可逆地替换为「已删除」墓碑。', createdAt: NOW - 145_000 },
    { id: 'l-7', role: 'user', text: '那临时 Worker 的上下文隔离呢？我不想让一次性代码审阅把主会话的长期记忆带进去。', createdAt: NOW - 115_000 },
    { id: 'l-8', role: 'bot', text: '临时 Worker 每次运行都会分配独立的 SessionBinding，默认不挂载任何 Alaya 记忆工具，也不继承主会话历史，只读取显式传入的任务说明、工作目录与项目级 Skills。\n\n只有当你明确要求 Bot 以自身身份分叉执行时，才会从已关闭的切点创建同身份 Fork，这样既保留连续性又不会污染并行任务。', createdAt: NOW - 85_000 },
    { id: 'l-9', role: 'user', text: '边界很清楚了。接下来帮我检查一下本次工作区的只读扫描清单，确认没有越出授权目录。', createdAt: NOW - 50_000 },
    { id: 'l-10', role: 'bot', text: '已整理出本次独立审阅涉及的 14 个模块与 3 个测试边界文件，全部位于当前工作区根路径内，且默认以只读模式执行。\n\n我在等待你确认工作区只读扫描权限，确认后即可继续运行独立代码审阅工作流。', createdAt: NOW - 20_000 },
  ],
}

export const MOCK_BATCH_CARDS: readonly BatchCardState[] = [
  {
    requestId: 'batch-demo-1',
    bots: [MOCK_BOTS[1]!, MOCK_BOTS[2]!],
    failures: [{ itemId: 'item-sage', name: 'Sage', reason: '模型配额暂不可达（可单独重试）' }],
  },
]

export const MOCK_WORK_ITEMS: readonly WorkItem[] = [
  {
    workItemId: 'wi-1',
    ownerBotId: 'bot-moss',
    originBindingId: 'bind-moss',
    originMessageId: null,
    parentWorkItemId: null,
    title: '检索本地风格规范差异',
    goal: '核对字体包与对比度指标',
    acceptanceCriteria: '全部达到 >=4.5:1',
    status: 'running',
    audienceScope: { kind: 'bot_private', roomId: null, allowedBotIds: ['bot-moss'] },
    activeAttemptId: 'att-1',
    cancelRequested: false,
    workPendingReview: false,
    retryBudgetUsed: 0,
    maxRetries: 3,
    nextAttemptAt: null,
    version: 1,
    createdAt: NOW - 25_000,
    updatedAt: NOW - 5_000,
  },
  {
    workItemId: 'wi-2',
    ownerBotId: 'bot-moss',
    originBindingId: 'bind-moss',
    originMessageId: null,
    parentWorkItemId: 'wi-1',
    title: '校对 10 色相文字墨色对比度',
    goal: '验证衍生 identity-ink 在 Mint Mist 画布上不低于 4.5:1',
    acceptanceCriteria: '全部色相通过 WCAG AA 校验',
    status: 'completed',
    audienceScope: { kind: 'restricted_delegation', roomId: null, allowedBotIds: ['bot-moss', 'bot-linus'] },
    activeAttemptId: 'att-2',
    cancelRequested: false,
    workPendingReview: true,
    retryBudgetUsed: 0,
    maxRetries: 3,
    nextAttemptAt: null,
    version: 2,
    createdAt: NOW - 18_000,
    updatedAt: NOW - 2_000,
  },
  {
    workItemId: 'wi-3',
    ownerBotId: 'bot-linus',
    originBindingId: 'bind-linus',
    originMessageId: null,
    parentWorkItemId: null,
    title: '确认工作区只读扫描路径',
    goal: '等待用户核准本次导入目录授权边界',
    acceptanceCriteria: '仅在显式授权目录内只读解析',
    status: 'waiting_user',
    audienceScope: { kind: 'room_shared', roomId: 'room-garden', allowedBotIds: ['bot-moss', 'bot-linus'] },
    activeAttemptId: 'att-3',
    cancelRequested: false,
    workPendingReview: true,
    retryBudgetUsed: 1,
    maxRetries: 3,
    nextAttemptAt: null,
    version: 1,
    createdAt: NOW - 12_000,
    updatedAt: NOW - 1_000,
  },
]

export const MOCK_ACTION_REQUIRED: readonly ActionRequiredItem[] = [{
  actionId: 'mock-scan-approval',
  bindingId: 'bind-linus',
  dshSessionId: 'dsh-linus-main',
  workItemId: null,
  attemptId: null,
  attemptEpoch: null,
  kind: 'native_approval',
  nativeRef: 'mock-scan',
  status: 'pending',
  version: 1,
  summary: '确认工作区只读扫描权限',
  payload: { mockWaiter: 'interrupted' },
  resolution: null,
  createdAt: NOW - 1000,
  updatedAt: NOW - 1000,
}]

export const MOCK_IMPORT_TOOLS: readonly ImportToolEntry[] = [
  { tool: 'codex_cli', authorization: 'granted', rootPath: '/mock/codex-cli/sessions' },
  { tool: 'claude_code', authorization: 'not_requested', rootPath: '/mock/claude-code/projects' },
]

export const MOCK_IMPORT_SCAN: ImportScanView = {
  scanId: importScanId('scan-mock-1'),
  tool: 'codex_cli',
  state: 'completed',
  rootPath: '/mock/codex-cli/sessions',
  reason: null,
  startedAt: NOW - 20_000,
  updatedAt: NOW - 18_000,
}

export const MOCK_IMPORT_CANDIDATES: readonly ImportSessionCandidate[] = [
  {
    sessionKey: importSessionKey('codex-exodus-01'),
    tool: 'codex_cli',
    projectLabel: 'exodus-workspace',
    title: '薄荷雾色彩对比度校准',
    preview: [
      { kind: 'text', text: '检查 Token 与凭据环境变量 ' },
      { kind: 'redacted', category: 'api_key' },
      { kind: 'text', text: ' 已自动遮盖' },
    ],
    status: 'new',
    messageCount: 18,
    startedAt: NOW - 86_400_000,
    endedAt: NOW - 82_000_000,
    sourcePath: '/mock/codex-cli/sessions/2026/11/19/rollout-01.jsonl',
  },
  {
    sessionKey: importSessionKey('codex-exodus-02'),
    tool: 'codex_cli',
    projectLabel: 'exodus-workspace',
    title: '历史导入三态选择讨论',
    preview: [
      { kind: 'text', text: '筛选或折叠树表时不得改动已选集合，包含 ' },
      { kind: 'gap', reason: 'excluded' },
      { kind: 'text', text: ' 片段' },
    ],
    status: 'needs_confirmation',
    messageCount: 11,
    startedAt: NOW - 70_000_000,
    endedAt: NOW - 68_000_000,
    sourcePath: '/mock/codex-cli/sessions/2026/11/19/rollout-02.jsonl',
  },
  {
    sessionKey: importSessionKey('codex-notes-03'),
    tool: 'codex_cli',
    projectLabel: 'reading-notes',
    title: '莫奈吉维尼色层笔记',
    preview: [{ kind: 'text', text: '已确认历史增量，无变化。' }],
    status: 'imported_unchanged',
    messageCount: 9,
    startedAt: NOW - 170_000_000,
    endedAt: NOW - 165_000_000,
    sourcePath: '/mock/codex-cli/sessions/2026/11/18/rollout-03.jsonl',
  },
  {
    sessionKey: importSessionKey('codex-notes-04'),
    tool: 'codex_cli',
    projectLabel: 'reading-notes',
    title: '损坏的 JSONL 记录',
    preview: [{ kind: 'text', text: '第 14 行 JSON 截断，无法解析。' }],
    status: 'unparseable',
    messageCount: null,
    startedAt: null,
    endedAt: null,
    sourcePath: '/mock/codex-cli/sessions/2026/11/18/rollout-04.jsonl',
  },
]

export const MOCK_REDACTION_REVIEW: RedactionReview = {
  detectorState: 'partial',
  affectedSessionCount: 1,
  flaggedSpanCount: 2,
  reason: '检测到 1 条会话含疑似 API Key；另有 1 条解析异常会话已跳过。',
}

export const MOCK_IMPORT_BATCHES: readonly ImportBatchView[] = [
  {
    batchId: importBatchId('batch-zero-mem'),
    scanId: importScanId('scan-mock-1'),
    authorizedBotId: botId('bot-moss'),
    counts: { parsedSessions: 4, submittedSources: 2, formedMemories: 0 },
    processing: { state: 'completed', formation: { kind: 'zero_memory_formed' } },
    createdAt: NOW - 90_000,
    updatedAt: NOW - 30_000,
  },
  {
    batchId: importBatchId('batch-unavailable'),
    scanId: importScanId('scan-mock-1'),
    authorizedBotId: botId('bot-linus'),
    counts: { parsedSessions: 3, submittedSources: 3, formedMemories: null },
    processing: { state: 'status_unavailable' },
    createdAt: NOW - 60_000,
    updatedAt: NOW - 10_000,
  },
]

export const MOCK_BATCH_ITEMS: readonly ImportBatchItemView[] = [
  {
    batchId: importBatchId('batch-zero-mem'),
    sessionKey: importSessionKey('codex-exodus-01'),
    state: 'completed',
    processing: { state: 'completed', formation: { kind: 'zero_memory_formed' } },
    sourceRef: sourceRef('src-mock-01'),
    reason: '已核实内容无长期记忆价值，合法形成 0 条记忆。',
  },
]
