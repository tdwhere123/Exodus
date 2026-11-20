import type { BotRecord } from '@exodus/protocol'

export type HeatmapLevel = 0 | 1 | 2 | 3 | 4

export type HeatmapCell = {
  readonly key: string
  readonly weekIndex: number
  readonly dayIndex: number
  readonly dateLabel: string
  readonly level: HeatmapLevel
  readonly requestCount: number
}

export type UsageRange = 'day' | 'week' | 'month' | 'all'
export type UsageSessionKind = 'all' | 'main' | 'fork' | 'worker'

export type MockUsageRow = {
  readonly id: string
  readonly label: string
  readonly providerId: string
  readonly modelId: string
  readonly botName: string
  readonly roomName: string | null
  readonly sessionKind: 'main' | 'fork' | 'worker'
  readonly ranges: readonly UsageRange[]
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number | null
  readonly cacheWriteTokens: number | null
  readonly totalTokens: number
  readonly partial: boolean
}

export type MockGraphNode = {
  readonly id: string
  readonly label: string
  readonly kind: 'focus' | 'neighbor'
  readonly groupLabel: string
  readonly excerpt: string
  readonly ownerBotId: string | null
  readonly x: number
  readonly y: number
  readonly radius: number
}

export type MockGraphEdge = {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly relationLabel: string
}

export type MockMemoryGraphCluster = {
  readonly scopeTitle: string
  readonly nodes: readonly MockGraphNode[]
  readonly edges: readonly MockGraphEdge[]
}

export const MOCK_OVERVIEW_KPIS = {
  totalTokens: 1_482_640,
  weekTokens: 246_810,
  monthTokens: 892_430,
} as const

export function buildMockHeatmapCells(): readonly HeatmapCell[] {
  const cells: HeatmapCell[] = []
  const totalWeeks = 53
  const baseDate = new Date(2026, 10, 20)
  const totalDays = totalWeeks * 7

  for (let week = 0; week < totalWeeks; week += 1) {
    for (let day = 0; day < 7; day += 1) {
      const idx = week * 7 + day
      const daysAgo = totalDays - 1 - idx
      const d = new Date(baseDate.getTime() - daysAgo * 86_400_000)
      const dateLabel = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      let h = Math.imul((week + 11) ^ Math.imul(day + 7, 0x9e3779b1), 0x85ebca6b) >>> 0
      h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
      const hash = ((h ^ (h >>> 16)) >>> 0) & 0xff
      const weekWave = Math.sin(week * 0.42 + 0.8) * 24
      const weekendDip = day === 0 || day === 6 ? 56 : 0
      const recentBoost = week > 44 ? 26 : week > 28 ? 10 : 0
      const score = hash + weekWave - weekendDip + recentBoost

      let level: HeatmapLevel = 0
      let requestCount = 0
      if (score > 215) {
        level = 4
        requestCount = 42 + (hash % 19)
      } else if (score > 168) {
        level = 3
        requestCount = 24 + (hash % 16)
      } else if (score > 120) {
        level = 2
        requestCount = 11 + (hash % 11)
      } else if (score > 78) {
        level = 1
        requestCount = 3 + (hash % 7)
      }

      cells.push({
        key: `w${week}-d${day}`,
        weekIndex: week,
        dayIndex: day,
        dateLabel,
        level,
        requestCount,
      })
    }
  }
  return cells
}

