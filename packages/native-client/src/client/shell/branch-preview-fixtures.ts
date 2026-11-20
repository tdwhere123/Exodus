import type { WorkerStepView } from './branch-view-models.ts'
import type {
  ChatMessageView,
  ContextUsageEstimate,
  TurnProcessView,
} from './center-stream-model.ts'
import type { WorkspaceFileCandidate } from './composer-attachments.tsx'

export interface MockWorkerDetail {
  readonly delegationMessage: string
  readonly steps: readonly WorkerStepView[]
  readonly resultSummary?: string
}

export interface MockForkSpec {
  readonly branchId: string
  readonly title: string
  readonly cutPointTitle: string
  readonly cutPointTurnId: string
  readonly ownerBotId: string
  readonly summary: string
  readonly messages: readonly ChatMessageView[]
}

const NOW = 1_760_000_000_000

export const MOCK_WORKSPACE_FILES: readonly WorkspaceFileCandidate[] = [
  { path: 'packages/native-client/src/client/theme/tokens.css', name: 'tokens.css', dir: 'theme' },
  { path: 'packages/native-client/src/client/shell/composer.tsx', name: 'composer.tsx', dir: 'shell' },
  { path: 'packages/native-client/src/client/shell/branch-spine-rail.tsx', name: 'branch-spine-rail.tsx', dir: 'shell' },
]

export const MOCK_CONTEXT_USAGE_BY_TARGET: Readonly<Record<string, ContextUsageEstimate>> = {
  'bot-moss': {
    usedTokens: 18_420,
    limitTokens: 64_000,
    systemTokens: 3_120,
    toolsTokens: 4_860,
    messagesTokens: 9_640,
    unclassifiedTokens: 800,
    estimated: true,
  },
  'bot-linus': {
    usedTokens: 52_900,
    limitTokens: 64_000,
    systemTokens: 4_100,
    toolsTokens: 11_200,
    messagesTokens: 35_400,
    unclassifiedTokens: 2_200,
    estimated: true,
  },
  'room-garden': {
    usedTokens: 14_300,
    limitTokens: 64_000,
    systemTokens: 2_900,
    toolsTokens: 3_400,
    messagesTokens: 7_450,
    unclassifiedTokens: 550,
    estimated: true,
  },
}

export const MOCK_TURN_PROCESS_BY_MSG: Readonly<Record<string, TurnProcessView>> = {
  'm-4': {
    durationLabel: '1 分 12 秒',
    steps: [
      {
        id: 'mp-1',
        kind: 'file',
        title: '读取 theme/tokens.css 与字体声明',
        detail: '核对薄荷雾画布、阅读墨色与 10 组预设身份色阶',
        durationLabel: '14 秒',
        status: 'done',
      },
      {
        id: 'mp-2',
        kind: 'tool',
        title: '派发只读 Worker · 检索本地风格规范差异',
        detail: '已隔离工作目录并下发对比度验收标准',
        durationLabel: '58 秒',
        status: 'done',
      },
    ],
  },
  'l-10': {
    durationLabel: '46 秒',
    steps: [
      {
        id: 'lp-1',
        kind: 'search',
        title: '扫描工作区核心模块与测试边界',
        detail: '已定位 14 个核心模块与 3 个测试文件',
        durationLabel: '28 秒',
        status: 'done',
      },
      {
        id: 'lp-2',
        kind: 'approval',
        title: '等待确认工作区只读扫描权限',
        detail: '请核准仅在当前项目目录内执行只读审阅工作流',
        durationLabel: '待确认',
        status: 'waiting',
      },
    ],
  },
}

export function enrichMockMessagesWithProcess(
  messagesByBot: Readonly<Record<string, readonly ChatMessageView[]>>,
): Readonly<Record<string, readonly ChatMessageView[]>> {
  const next: Record<string, readonly ChatMessageView[]> = {}
  for (const [botKey, list] of Object.entries(messagesByBot)) {
    next[botKey] = list.map(msg => {
      const proc = MOCK_TURN_PROCESS_BY_MSG[msg.id]
      return proc ? { ...msg, process: proc } : msg
    })
  }
  return next
}

