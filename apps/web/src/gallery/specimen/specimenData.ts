import type { ExodusThemeId } from "~/ui/theme";
import {
  NEIGHBOR_AVATARS,
  type NeighborAvatarEntry,
  type NeighborAvatarId,
} from "~/assets/avatars/avatarCatalog";

export type SpecimenLocale = "zh" | "en";

/** Specimen fixture copy ships in both languages; it never reaches production catalogs. */
export interface Bilingual {
  readonly zh: string;
  readonly en: string;
}

export const pick = (copy: Bilingual, locale: SpecimenLocale) => copy[locale];

export type SpecimenSceneId =
  | "study-chat"
  | "empty-option-c"
  | "companion-card"
  | "precision-workbench"
  | "neighbor-bench";

export type SpecimenFrame = "full" | "wide" | "narrow";

/** What every scene reads from the studio: language, theme and the two demo toggles. */
export interface SpecimenContext {
  readonly scene: SpecimenSceneId;
  readonly locale: SpecimenLocale;
  readonly appearance: "light" | "dark";
  readonly theme: ExodusThemeId;
  readonly onThemeChange: (theme: ExodusThemeId) => void;
  readonly pendingCount: number;
  readonly queuePaused: boolean;
  readonly onQueuePausedChange: (paused: boolean) => void;
}

export const SPECIMEN_SCENES: readonly {
  readonly id: SpecimenSceneId;
  readonly name: Bilingual;
}[] = [
  { id: "study-chat", name: { zh: "日常书房对话", en: "Study chat" } },
  { id: "empty-option-c", name: { zh: "空态 · 方案 C", en: "First meeting" } },
  { id: "companion-card", name: { zh: "伴侣小卡", en: "Companion card" } },
  { id: "precision-workbench", name: { zh: "精密工作台", en: "Workbench" } },
  { id: "neighbor-bench", name: { zh: "12 邻居验收台", en: "Neighbor bench" } },
];

export const SPECIMEN_FRAMES: readonly { readonly id: SpecimenFrame; readonly name: Bilingual }[] =
  [
    { id: "full", name: { zh: "全屏", en: "Full" } },
    { id: "wide", name: { zh: "1440", en: "1440" } },
    { id: "narrow", name: { zh: "760", en: "760" } },
  ];

