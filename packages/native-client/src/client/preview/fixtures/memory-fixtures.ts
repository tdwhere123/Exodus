import {
  botId,
  memoryRef,
  roomId,
  sourceRef,
  type ExternalSourceView,
  type MemoryRef,
  type MemoryScope,
  type RelationEdgeView,
  type SourceView,
} from '@exodus/protocol'

export const MOCK_MEMORY_NOW = 1_760_000_000_000

export const MOSS_SCOPE: MemoryScope = { kind: 'bot', botId: botId('bot-moss') }
export const CORAL_SCOPE: MemoryScope = { kind: 'bot', botId: botId('bot-coral') }
export const GARDEN_SCOPE: MemoryScope = { kind: 'room_shared', roomId: roomId('room-garden') }
export const ADMIN_SCOPE: MemoryScope = { kind: 'user_admin', lens: { kind: 'all' } }
export const GARDEN_ACTIVE_BOT_IDS: ReadonlySet<string> = new Set(['bot-moss', 'bot-linus', 'bot-coral', 'bot-photo'])

export type MockMemoryEntry = {
  readonly ref: MemoryRef
  readonly scope: MemoryScope
  readonly label: string
  readonly excerpt: string
  readonly body: string
  readonly updatedAt: number | null
  readonly layer: 'source' | 'cognition'
  readonly group: 'user_stated' | 'bot_understanding' | 'shared_knowledge'
  readonly recent: boolean
  readonly sources: readonly SourceView[]
}

export const MOCK_EXTERNAL_SOURCES: ReadonlyMap<
  string,
  { readonly scopeKind: string; readonly scopeTarget: string; readonly view: ExternalSourceView }
> = new Map([
  ['src-ext-missing', {
    scopeKind: 'bot',
    scopeTarget: 'bot-moss',
    view: {
      kind: 'external',
      sourceRef: sourceRef('src-ext-missing'),
      origin: 'codex_cli',
      originalPath: '/mock/codex-cli/sessions/2026/11/19/rollout-01.jsonl',
      available: false,
      excerpt: '经脱敏确认的获授权摘录：保持薄荷雾浅色中性底与 4px 间距阶梯，正文引用块采用霞鹜文楷。',
    },
  }],
  ['src-ext-live', {
    scopeKind: 'bot',
    scopeTarget: 'bot-moss',
    view: {
      kind: 'external',
      sourceRef: sourceRef('src-ext-live'),
      origin: 'claude_code',
      originalPath: '/mock/claude-code/projects/exodus/design-notes.jsonl',
      available: true,
      excerpt: '只读核验摘录：临时 Worker 与主会话保持独立 SessionBinding，默认不挂载长期记忆。',
    },
  }],
  ['src-ext-room', {
    scopeKind: 'room_shared',
    scopeTarget: 'room-garden',
    view: {
      kind: 'external',
      sourceRef: sourceRef('src-ext-room'),
      origin: 'claude_code',
      originalPath: '/mock/claude-code/projects/garden/shared-notes.jsonl',
      available: true,
      excerpt: 'Garden Study 共同约定：Room 共享记忆不包含各成员私库，仅展示获授权共享摘录。',
    },
  }],
])