export const MOCK_WORKER_DETAILS: Readonly<Record<string, MockWorkerDetail>> = {
  'wi-1': {
    delegationMessage: '由 Moss 在「薄荷雾层级校对」回合委派：请以只读方式扫描离线字体清单与 Mint Mist 色阶，核对全部文本与按钮对比度。',
    steps: [
      {
        id: 'wi1-s1',
        kind: 'tool',
        title: 'read_tokens · 读取主题语义色板',
        detail: '已读取 tokens.css 共 18 组基础色阶与语义状态令牌，未发现组件级硬编码十六进制颜色。',
        meta: '0.4s',
      },
      {
        id: 'wi1-s2',
        kind: 'progress',
        title: 'verify_typography · 校验 12px 辅助信息与等宽数字',
        detail: '正在复核 Inter + 思源黑体在 320px 窄栏下的截断与 tabular-nums 对齐表现…',
        meta: '进行中',
      },
    ],
  },
  'wi-2': {
    delegationMessage: '由 Moss 派生子任务：验证 10 组预设身份色衍生出的 identity-ink 在画布与选中态上的 WCAG AA 达标情况。',
    steps: [
      {
        id: 'wi2-s1',
        kind: 'tool',
        title: 'audit_palette · 计算 10 色相对比度矩阵',
        detail: '全部 10 组色相在 #FAFCFB 画布上最低对比度为 4.82:1，在 #E4EFE8 选中态上最低 4.61:1。',
        meta: '0.6s',
      },
      {
        id: 'wi2-s2',
        kind: 'result',
        title: '汇总对比度校对回执',
        detail: '全部色相均通过 >=4.5:1 校验，结果已交回主对话等待审阅。',
        meta: '已完成',
      },
    ],
    resultSummary: '10 组衍生色相均达到 WCAG AA (>=4.61:1)，无需调整饱和度上限。',
  },
  'wi-3': {
    delegationMessage: '由 Linus 在「只读扫描边界核查」回合委派：确认本次工作区只读扫描清单均在显式授权目录之内。',
    steps: [
      {
        id: 'wi3-s1',
        kind: 'tool',
        title: 'path_containment · 校验目录边界与符号链接',
        detail: '已扫描 14 个核心模块与 3 个测试边界文件，阻断 1 处越界符号链接引用。',
        meta: '0.8s',
      },
      {
        id: 'wi3-s2',
        kind: 'waiting',
        title: '等待用户确认只读扫描授权',
        detail: '请在原发起对话或待处理入口确认仅授权当前项目目录（排除历史归档路径）。',
        meta: '等待你处理',
      },
    ],
  },
}

export const MOCK_BOT_FORKS: Readonly<Record<string, readonly MockForkSpec[]>> = {
  'bot-moss': [
    {
      branchId: 'fork-moss-editorial',
      title: '高对比编辑排版对照',
      cutPointTitle: '批量创建与薄荷雾层级',
      cutPointTurnId: 'chat:m-2',
      ownerBotId: 'bot-moss',
      summary: '从主线切出对照分支：保持底色安静，仅微调次级标签字重与行间呼吸留白。',
      messages: [
        { id: 'fm-1', role: 'user', text: '把这版界面切一个对照分支，试试更高对比的编辑排版方案，不要改动原主线结论。', createdAt: NOW - 28_000 },
        { id: 'fm-2', role: 'bot', text: '已从当前切点开启同身份 Fork。此方案将次级标题字重微调为 500，正文行距保持 1.68，次级信息对比度稳定在 5.1:1 以上。\n\n如果你认可这组微调，我们再把结论带回主对话确认，不会覆盖你的默认配置。', createdAt: NOW - 24_000 },
        { id: 'fm-3', role: 'user', text: '保留这个留白节奏，同时把引用块的文楷色阶再放轻半档。', createdAt: NOW - 19_000 },
        { id: 'fm-4', role: 'bot', text: '已将文楷引用块底洗淡为极轻的青釉宣纸渐变，长段阅读时层次更从容。', createdAt: NOW - 16_000 },
      ],
    },
  ],
  'bot-linus': [
    {
      branchId: 'fork-linus-reconcile',
      title: '重启回执对账演练',
      cutPointTitle: 'SQLite 事务与租约边界',
      cutPointTurnId: 'chat:l-4',
      ownerBotId: 'bot-linus',
      summary: '独立验证断电恢复时 unknown_pending_reconcile 与迟到回执的幂等处理。',
      messages: [
        { id: 'fl-1', role: 'user', text: '单独开一个分支推演：如果旧 Attempt 迟到返回成功回执，如何避免覆盖新 Attempt？', createdAt: NOW - 90_000 },
        { id: 'fl-2', role: 'bot', text: '在回执落盘前核对 activeAttemptId 与 leaseVersion。迟到的旧回执仅追加为历史留档，不改写当前有效终态。', createdAt: NOW - 82_000 },
      ],
    },
  ],
  'bot-coral': [
    {
      branchId: 'fork-coral-monet',
      title: '莫奈吉维尼色阶摘录',
      cutPointTitle: '本周阅读笔记归档',
      cutPointTurnId: 'chat:m-2',
      ownerBotId: 'bot-coral',
      summary: '整理冷青釉、灰鼠尾草与暖宣纸三层油画罩染关系作为光球参考。',
      messages: [
        { id: 'fc-1', role: 'user', text: '单独整理莫奈吉维尼色阶的笔触摘录，不混入周报主线。', createdAt: NOW - 70_000 },
        { id: 'fc-2', role: 'bot', text: '已按三层罩染整理完毕：天穹取雾蓝青，云腹借微冷灰紫，底光透一抹暖宣纸米色。', createdAt: NOW - 64_000 },
      ],
    },
  ],
}

export function buildFallbackMockFork(botId: string, botName: string, cutPointTitle: string): MockForkSpec {
  return {
    branchId: `fork-${botId}-alt`,
    title: '并行思路验证分支',
    cutPointTitle,
    cutPointTurnId: 'chat:m-2',
    ownerBotId: botId,
    summary: `从 ${botName} 主线分叉出的独立对照分支，不污染主线默认配置。`,
    messages: [
      { id: `f-${botId}-1`, role: 'user', text: '先在分支里验证另一种收拢思路，主线保持原样。', createdAt: NOW - 22_000 },
      { id: `f-${botId}-2`, role: 'bot', text: '已开启独立 Fork 分支，可在此继续深入讨论，随时点击顶部「返回原对话」回到主线。', createdAt: NOW - 18_000 },
    ],
  }
}
