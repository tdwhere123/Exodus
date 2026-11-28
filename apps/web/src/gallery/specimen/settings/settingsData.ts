import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import {
  BookOpen,
  Clock,
  Code,
  Cpu,
  DeviceMobile,
  FolderOpen,
  GitBranch,
  GitDiff,
  GitPullRequest,
  Globe,
  House,
  type Icon,
  Info,
  Layout,
  ListChecks,
  Microphone,
  SlidersHorizontal,
  TerminalWindow,
  TreeStructure,
  UserCircle,
  Wrench,
} from "~/ui/icons";

import { type Bilingual, COPY } from "../specimenData";

export type SettingsSectionId =
  | "general"
  | "about-me"
  | "models"
  | "projects"
  | "spaces"
  | "usage"
  | "devices"
  | "voice-browser"
  | "diagnostics"
  | "licenses";

interface SettingsNavItem {
  readonly id: SettingsSectionId;
  readonly icon: Icon;
  readonly title: Bilingual;
  readonly keywords: string;
}

interface SettingsNavGroup {
  readonly id: string;
  readonly heading: Bilingual;
  readonly items: readonly SettingsNavItem[];
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: "personal",
    heading: { zh: "个人与界面", en: "Personal & interface" },
    items: [
      {
        id: "general",
        icon: SlidersHorizontal,
        title: { zh: "通用", en: "General" },
        keywords:
          "language theme ember grove ocean dark font reading branch rail effort label dots 语言 主题 阅读 圆点",
      },
      {
        id: "about-me",
        icon: UserCircle,
        title: { zh: "关于我", en: "About me" },
        keywords: "profile persona bio avatar monogram user preferences 称呼 头像 简介",
      },
    ],
  },
  {
    id: "runtime",
    heading: { zh: "运行时与能力", en: "Runtime & workspace" },
    items: [
      {
        id: "models",
        icon: Cpu,
        title: { zh: "模型与连接", en: "Models & connections" },
        keywords: "pi runtime provider anthropic openai google oauth api key custom model favorite",
      },
      {
        id: "projects",
        icon: FolderOpen,
        title: { zh: "项目与准入", en: "Projects & access" },
        keywords: "project folder grant permission revoke bot access workspace",
      },
      {
        id: "spaces",
        icon: Layout,
        title: { zh: "空间与组件", en: "Spaces & components" },
        keywords: "space default layout component git diff terminal preview pr issue workflow",
      },
      {
        id: "usage",
        icon: Clock,
        title: { zh: "用量", en: "Usage" },
        keywords: "usage tokens cost bot project automation model completeness unknown",
      },
    ],
  },
  {
    id: "system",
    heading: { zh: "设备与系统", en: "Devices & system" },
    items: [
      {
        id: "devices",
        icon: DeviceMobile,
        title: { zh: "设备与连接", en: "Devices & connections" },
        keywords: "pair qr relay ssh tailscale remote host client",
      },
      {
        id: "voice-browser",
        icon: Microphone,
        title: { zh: "语音、浏览器与快捷键", en: "Voice, browser & shortcuts" },
        keywords: "dictation microphone browser preview profile keybindings shortcuts",
      },
      {
        id: "diagnostics",
        icon: Wrench,
        title: { zh: "诊断与维护", en: "Diagnostics" },
        keywords: "sqlite storage path cpu ram swap admission lease logs",
      },
      {
        id: "licenses",
        icon: Info,
        title: { zh: "开源许可", en: "Open source licenses" },
        keywords: "version license attribution third party legal",
      },
    ],
  },
];

interface SpecimenProjectRecord {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly summary: Bilingual;
  readonly lastSegment: Bilingual;
}

export const SPECIMEN_PROJECTS: readonly SpecimenProjectRecord[] = [
  {
    id: "exodus-web",
    name: "exodus-web",
    path: "~/vibe/Exodus",
    summary: { zh: "主应用前端与本地运行时", en: "Main web client and local runtime" },
    lastSegment: { zh: "延续最近段 · 离线同步设计", en: "Resumes latest segment · offline sync" },
  },
  {
    id: "reading-notes",
    name: "reading-notes",
    path: "~/notes/reading",
    summary: { zh: "个人书摘与长文草稿库", en: "Personal book notes and essay drafts" },
    lastSegment: { zh: "延续最近段 · 周末书单", en: "Resumes latest segment · weekend list" },
  },
];

interface SpecimenGrantEntry {
  readonly id: string;
  readonly botId: NeighborAvatarId;
  readonly projectId: string;
  readonly grantedAt: Bilingual;
}