export const COPY = {
  studio: { zh: "北极星样板", en: "North star specimen" },
  studioOpen: { zh: "展开样板工作室", en: "Open specimen studio" },
  studioCollapse: { zh: "收起样板工作室", en: "Collapse specimen studio" },
  backToGallery: { zh: "返回画廊", en: "Back to gallery" },
  scene: { zh: "场景", en: "Scene" },
  theme: { zh: "主题", en: "Theme" },
  locale: { zh: "语言", en: "Language" },
  frame: { zh: "视口", en: "Viewport" },
  pendingDemo: { zh: "待处理演示", en: "Pending demo" },
  queueDemo: { zh: "暂停队列", en: "Paused queue" },
  defaultSpace: { zh: "默认空间", en: "Default space" },
  writingSpace: { zh: "写作", en: "Writing" },
  projectSpace: { zh: "项目 · exodus-web", en: "Project · exodus-web" },
  newSpace: { zh: "新建空间…", en: "New space…" },
  switchSpace: { zh: "切换空间", en: "Switch space" },
  pendingLabel: { zh: "项待处理", en: "waiting for you" },
  contacts: { zh: "通讯录", en: "Contacts" },
  collapseRail: { zh: "收起导航槽", en: "Collapse navigation" },
  expandRail: { zh: "展开导航槽", en: "Expand navigation" },
  pinned: { zh: "已置顶", en: "Pinned" },
  backgroundWork: { zh: "后台工作", en: "Background work" },
  backgroundSummary: { zh: "1 项进行中 · 整理离线同步笔记", en: "1 running · sync notes cleanup" },
  activity: { zh: "动态", en: "Activity" },
  activitySummary: { zh: "Hugo 读完了《夜晚的潜水艇》", en: "Hugo finished a book review" },
  automation: { zh: "自动化", en: "Automation" },
  automationSummary: { zh: "每周阅读回顾 · 周日 20:00", en: "Weekly reading recap · Sun 20:00" },
  settings: { zh: "设置", en: "Settings" },
  settingsSummary: { zh: "主题、模型与连接", en: "Theme, models and connections" },
  closeSettings: { zh: "关闭设置", en: "Close settings" },
  appearance: { zh: "外观", en: "Appearance" },
  appearanceHint: {
    zh: "书房浅色三款，暗黑统一为纯黑松绿。",
    en: "Three study papers, one pure-black Sage dark.",
  },
  composerPlaceholder: { zh: "和 {name} 说点什么…", en: "Message {name}…" },
  attach: { zh: "添加附件", en: "Attach" },
  mention: { zh: "提及", en: "Mention" },
  dictate: { zh: "听写", en: "Dictate" },
  send: { zh: "发送", en: "Send" },
  modelCapsule: { zh: "均衡", en: "Balanced" },
  queueStopped: { zh: "已停止 · 3 条排队已暂停", en: "Stopped · 3 queued messages paused" },
  queueResume: { zh: "继续", en: "Resume" },
  queueClear: { zh: "清空", en: "Clear" },
  you: { zh: "你", en: "You" },
  backToLatest: { zh: "回到最新", en: "Back to latest" },
  forkHere: { zh: "在此分出", en: "Branched here" },
  viewingFork: { zh: "你正在查看分支", en: "Viewing branch" },
  bringBack: { zh: "带回结论", en: "Bring back" },
  backToMain: { zh: "回到主线", en: "Back to main" },
  delegated: {
    zh: "委派了一位帮手 · 整理离线同步笔记 · 已完成",
    en: "delegated a helper · sync notes cleanup · done",
  },
  emptyGreeting: { zh: "下午好，我是 {name}。", en: "Good afternoon, I'm {name}." },
  emptySubtitle: {
    zh: "想聊点什么？日常、读书或项目都可以。",
    en: "What's on your mind? Daily life, books or a project.",
  },
  meetNeighbor: { zh: "换一位邻居", en: "Meet another neighbor" },
  companionHint: { zh: "点对象名开合伴侣小卡", en: "Click the name to toggle the card" },
  defaultModel: { zh: "默认模型", en: "Default model" },
  currentProject: { zh: "当前项目", en: "Current project" },
  noProject: { zh: "日常对话 · 无项目", en: "Daily chat · no project" },
  activeWork: { zh: "后台与自动化", en: "Work and automation" },
  skills: { zh: "生效 Skills", en: "Active skills" },
  persona: { zh: "人格文档 · 3 天前更新", en: "Persona · updated 3 days ago" },
  moreActions: { zh: "更多操作", en: "More actions" },
  viewPersona: { zh: "查看人格与历史", en: "Persona and history" },
  editProfile: { zh: "编辑资料", en: "Edit profile" },
  manageSkills: { zh: "管理 Skills", en: "Manage skills" },
  archive: { zh: "归档", en: "Archive" },
  workbench: { zh: "工作台", en: "Workbench" },
  openWorkbench: { zh: "打开工作台", en: "Open workbench" },
  closeWorkbench: { zh: "收起工作台", en: "Close workbench" },
  resourcePanel: { zh: "资源区", en: "Resources" },
  restoreTabs: { zh: "恢复页签", en: "Restore tabs" },
  noTabs: { zh: "资源区已清空", en: "No open resources" },
  generations: { zh: "青年 · 中年 · 长者", en: "Young · Middle · Senior" },
  benchTitle: { zh: "12 位邻居 · 双构图验收台", en: "12 neighbors · dual composition bench" },
  benchHint: {
    zh: "32px 通讯录行、44px 伴侣卡与 156px 空态半身，分别落在画布、导航槽与抬升面上复核去边。",
    en: "32px contact rows, 44px cards and the 156px half-body, checked for clean edges on canvas, rail and surface.",
  },
} satisfies Record<string, Bilingual>;

export const THEME_NAMES: Record<ExodusThemeId, Bilingual> = {
  ember: { zh: "暖纸 Ember", en: "Ember" },
  grove: { zh: "林间 Grove", en: "Grove" },
  ocean: { zh: "海雾 Ocean", en: "Ocean" },
  dark: { zh: "纯黑松绿", en: "Dark Sage" },
};

export const GENERATION_NAMES: Record<NeighborAvatarEntry["generation"], Bilingual> = {
  young: { zh: "青年", en: "Young" },
  middle: { zh: "中年", en: "Middle" },
  senior: { zh: "长者", en: "Senior" },
};