export const MOCK_USAGE_ROWS: readonly MockUsageRow[] = [
  {
    id: 'u-moss-main',
    label: 'Moss · 持续私聊',
    providerId: 'deepseek',
    modelId: 'deepseek-chat',
    botName: 'Moss',
    roomName: null,
    sessionKind: 'main',
    ranges: ['day', 'week', 'month', 'all'],
    inputTokens: 48_320,
    outputTokens: 19_840,
    cacheReadTokens: 31_400,
    cacheWriteTokens: 4_120,
    totalTokens: 103_680,
    partial: false,
  },
  {
    id: 'u-linus-main',
    label: 'Linus · 架构与审阅',
    providerId: 'deepseek',
    modelId: 'deepseek-reasoner',
    botName: 'Linus',
    roomName: null,
    sessionKind: 'main',
    ranges: ['day', 'week', 'month', 'all'],
    inputTokens: 64_150,
    outputTokens: 28_910,
    cacheReadTokens: 18_200,
    cacheWriteTokens: null,
    totalTokens: 111_260,
    partial: true,
  },
  {
    id: 'u-garden-room',
    label: 'Garden Study · Room 协作',
    providerId: 'deepseek',
    modelId: 'deepseek-chat',
    botName: 'Moss',
    roomName: 'Garden Study',
    sessionKind: 'main',
    ranges: ['week', 'month', 'all'],
    inputTokens: 52_740,
    outputTokens: 21_305,
    cacheReadTokens: 26_110,
    cacheWriteTokens: 3_680,
    totalTokens: 103_835,
    partial: false,
  },
  {
    id: 'u-moss-fork',
    label: 'Moss · 排版对照 Fork',
    providerId: 'deepseek',
    modelId: 'deepseek-chat',
    botName: 'Moss',
    roomName: null,
    sessionKind: 'fork',
    ranges: ['week', 'month', 'all'],
    inputTokens: 18_420,
    outputTokens: 9_140,
    cacheReadTokens: 12_900,
    cacheWriteTokens: 1_250,
    totalTokens: 41_710,
    partial: false,
  },
  {
    id: 'u-worker-audit',
    label: '只读对比度校对 · Worker',
    providerId: 'deepseek',
    modelId: 'deepseek-reasoner',
    botName: 'Coral',
    roomName: 'Garden Study',
    sessionKind: 'worker',
    ranges: ['month', 'all'],
    inputTokens: 31_880,
    outputTokens: 11_620,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    totalTokens: 43_500,
    partial: true,
  },
  {
    id: 'u-qing-main',
    label: 'Qing · 资料整理',
    providerId: 'deepseek',
    modelId: 'deepseek-chat',
    botName: 'Qing',
    roomName: null,
    sessionKind: 'main',
    ranges: ['month', 'all'],
    inputTokens: 27_910,
    outputTokens: 14_230,
    cacheReadTokens: 15_400,
    cacheWriteTokens: 2_190,
    totalTokens: 59_730,
    partial: false,
  },
]