export const INITIAL_PROJECT_GRANTS: readonly SpecimenGrantEntry[] = [
  {
    id: "mira:reading-notes",
    botId: "mira",
    projectId: "reading-notes",
    grantedAt: { zh: "12 天前授予", en: "Granted 12 days ago" },
  },
  {
    id: "mira:exodus-web",
    botId: "mira",
    projectId: "exodus-web",
    grantedAt: { zh: "3 天前授予", en: "Granted 3 days ago" },
  },
  {
    id: "ren:exodus-web",
    botId: "ren",
    projectId: "exodus-web",
    grantedAt: { zh: "18 天前授予", en: "Granted 18 days ago" },
  },
  {
    id: "ada:exodus-web",
    botId: "ada",
    projectId: "exodus-web",
    grantedAt: { zh: "5 天前授予", en: "Granted 5 days ago" },
  },
];

const REVOKED_GRANTS_KEY = "exodus.specimen.revoked-grants";

export function readSpecimenGrants() {
  try {
    const revoked: unknown = JSON.parse(window.sessionStorage.getItem(REVOKED_GRANTS_KEY) ?? "[]");
    if (Array.isArray(revoked)) {
      return INITIAL_PROJECT_GRANTS.filter((grant) => !revoked.includes(grant.id));
    }
  } catch {
    return INITIAL_PROJECT_GRANTS;
  }
  return INITIAL_PROJECT_GRANTS;
}

export function saveSpecimenGrants(grants: readonly SpecimenGrantEntry[]) {
  const retained = new Set(grants.map((grant) => grant.id));
  const revoked = INITIAL_PROJECT_GRANTS.filter((grant) => !retained.has(grant.id));
  window.sessionStorage.setItem(
    REVOKED_GRANTS_KEY,
    JSON.stringify(revoked.map((grant) => grant.id)),
  );
}

interface SpecimenSpaceEntry {
  readonly id: string;
  readonly icon: Icon;
  readonly name: Bilingual;
  readonly desc: Bilingual;
  readonly isDefault?: boolean;
}

export const INITIAL_SPACES: readonly SpecimenSpaceEntry[] = [
  {
    id: "default",
    icon: House,
    name: COPY.defaultSpace,
    desc: {
      zh: "日常书房 · 可恢复系统布局，默认空间不可删除。",
      en: "Daily study · The default space can be reset and is protected from deletion.",
    },
    isDefault: true,
  },
  {
    id: "writing",
    icon: BookOpen,
    name: COPY.writingSpace,
    desc: {
      zh: "长文与读书笔记 · 默认打开 Markdown 预览",
      en: "Long-form notes · Markdown preview default",
    },
  },
  {
    id: "project",
    icon: Code,
    name: COPY.projectSpace,
    desc: {
      zh: "项目工作台 · 固定文件差异与 Git 提交视图",
      en: "Project workbench · pinned file diffs and Git history",
    },
  },
];

interface SpecimenComponentToggle {
  readonly id: string;
  readonly icon: Icon;
  readonly name: Bilingual;
  readonly desc: Bilingual;
  readonly defaultEnabled: boolean;
}

export const SPECIMEN_COMPONENTS: readonly SpecimenComponentToggle[] = [
  {
    id: "git",
    icon: GitBranch,
    name: { zh: "Git 变更与提交轨道", en: "Git changes & graph" },
    desc: { zh: "工作区暂存、提交与分支图谱视图。", en: "Staging, commits, and branch rail view." },
    defaultEnabled: true,
  },
  {
    id: "diff",
    icon: GitDiff,
    name: { zh: "文件变更 Diff", en: "File diffs" },
    desc: { zh: "分栏与行内代码差异审阅视图。", en: "Split and unified code diff viewer." },
    defaultEnabled: true,
  },
  {
    id: "terminal",
    icon: TerminalWindow,
    name: { zh: "内置终端", en: "Integrated terminal" },
    desc: {
      zh: "在右栏打开项目本地终端会话。",
      en: "Local project terminal inside the right panel.",
    },
    defaultEnabled: true,
  },
  {
    id: "preview",
    icon: Globe,
    name: { zh: "应用预览浏览器", en: "Browser preview" },
    desc: {
      zh: "内嵌开发服预览、截图与响应式检查。",
      en: "Embedded dev server preview and viewport checks.",
    },
    defaultEnabled: true,
  },
  {
    id: "pr",
    icon: GitPullRequest,
    name: { zh: "Pull Request 面板", en: "Pull requests" },
    desc: { zh: "拉取请求状态、评论与 CI 追踪。", en: "PR status, review threads, and CI checks." },
    defaultEnabled: false,
  },
  {
    id: "issue",
    icon: ListChecks,
    name: { zh: "Issue 跟踪视图", en: "Issue tracker" },
    desc: { zh: "查看与关联项目议题。", en: "Browse and link project issues." },
    defaultEnabled: false,
  },
  {
    id: "workflow",
    icon: TreeStructure,
    name: { zh: "Workflow 编排视图", en: "Workflow runs" },
    desc: { zh: "多步骤持久化流程状态检查。", en: "Durable multi-step automation runs." },
    defaultEnabled: false,
  },
  {
    id: "device",
    icon: DeviceMobile,
    name: { zh: "移动模拟器面板", en: "Mobile simulators" },
    desc: {
      zh: "iOS 模拟器与 Android 仿真器联调。",
      en: "iOS Simulator and Android Emulator bridge.",
    },
    defaultEnabled: false,
  },
];