export type PresenceTone = "talking" | "working" | "waiting" | "result" | "unread" | "idle";

export interface SpecimenContact {
  readonly id: NeighborAvatarId;
  readonly bio: Bilingual;
  readonly hint: Bilingual;
  readonly tone: PresenceTone;
  readonly count?: number;
  readonly pinned?: boolean;
}

export const SPECIMEN_CONTACTS: readonly SpecimenContact[] = [
  {
    id: "mira",
    bio: { zh: "陪你读书与写作的老邻居", en: "Your reading and writing companion" },
    hint: { zh: "正在和你聊天", en: "Chatting with you" },
    tone: "talking",
    pinned: true,
  },
  {
    id: "ren",
    bio: { zh: "可靠的工程搭档", en: "A steady engineering partner" },
    hint: { zh: "后台 · 跑同步测试", en: "Background · running sync tests" },
    tone: "working",
  },
  {
    id: "ada",
    bio: { zh: "严谨的审阅者", en: "A careful reviewer" },
    hint: { zh: "等你批准 · 写入 docs/", en: "Needs approval · write docs/" },
    tone: "waiting",
    count: 1,
  },
  {
    id: "hugo",
    bio: { zh: "退休的物理老师", en: "A retired physics teacher" },
    hint: { zh: "新成果 · 书评已写好", en: "New result · review ready" },
    tone: "result",
  },
  {
    id: "clara",
    bio: { zh: "插画师与咖啡爱好者", en: "Illustrator and coffee lover" },
    hint: { zh: "2 条未读", en: "2 unread" },
    tone: "unread",
    count: 2,
  },
  {
    id: "noah",
    bio: { zh: "刚入行的前端新人", en: "A frontend newcomer" },
    hint: { zh: "昨天 · 聊了 CSS 网格", en: "Yesterday · CSS grid" },
    tone: "idle",
  },
  {
    id: "lan",
    bio: { zh: "园艺与古籍收藏者", en: "Gardener and old-book collector" },
    hint: { zh: "上周 · 推荐了植物图鉴", en: "Last week · a plant atlas" },
    tone: "idle",
  },
];

export const SPECIMEN_ROOM = {
  name: { zh: "周末读书会", en: "Weekend book club" },
  hint: { zh: "Ellis 主持 · 3 位成员", en: "Hosted by Ellis · 3 members" },
  members: ["ellis", "nila", "xi"] as const satisfies readonly NeighborAvatarId[],
};

export const PRESENCE_DIMENSIONS: readonly {
  readonly tone: PresenceTone;
  readonly name: Bilingual;
}[] = [
  { tone: "talking", name: { zh: "交流", en: "Conversation" } },
  { tone: "working", name: { zh: "后台工作", en: "Background work" } },
  { tone: "waiting", name: { zh: "等你处理", en: "Waiting for you" } },
  { tone: "result", name: { zh: "新成果", en: "New result" } },
  { tone: "unread", name: { zh: "未读", en: "Unread" } },
  { tone: "idle", name: { zh: "生命周期 · 正常", en: "Lifecycle · healthy" } },
];

export const SETTINGS_GROUPS: readonly Bilingual[] = [
  { zh: "通用", en: "General" },
  { zh: "关于我", en: "About me" },
  { zh: "模型与连接", en: "Models and connections" },
  { zh: "项目与准入", en: "Projects and access" },
  { zh: "空间与组件", en: "Spaces and components" },
  { zh: "用量", en: "Usage" },
  { zh: "设备与连接", en: "Devices" },
  { zh: "语音、浏览器与快捷键", en: "Voice, browser and shortcuts" },
  { zh: "诊断维护", en: "Diagnostics" },
  { zh: "开源许可", en: "Open source licenses" },
];

export const neighbor = (id: NeighborAvatarId) =>
  NEIGHBOR_AVATARS.find((entry) => entry.id === id) ?? NEIGHBOR_AVATARS[0]!;

export const MAIN_BRANCH = "main";

export interface SpecimenMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly branchId: string;
  readonly parentId: string | null;
  readonly time: string;
  readonly body: Bilingual;
}

export const SPECIMEN_FORKS: readonly { readonly id: string; readonly label: Bilingual }[] = [
  { id: "fork-crdt", label: { zh: "换成 CRDT 的思路", en: "Try a CRDT instead" } },
  { id: "fork-science", label: { zh: "更偏科普的书", en: "Popular science picks" } },
];