export function buildInitialMockMemoryEntries(): readonly MockMemoryEntry[] {
  const mossMsg: SourceView = {
    kind: 'exodus_message',
    sourceRef: sourceRef('src-msg-moss-3'),
    messageId: 'm-3',
    location: { kind: 'bot', botId: botId('bot-moss') },
    excerpt: '继续把薄荷雾字体与对比度层级顺一遍，需要并行校对的话可以派临时 Worker。',
  }
  const roomMsg: SourceView = {
    kind: 'exodus_message',
    sourceRef: sourceRef('src-msg-room-2'),
    messageId: 'rm-2',
    location: { kind: 'room', roomId: roomId('room-garden') },
    excerpt: '我已整理出三条主线；历史片段由已离席成员留下，边界保持只读。',
  }
  const missingExt = MOCK_EXTERNAL_SOURCES.get('src-ext-missing')!.view
  const liveExt = MOCK_EXTERNAL_SOURCES.get('src-ext-live')!.view
  const roomExt = MOCK_EXTERNAL_SOURCES.get('src-ext-room')!.view

  return [
    {
      ref: memoryRef('mem-mock-1'), scope: MOSS_SCOPE, label: '薄荷雾设计语言', recent: true,
      excerpt: '薄荷雾浅色系以极淡薄荷绿中性底搭配印象派油画光球，避免高饱和渐变与厚重阴影。记忆保留原有设计约定。',
      body: '薄荷雾浅色系以极淡薄荷绿中性底搭配印象派油画光球，保持日式留白与细描边层级，避免高饱和渐变与厚重阴影。',
      updatedAt: MOCK_MEMORY_NOW, layer: 'cognition', group: 'user_stated', sources: [mossMsg, missingExt],
    },
    {
      ref: memoryRef('mem-mock-2'), scope: MOSS_SCOPE, label: '霞鹜文楷引用块', recent: true,
      excerpt: '正文引用块默认使用霞鹜文楷（LXGW WenKai），数字计数与记忆更新时间保持等宽对齐。',
      body: '正文引用块默认使用离线打包的霞鹜文楷（LXGW WenKai），所有数字计数与更新时间使用 tabular-nums 等宽对齐。',
      updatedAt: MOCK_MEMORY_NOW - 60_000_000, layer: 'source', group: 'user_stated', sources: [missingExt],
    },
    {
      ref: memoryRef('mem-mock-3'), scope: MOSS_SCOPE, label: '临时 Worker 与 Fork 边界', recent: true,
      excerpt: '临时 Worker 独立运行不挂载长期记忆；同身份 Fork 仅在显式分叉时延续当前 Bot 视角。',
      body: '公共临时 Worker 每次运行新建独立 SessionBinding，默认不挂载 Alaya 长期记忆；同身份 Fork 从闭合切点延续同一 Bot 身份。',
      updatedAt: 0, layer: 'cognition', group: 'bot_understanding', sources: [mossMsg, liveExt],
    },
    {
      ref: memoryRef('mem-mock-4'), scope: MOSS_SCOPE, label: '油画微缩天象光球', recent: false,
      excerpt: '哑光厚涂流云搭配七种微缩天象，零卡通眼睛与硬高光。',
      body: 'Bot 身份光球采用哑光厚涂流云与七种微缩天象表现运行情绪，不绘制卡通眼睛或硬塑料高光。',
      updatedAt: MOCK_MEMORY_NOW - 90_000_000, layer: 'cognition', group: 'bot_understanding', sources: [mossMsg],
    },
    {
      ref: memoryRef('mem-mock-5'), scope: MOSS_SCOPE, label: '离线字库规范', recent: false,
      excerpt: 'Inter、思源黑体、JetBrains Mono 与霞鹜文楷全量离线打包，不请求外部 CDN。',
      body: '全部字体资产以 OFL 许可本地随包分发，浏览器离线环境零外部字体请求。',
      updatedAt: MOCK_MEMORY_NOW - 110_000_000, layer: 'source', group: 'shared_knowledge', sources: [liveExt],
    },
    {
      ref: memoryRef('mem-mock-6'), scope: MOSS_SCOPE, label: '只读 Worker 上下文隔离', recent: false,
      excerpt: '一次性执行者仅发现全局与当前工作目录项目 Skills，隔离主会话私库。',
      body: '公共临时 Worker 不受发起 Bot 的 Skill 筛选限制，也绝不因此继承私有账号或 Alaya 长期库访问权限。',
      updatedAt: MOCK_MEMORY_NOW - 130_000_000, layer: 'cognition', group: 'shared_knowledge', sources: [liveExt],
    },
    {
      ref: memoryRef('mem-room-1'), scope: GARDEN_SCOPE, label: 'Garden Study 排版约定', recent: true,
      excerpt: 'Garden Study 讨论约定：优先沿用薄荷雾浅色中性底与 4px 间距阶梯，保持阅读区克制留白。',
      body: 'Garden Study 共享约定：沿用薄荷雾浅色中性底与 4px 间距阶梯，不引入重卡片框。',
      updatedAt: MOCK_MEMORY_NOW, layer: 'cognition', group: 'shared_knowledge', sources: [roomMsg, roomExt],
    },
    {
      ref: memoryRef('mem-room-2'), scope: GARDEN_SCOPE, label: 'Room 共享记忆边界', recent: true,
      excerpt: 'Room 共享记忆不包含各成员私库，交叉引用时仅暴露经 Room 授权的共享摘录。',
      body: 'Room 召回与上下文组装严格执行（Bot 可读 ∩ Room 可投递）交集校验，成员移除后拦截旧历史重放。',
      updatedAt: MOCK_MEMORY_NOW - 40_000_000, layer: 'source', group: 'shared_knowledge', sources: [roomMsg, roomExt],
    },
    {
      ref: memoryRef('mem-room-3'), scope: GARDEN_SCOPE, label: '交付片段可核实记录', recent: true,
      excerpt: '共享记忆中保留阅读笔记的来源标识，实际请求按成员分别记录交付片段。',
      body: '每次 Room 请求按收件成员独立落盘 ContextDelivery 快照，支持区分完整交付与部分片段。',
      updatedAt: null, layer: 'cognition', group: 'bot_understanding', sources: [roomMsg],
    },
    {
      ref: memoryRef('mem-room-4'), scope: GARDEN_SCOPE, label: '离席成员墓碑保留', recent: false,
      excerpt: '永久删除成员后共享历史保留并显示不可反查的「已删除」墓碑。',
      body: 'Bot 永久删除只清理独占私有数据，Room 历史发言以中性素灰「已删除」墓碑继续保留。',
      updatedAt: MOCK_MEMORY_NOW - 80_000_000, layer: 'cognition', group: 'user_stated', sources: [roomMsg],
    },
    {
      ref: memoryRef('mem-coral-1'), scope: CORAL_SCOPE, label: '阅读摘录优先短段落', recent: true,
      excerpt: '偏好把长文摘录拆成不超过三行的主题要点，便于快速回看。',
      body: '用户明确偏好将阅读摘录按主题拆分，每条保持简洁并附来源锚点。',
      updatedAt: MOCK_MEMORY_NOW - 20_000_000, layer: 'source', group: 'user_stated', sources: [liveExt],
    },
    {
      ref: memoryRef('mem-coral-2'), scope: CORAL_SCOPE, label: '色彩笔记索引习惯', recent: true,
      excerpt: '经常将自然光色阶与画布底色并列记录，作为界面参考。',
      body: 'Bot 长期观察：用户倾向将莫奈色层与矿物质底色配对归档。',
      updatedAt: MOCK_MEMORY_NOW - 50_000_000, layer: 'cognition', group: 'bot_understanding', sources: [liveExt],
    },
    {
      ref: memoryRef('mem-coral-3'), scope: CORAL_SCOPE, label: '公开资料引用口径', recent: true,
      excerpt: '引用外部资料时需保留来源标识与脱敏边界。',
      body: '所有外部文档与历史导入均以引用优先保存，原文件不可用时仅展示获授权摘录。',
      updatedAt: MOCK_MEMORY_NOW - 70_000_000, layer: 'source', group: 'shared_knowledge', sources: [missingExt],
    },
    {
      ref: memoryRef('mem-admin-1'), scope: ADMIN_SCOPE, label: '本地优先工作区原则', recent: true,
      excerpt: '用户管理只读视角：聚合各范围长期偏好，绝不扩大任一 Bot 的召回权限。',
      body: '管理视角仅供使用者核查跨范围结构与来源，切换视角不会向任何 Bot 授予跨库读取权。',
      updatedAt: MOCK_MEMORY_NOW, layer: 'cognition', group: 'user_stated', sources: [mossMsg, roomMsg],
    },
  ]
}