export function buildMockMemoryGraph(
  scopeKind: 'bot' | 'room_shared' | 'user_admin',
  selectedBot: BotRecord | null,
  bots: readonly BotRecord[],
): MockMemoryGraphCluster {
  const firstBotId = selectedBot?.botId ?? bots[0]?.botId ?? null
  const secondBotId = bots[1]?.botId ?? firstBotId
  const thirdBotId = bots[2]?.botId ?? firstBotId

  if (scopeKind === 'room_shared') {
    return {
      scopeTitle: '共享范围 · Garden Study（一跳邻域）',
      nodes: [
        {
          id: 'rm-center',
          label: '薄荷雾排版约定',
          kind: 'focus',
          groupLabel: '共享资料与项目知识',
          excerpt: 'Garden Study 共同约定：优先沿用薄荷雾浅色中性底与克制留白。',
          ownerBotId: firstBotId,
          x: 380,
          y: 190,
          radius: 10,
        },
        {
          id: 'rm-n1',
          label: '只读来源边界',
          kind: 'neighbor',
          groupLabel: '共享资料与项目知识',
          excerpt: 'Room 共享记忆不暴露成员私库，交叉引用仅限获授权摘录。',
          ownerBotId: secondBotId,
          x: 205,
          y: 115,
          radius: 8,
        },
        {
          id: 'rm-n2',
          label: '霞鹜文楷引用块',
          kind: 'neighbor',
          groupLabel: '我明确说过的',
          excerpt: '正文引用块默认启用霞鹜文楷，与正文黑体自然区隔。',
          ownerBotId: firstBotId,
          x: 565,
          y: 118,
          radius: 8,
        },
        {
          id: 'rm-n3',
          label: '离席成员墓碑保留',
          kind: 'neighbor',
          groupLabel: 'Bot 对经历的理解',
          excerpt: '永久删除成员后共享历史保留并显示不可反查的「已删除」墓碑。',
          ownerBotId: thirdBotId,
          x: 530,
          y: 282,
          radius: 8,
        },
        {
          id: 'rm-n4',
          label: 'Worker 隔离边界',
          kind: 'neighbor',
          groupLabel: '共享资料与项目知识',
          excerpt: '临时 Worker 独立运行，默认不挂载 Alaya 长期记忆。',
          ownerBotId: secondBotId,
          x: 220,
          y: 278,
          radius: 8,
        },
      ],
      edges: [
        { id: 're-1', from: 'rm-center', to: 'rm-n1', relationLabel: '共享约束' },
        { id: 're-2', from: 'rm-center', to: 'rm-n2', relationLabel: '视觉延续' },
        { id: 're-3', from: 'rm-center', to: 'rm-n3', relationLabel: '治理规则' },
        { id: 're-4', from: 'rm-center', to: 'rm-n4', relationLabel: '上下文隔离' },
      ],
    }
  }

  if (scopeKind === 'user_admin') {
    return {
      scopeTitle: '管理视角 · 跨来源只读核查（一跳邻域）',
      nodes: [
        {
          id: 'ad-center',
          label: '个人工作区长期偏好',
          kind: 'focus',
          groupLabel: '我明确说过的',
          excerpt: '本地优先，不把日常对话强制套入编程任务或审批工单。',
          ownerBotId: firstBotId,
          x: 380,
          y: 190,
          radius: 10,
        },
        {
          id: 'ad-n1',
          label: 'Moss · 色彩与字体笔记',
          kind: 'neighbor',
          groupLabel: 'Bot 对经历的理解',
          excerpt: '印象派哑光油画光球搭配薄荷雾极浅中性底，零重阴影。',
          ownerBotId: firstBotId,
          x: 210,
          y: 105,
          radius: 9,
        },
        {
          id: 'ad-n2',
          label: 'Linus · 事务与租约边界',
          kind: 'neighbor',
          groupLabel: 'Bot 对经历的理解',
          excerpt: 'SQLite 短事务与外部投递解耦，重启前先核查租约与原生回执。',
          ownerBotId: secondBotId,
          x: 560,
          y: 112,
          radius: 9,
        },
        {
          id: 'ad-n3',
          label: 'Coral · 阅读摘录索引',
          kind: 'neighbor',
          groupLabel: '共享资料与项目知识',
          excerpt: '按主题维护可回溯的外部摘录与来源锚点。',
          ownerBotId: thirdBotId,
          x: 545,
          y: 280,
          radius: 8,
        },
        {
          id: 'ad-n4',
          label: 'Codex 历史导入草稿',
          kind: 'neighbor',
          groupLabel: '共享资料与项目知识',
          excerpt: '仅引用本机原文件，导入授权冻结给当时主 Bot，不自动泛化。',
          ownerBotId: firstBotId,
          x: 215,
          y: 280,
          radius: 8,
        },
      ],
      edges: [
        { id: 'ae-1', from: 'ad-center', to: 'ad-n1', relationLabel: '主 Bot 记忆' },
        { id: 'ae-2', from: 'ad-center', to: 'ad-n2', relationLabel: '架构约束' },
        { id: 'ae-3', from: 'ad-center', to: 'ad-n3', relationLabel: '主题归档' },
        { id: 'ae-4', from: 'ad-center', to: 'ad-n4', relationLabel: '外部来源' },
      ],
    }
  }

  const botName = selectedBot?.name ?? '主 Bot'
  return {
    scopeTitle: `${botName} · 个人记忆一跳邻域`,
    nodes: [
      {
        id: 'bt-center',
        label: '薄荷雾设计语言',
        kind: 'focus',
        groupLabel: '我明确说过的',
        excerpt: '以极淡薄荷绿中性底与日式留白为主导，避免高饱和与重卡片框。',
        ownerBotId: firstBotId,
        x: 380,
        y: 190,
        radius: 10,
      },
      {
        id: 'bt-n1',
        label: '离线字库规范',
        kind: 'neighbor',
        groupLabel: '我明确说过的',
        excerpt: 'Inter、思源黑体、JetBrains Mono 与霞鹜文楷全量离线打包。',
        ownerBotId: firstBotId,
        x: 205,
        y: 120,
        radius: 8,
      },
      {
        id: 'bt-n2',
        label: '油画微缩天象光球',
        kind: 'neighbor',
        groupLabel: 'Bot 对经历的理解',
        excerpt: '哑光厚涂流云搭配七种微缩天象，零卡通眼睛与硬高光。',
        ownerBotId: firstBotId,
        x: 565,
        y: 125,
        radius: 8,
      },
      {
        id: 'bt-n3',
        label: '同身份 Fork 语义',
        kind: 'neighbor',
        groupLabel: 'Bot 对经历的理解',
        excerpt: '从闭合切点分叉并行任务时保持同一 Bot 身份与视角连续性。',
        ownerBotId: firstBotId,
        x: 520,
        y: 285,
        radius: 8,
      },
      {
        id: 'bt-n4',
        label: '只读 Worker 边界',
        kind: 'neighbor',
        groupLabel: '共享资料与项目知识',
        excerpt: '一次性执行者使用全局与项目 Skills，不挂载长期记忆。',
        ownerBotId: firstBotId,
        x: 235,
        y: 282,
        radius: 8,
      },
    ],
    edges: [
      { id: 'be-1', from: 'bt-center', to: 'bt-n1', relationLabel: '排版支撑' },
      { id: 'be-2', from: 'bt-center', to: 'bt-n2', relationLabel: '视觉核心' },
      { id: 'be-3', from: 'bt-center', to: 'bt-n3', relationLabel: '会话延续' },
      { id: 'be-4', from: 'bt-center', to: 'bt-n4', relationLabel: '职责区分' },
    ],
  }
}