const message = (
  id: string,
  role: SpecimenMessage["role"],
  parentId: string | null,
  time: string,
  body: Bilingual,
  branchId = MAIN_BRANCH,
): SpecimenMessage => ({ id, role, branchId, parentId, time, body });

export const SPECIMEN_MESSAGES: readonly SpecimenMessage[] = [
  message("m1", "user", null, "09:12", {
    zh: "早上好 Mira。昨晚那篇关于**离线同步**的笔记有点散，能帮我理一下要点吗？",
    en: "Morning, Mira. Last night's notes on **offline sync** got messy. Could you pull out the key points?",
  }),
  message("m2", "assistant", "m1", "09:12", {
    zh: "早上好。我把笔记压成了三条主线：\n\n1. **本地优先**：每台设备先写本地，联网后再交换变更。\n2. **变更带时钟**：每条批注记录 `deviceId → 计数` 的向量时钟，用来判断先后。\n3. **冲突显式化**：真正并发的修改不偷偷覆盖，而是交给你选择。\n\n其中第三条最值得花时间，它决定了你会不会丢掉某个深夜写下的句子。",
    en: "Morning. I condensed the notes into three threads:\n\n1. **Local first**: every device writes locally, then exchanges changes when online.\n2. **Changes carry clocks**: each annotation records a `deviceId → counter` vector clock to order edits.\n3. **Conflicts stay visible**: truly concurrent edits are never silently overwritten; you choose.\n\nThe third one deserves the most care. It decides whether a sentence written late at night survives.",
  }),
  message("m3", "user", "m2", "09:15", {
    zh: "冲突合并那段我还是没想清楚，能举个具体例子吗？",
    en: "I still don't get the merge part. Can you walk me through a concrete example?",
  }),
  message("m4", "assistant", "m3", "09:16", {
    zh: '当然。假设手机和电脑都离线改了同一条批注，先比较两边的时钟：\n\n```ts\nexport function compareClocks(left: VectorClock, right: VectorClock): ClockOrder {\n  let ahead = false;\n  let behind = false;\n  for (const device of new Set([...Object.keys(left), ...Object.keys(right)])) {\n    const delta = (left[device] ?? 0) - (right[device] ?? 0);\n    if (delta > 0) ahead = true;\n    if (delta < 0) behind = true;\n  }\n  if (ahead && behind) return "concurrent";\n  return ahead ? "after" : behind ? "before" : "equal";\n}\n```\n\n只有返回 `concurrent` 时才算真正的冲突，其余情况直接取较新的一边就好。',
    en: 'Sure. Say your phone and laptop both edited the same annotation offline. Compare their clocks first:\n\n```ts\nexport function compareClocks(left: VectorClock, right: VectorClock): ClockOrder {\n  let ahead = false;\n  let behind = false;\n  for (const device of new Set([...Object.keys(left), ...Object.keys(right)])) {\n    const delta = (left[device] ?? 0) - (right[device] ?? 0);\n    if (delta > 0) ahead = true;\n    if (delta < 0) behind = true;\n  }\n  if (ahead && behind) return "concurrent";\n  return ahead ? "after" : behind ? "before" : "equal";\n}\n```\n\nOnly `concurrent` is a real conflict. Otherwise just keep the newer side.',
  }),
  message("m5", "user", "m4", "09:21", {
    zh: "如果两台设备同时改了同一段批注的文字呢？",
    en: "And if both devices changed the text of the same annotation?",
  }),
  message("m6", "assistant", "m5", "09:22", {
    zh: "这时有三种常见做法，各有代价：\n\n| 策略 | 优点 | 代价 |\n| --- | --- | --- |\n| 最后写入胜出 | 实现最简单 | 会悄悄丢掉一边 |\n| 三方合并 | 保留双方改动 | 需要共同祖先 |\n| 保留双版本 | 绝不丢字 | 需要你事后挑选 |\n\n对批注这种短文本，我建议**三方合并，合并失败时保留双版本**，把选择权留给你。",
    en: "There are three common approaches, each with a cost:\n\n| Strategy | Upside | Cost |\n| --- | --- | --- |\n| Last write wins | Simplest | Silently drops a side |\n| Three-way merge | Keeps both edits | Needs a common ancestor |\n| Keep both versions | Never loses text | You pick later |\n\nFor short annotations I'd suggest **three-way merge, falling back to keeping both versions**, so the final call stays yours.",
  }),
  message("m7", "user", "m6", "09:30", {
    zh: "好，就用三方合并。顺便，周末想读点轻松的，有推荐吗？",
    en: "Okay, three-way merge it is. Also, any light reading for the weekend?",
  }),
  message("m8", "assistant", "m7", "09:31", {
    zh: "有几本很适合周末慢慢读：\n\n- 《夜晚的潜水艇》陈春成：短篇，想象力很轻盈。\n- 《山茶文具店》小川糸：书信与日常，节奏很慢。\n- 《小王子》：每次重读都有新的句子打动你。\n\n> 读书不必赶进度，留一点空白给自己。",
    en: "A few that suit a slow weekend:\n\n- *The Night Submarine* by Chen Chuncheng: light, inventive short stories.\n- *The Camellia Stationery Store* by Ito Ogawa: letters and everyday life, unhurried.\n- *The Little Prince*: a new sentence finds you every reread.\n\n> No need to rush a book. Leave yourself some blank space.",
  }),
  message("m9", "user", "m8", "09:34", {
    zh: "就《夜晚的潜水艇》吧。把今天的结论记进项目笔记。",
    en: "*The Night Submarine* then. Please add today's conclusions to the project notes.",
  }),
  message("m10", "assistant", "m9", "09:35", {
    zh: "已记下：\n\n- 批注合并采用**三方合并**，失败时保留双版本；\n- 新增 `compareClocks`，只有并发修改才算冲突；\n- 周末读物：《夜晚的潜水艇》。\n\n需要的话，我可以在你打开项目时把这些整理成一份改动草案。",
    en: "Noted:\n\n- Annotation merges use **three-way merge**, keeping both versions on failure;\n- Add `compareClocks`; only concurrent edits count as conflicts;\n- Weekend book: *The Night Submarine*.\n\nIf you like, I can turn this into a draft change next time you open the project.",
  }),
  message(
    "f1",
    "user",
    "m4",
    "09:18",
    {
      zh: "换个思路：直接用 CRDT 会不会更省事？",
      en: "Different idea: wouldn't a CRDT be simpler?",
    },
    "fork-crdt",
  ),
  message(
    "f2",
    "assistant",
    "f1",
    "09:19",
    {
      zh: "CRDT 能让合并永远自动收敛，但批注是**短而有意图的文字**，自动交织两段句子往往读不通。它更适合协同长文档；你的场景用时钟加三方合并更可控。",
      en: "A CRDT always converges automatically, but annotations are **short, intentional text**; interleaving two sentences rarely reads well. CRDTs shine for long collaborative documents; clocks plus a three-way merge stay more predictable here.",
    },
    "fork-crdt",
  ),
  message(
    "f3",
    "user",
    "f2",
    "09:20",
    { zh: "明白了，那先记下这个取舍。", en: "Got it, let's note that trade-off." },
    "fork-crdt",
  ),
  message(
    "s1",
    "user",
    "m8",
    "09:32",
    { zh: "有没有更偏科普的？", en: "Anything more popular-science?" },
    "fork-science",
  ),
  message(
    "s2",
    "assistant",
    "s1",
    "09:33",
    {
      zh: "试试《万物简史》，比尔·布莱森把宇宙到细胞讲得像散步聊天；或者《昆虫记》，适合一天读一篇。",
      en: "Try *A Short History of Nearly Everything*: Bill Bryson walks from the cosmos to the cell like a stroll. Or *Souvenirs entomologiques*, one chapter a day.",
    },
    "fork-science",
  ),
];

/** The visible thread for a branch: its own turns plus every ancestor back to the first message. */
export function specimenPath(branchId: string): SpecimenMessage[] {
  const byId = new Map(SPECIMEN_MESSAGES.map((entry) => [entry.id, entry]));
  let tip = SPECIMEN_MESSAGES.findLast((entry) => entry.branchId === branchId);
  const path: SpecimenMessage[] = [];
  while (tip) {
    path.push(tip);
    tip = tip.parentId === null ? undefined : byId.get(tip.parentId);
  }
  return path.toReversed();
}

/** A delegated worker that appears in the timeline but never on the branch rail. */
export const SPECIMEN_WORKER = { id: "worker-sync-notes", afterId: "m2" } as const;