export type UsageDimensionId = "bot" | "project" | "automation" | "model";

interface UsageRowEntry {
  readonly id: string;
  readonly name: Bilingual;
  readonly sub: Bilingual;
  readonly tokens: string | null;
  readonly cost: string | null;
  readonly completeness: "complete" | "partial" | "unknown";
}

export const SPECIMEN_USAGE_BY_DIMENSION: Readonly<
  Record<UsageDimensionId, readonly UsageRowEntry[]>
> = {
  bot: [
    {
      id: "mira",
      name: { zh: "Mira", en: "Mira" },
      sub: { zh: "18 次运行", en: "18 runs" },
      tokens: "412K",
      cost: "$1.84",
      completeness: "complete",
    },
    {
      id: "ren",
      name: { zh: "Ren", en: "Ren" },
      sub: { zh: "exodus-web · 9 次运行", en: "exodus-web · 9 runs" },
      tokens: "286K",
      cost: "$1.12",
      completeness: "complete",
    },
    {
      id: "ada",
      name: { zh: "Ada", en: "Ada" },
      sub: { zh: "含自定义端点运行", en: "Includes custom endpoint run" },
      tokens: "94K+",
      cost: null,
      completeness: "partial",
    },
  ],
  project: [
    {
      id: "no-project",
      name: { zh: "无项目 · 日常对话", en: "No project · daily chat" },
      sub: { zh: "14 次运行", en: "14 runs" },
      tokens: "238K",
      cost: "$1.06",
      completeness: "complete",
    },
    {
      id: "exodus-web",
      name: { zh: "exodus-web", en: "exodus-web" },
      sub: { zh: "15 次运行 · 3 位邻居", en: "15 runs · 3 Bots" },
      tokens: "554K+",
      cost: "$1.90+",
      completeness: "partial",
    },
    {
      id: "reading-notes",
      name: { zh: "reading-notes", en: "reading-notes" },
      sub: { zh: "未收到此项目的用量回执", en: "No usage reported for this project" },
      tokens: null,
      cost: null,
      completeness: "unknown",
    },
  ],
  automation: [
    {
      id: "weekly-reading",
      name: { zh: "每周阅读回顾", en: "Weekly reading recap" },
      sub: { zh: "Mira · 每周日 20:00", en: "Mira · Sun 20:00" },
      tokens: "48K",
      cost: "$0.21",
      completeness: "complete",
    },
    {
      id: "nightly-sync",
      name: { zh: "同步回归巡检", en: "Nightly sync check" },
      sub: { zh: "Ren · 已暂停", en: "Ren · Paused" },
      tokens: "112K",
      cost: "$0.42",
      completeness: "complete",
    },
  ],
  model: [
    {
      id: "sonnet",
      name: { zh: "Claude Sonnet 4.5", en: "Claude Sonnet 4.5" },
      sub: { zh: "Pi · Anthropic", en: "Pi · Anthropic" },
      tokens: "506K+",
      cost: "$1.84+",
      completeness: "partial",
    },
    {
      id: "gpt54",
      name: { zh: "GPT-5.4", en: "GPT-5.4" },
      sub: { zh: "Pi · OpenAI", en: "Pi · OpenAI" },
      tokens: "286K",
      cost: "$1.12",
      completeness: "complete",
    },
    {
      id: "qwen-local",
      name: { zh: "Qwen3 14B (本地)", en: "Qwen3 14B (Local)" },
      sub: {
        zh: "OpenAI 兼容端点未回报用量",
        en: "OpenAI-compatible endpoint did not report usage",
      },
      tokens: null,
      cost: null,
      completeness: "unknown",
    },
  ],
};

export const SHORTCUTS_LIST: readonly { readonly keys: string; readonly name: Bilingual }[] = [
  { keys: "⌘ K", name: { zh: "全局命令面板与快速跳转", en: "Command palette & quick jump" } },
  { keys: "⌘ F", name: { zh: "当前会话内搜索", en: "Find in conversation" } },
  { keys: "Esc", name: { zh: "关闭浮层", en: "Dismiss overlay" } },
];