export const MOCK_MEMORY_EDGES: readonly RelationEdgeView[] = [
  { from: memoryRef('mem-mock-1'), to: memoryRef('mem-mock-2'), kind: '排版支撑', edgeClass: 'assertion', evidenceCount: 3 },
  { from: memoryRef('mem-mock-1'), to: memoryRef('mem-mock-3'), kind: '会话约束', edgeClass: 'path_projection', evidenceCount: 2 },
  { from: memoryRef('mem-mock-1'), to: memoryRef('mem-mock-4'), kind: '风格联想', edgeClass: 'exploratory', evidenceCount: null },
  { from: memoryRef('mem-mock-2'), to: memoryRef('mem-mock-5'), kind: '字库来源', edgeClass: 'path_projection', evidenceCount: 1 },
  { from: memoryRef('mem-mock-3'), to: memoryRef('mem-mock-6'), kind: '执行边界', edgeClass: 'assertion', evidenceCount: 2 },
  { from: memoryRef('mem-mock-3'), to: memoryRef('mem-mock-4'), kind: '视觉延伸', edgeClass: 'exploratory', evidenceCount: null },
  { from: memoryRef('mem-room-1'), to: memoryRef('mem-room-2'), kind: '共享约束', edgeClass: 'assertion', evidenceCount: 2 },
  { from: memoryRef('mem-room-1'), to: memoryRef('mem-room-3'), kind: '交付投影', edgeClass: 'path_projection', evidenceCount: 1 },
  { from: memoryRef('mem-room-1'), to: memoryRef('mem-room-4'), kind: '治理关联', edgeClass: 'exploratory', evidenceCount: null },
  { from: memoryRef('mem-room-2'), to: memoryRef('mem-room-4'), kind: '权限屏障', edgeClass: 'assertion', evidenceCount: 2 },
  { from: memoryRef('mem-admin-1'), to: memoryRef('mem-mock-1'), kind: '主 Bot 记忆', edgeClass: 'path_projection', evidenceCount: 2 },
  { from: memoryRef('mem-admin-1'), to: memoryRef('mem-room-1'), kind: '共享约定', edgeClass: 'assertion', evidenceCount: 3 },
  { from: memoryRef('mem-admin-1'), to: memoryRef('mem-coral-1'), kind: '跨库核查', edgeClass: 'exploratory', evidenceCount: null },
]
