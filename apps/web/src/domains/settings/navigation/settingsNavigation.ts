import { msg } from "gt-react";

const SETTINGS_PROFILE = {
  id: "profile",
  title: msg("My profile"),
  subtitle: msg("Personal introduction and activity"),
  keywords: ["profile", "activity", "个人主页", "个人中心", "活跃记录"],
} as const;

/** One section identity, title and searchable destination for both Settings entry points. */
export const SETTINGS_NAVIGATION = [
  {
    id: "personal-preferences",
    title: msg("Preferences"),
    sections: [
      {
        id: "account",
        title: msg("Account"),
        subtitle: msg("About me, account, and communication preferences"),
        keywords: [
          "account",
          "账户",
          "账号",
          "个人资料",
          "头像",
          "persona",
          "about me",
          "bio",
          "sign in with Google",
          "Google login",
          "关于我",
          "使用 Google 登录",
          "谷歌登录",
          "谷歌登陆",
        ],
      },
      {
        id: "general",
        rows: [
          {
            id: "send-shortcut",
            title: msg("Send shortcut"),
            keywords: ["enter", "send shortcut", "发送快捷键", "回车", "发送方式"],
          },
          {
            id: "work-location",
            title: msg("Work location"),
            keywords: [
              "path display",
              "relative path",
              "full path",
              "工作位置",
              "路径显示",
              "相对路径",
              "完整路径",
              "智能显示",
            ],
          },
          {
            id: "tool-visibility",
            title: msg("Tool call visibility"),
            keywords: [
              "tool calls",
              "tool visibility",
              "工具调用",
              "工具显示",
              "工具可见性",
              "折叠工具",
            ],
          },
          {
            id: "notification-mode",
            title: msg("Notification mode"),
            keywords: ["notify", "sound", "notifications", "通知", "提醒", "声音"],
          },
          {
            id: "voice-dictation",
            title: msg("Voice & dictation"),
            keywords: ["speech", "voice", "microphone", "语音", "听写", "麦克风"],
          },
        ],
        title: msg("General"),
        subtitle: msg("Language, conversation behavior, and notifications"),
        keywords: ["preferences", "locale", "language", "notifications", "通用", "语言", "通知"],
      },
      {
        id: "appearance",
        rows: [
          {
            id: "reduce-motion",
            title: msg("Reduce motion"),
            keywords: ["motion", "animation", "动画", "减少动态效果", "动效"],
          },
        ],
        title: msg("Appearance"),
        subtitle: msg("Theme presets, custom palette, and text scale"),
        legacyTitle: msg("Appearance & Editor"),
        keywords: [
          "theme",
          "ember",
          "grove",
          "ocean",
          "dark",
          "font",
          "editor",
          "外观",
          "主题",
          "字号",
        ],
      },
      {
        id: "shortcuts",
        title: msg("Keyboard shortcuts"),
        subtitle: msg("Find commands and customize their shortcuts"),
        keywords: ["keyboard shortcuts", "keybindings", "快捷键", "键盘快捷键", "按键"],
      },
    ],
  },
  {
    id: "workspace",
    title: msg("Workspace"),
    sections: [
      {
        id: "models",
        rows: [
          {
            id: "model-providers",
            title: msg("Model connections"),
            keywords: [
              "providers",
              "api key",
              "oauth",
              "provider login",
              "openrouter",
              "kimi",
              "moonshot",
              "glm",
              "智谱",
              "opencode",
              "minimax",
              "模型提供方",
              "服务商",
              "提供商",
              "供应商",
              "密钥",
              "模型登录",
              "授权",
              "模型服务",
            ],
          },
        ],
        title: msg("Models"),
        pageTitle: msg("Models & Usage"),
        subtitle: msg("Providers, default model, and reasoning effort"),
        keywords: ["models", "pi", "provider", "runtime", "reasoning", "模型"],
        related: [
          {
            id: "usage",
            title: msg("Usage"),
            subtitle: msg("Usage totals, costs, and budgets"),
            keywords: [
              "tokens",
              "cost",
              "quota",
              "budgets",
              "用量",
              "额度",
              "费用",
              "预算",
              "配额",
              "汇率",
              "保留期",
            ],
          },
        ],
      },
      {
        id: "projects",
        rows: [
          {
            id: "authorized-folders",
            title: msg("Authorized folders"),
            keywords: [
              "folder access",
              "bot grants",
              "permissions",
              "项目授权",
              "文件夹",
              "文件夹权限",
              "目录授权",
              "访问权限",
            ],
          },
        ],
        title: msg("Projects & Access"),
        subtitle: msg("Authorized folders and workspace access scope"),
        legacyTitle: msg("Projects & Worktrees"),
        keywords: [
          "projects",
          "folders",
          "access",
          "grants",
          "worktrees",
          "issue tracker",
          "伙伴文件",
          "日常文件",
          "partner files",
          "项目",
          "目录",
          "问题追踪",
        ],
      },
      {
        id: "spaces",
        rows: [
          {
            id: "space-navigation",
            title: msg("Customize navigation"),
            keywords: ["navigation", "neighbors", "rooms", "导航", "邻居", "房间"],
          },
          {
            id: "view-catalog",
            title: msg("Manage views"),
            keywords: [
              "git",
              "pr",
              "diff",
              "terminal",
              "browser preview",
              "workflows",
              "工作台",
              "预览",
              "终端",
              "工作流",
              "视图开关",
              "视图目录",
            ],
          },
        ],
        title: msg("Spaces & Views"),
        subtitle: msg("Manage saved spaces and optional workspace views"),
        legacyTitle: msg("Spaces & Plugins"),
        keywords: ["spaces", "views", "panels", "capabilities", "空间", "视图"],
      },
      {
        id: "observation",
        pageTitle: msg("Monitoring & Automation"),
        title: msg("Environment monitoring"),
        subtitle: msg("Read-only accounts, sources and subscriptions"),
        rows: [
          {
            id: "external-accounts",
            title: msg("External accounts"),
            keywords: [
              "Gmail",
              "Google mail",
              "Google Calendar",
              "IMAP",
              "external accounts",
              "谷歌邮箱",
              "授权邮箱",
              "邮件",
              "日历",
              "外部账号连接",
              "外部账户",
            ],
          },
        ],
        keywords: ["monitoring", "subscriptions", "CalDAV", "webhook", "环境监听", "订阅"],
        related: [
          {
            id: "automations",
            title: msg("Automations"),
            subtitle: msg("Scheduled rules and actions triggered by subscriptions"),
            keywords: [
              "automations",
              "rules",
              "subscriptions",
              "schedule",
              "自动化",
              "定时",
              "规则",
            ],
          },
        ],
      },
    ],
  },
  {
    id: "device-data",
    title: msg("Devices & Data"),
    sections: [
      {
        id: "devices",
        title: msg("Devices & Connections"),
        subtitle: msg("Primary host, pairing and trusted devices"),
        legacyTitle: msg("Host & Clients"),
        keywords: ["devices", "host", "paired", "设备", "配对", "后台", "WSL", "主机"],
      },
      {
        id: "diagnostics",
        rows: [
          {
            id: "check-updates",
            title: msg("Check for updates"),
            keywords: ["check for updates", "desktop update", "检查更新", "检查版本更新"],
          },
          {
            id: "logs-path",
            title: msg("Application logs"),
            keywords: [
              "log path",
              "logs directory",
              "application logs",
              "日志路径",
              "日志目录",
              "应用日志",
            ],
          },
        ],
        title: msg("About & Diagnostics"),
        subtitle: msg("Version, updates, diagnostics, and local logs"),
        legacyTitle: msg("Storage, Diagnostics & About"),
        keywords: [
          "diagnostics",
          "about",
          "logs",
          "version",
          "updates",
          "licenses",
          "诊断",
          "关于",
          "版本",
          "更新",
          "许可证",
        ],
      },
      {
        id: "backup",
        rows: [
          {
            id: "restore-archive",
            title: msg("Restore archive"),
            keywords: ["restore", "migration", "import", "恢复", "迁移", "换机", "导入备份"],
          },
        ],
        title: msg("Data & Storage"),
        legacyTitle: msg("Backup & Restore"),
        subtitle: msg("Storage usage, backups, and migration"),
        keywords: [
          "storage",
          "sqlite",
          "cache",
          "backup",
          "archive",
          "restore",
          "migration",
          "数据",
          "存储",
          "储存",
          "缓存",
          "备份",
          "归档",
          "恢复",
          "迁移",
          "换机",
        ],
      },
    ],
  },
] as const;
type SettingsPage = (typeof SETTINGS_NAVIGATION)[number]["sections"][number];
type LinkedPage = Extract<SettingsPage, { related: readonly unknown[] }>;
type SettingsSectionDescriptor =
  | SettingsPage
  | LinkedPage["related"][number]
  | typeof SETTINGS_PROFILE;
type SectionWithRows = Extract<SettingsSectionDescriptor, { rows: readonly unknown[] }>;
export type SettingsRowId = SectionWithRows["rows"][number]["id"];
export type SettingsSectionId = SettingsSectionDescriptor["id"];
export type SettingsRowNavigation = {
  readonly section: SettingsSectionId;
  readonly row: SettingsRowId;
};
export type SettingsNavSectionId = SettingsSectionId;

const settingsPages = SETTINGS_NAVIGATION.flatMap<SettingsPage>(({ sections }) => sections);
export const SETTINGS_SECTIONS = [
  SETTINGS_PROFILE,
  ...settingsPages.flatMap<SettingsSectionDescriptor>((page) =>
    "related" in page ? [page, ...page.related] : [page],
  ),
];
export function settingsPageFor(section: SettingsSectionId) {
  if (section === "profile") return SETTINGS_PROFILE;
  return settingsPages.find(
    (page) =>
      page.id === section || ("related" in page && page.related.some((tab) => tab.id === section)),
  )!;
}
export const SETTINGS_SECTION_IDS = SETTINGS_SECTIONS.map(({ id }) => id);

export type ViewCatalogSpec = readonly [
  string,
  string,
  "code-files" | "source-control" | "runtime" | "workflow",
  (
    | "git"
    | "diff"
    | "pr"
    | "issue"
    | "terminal"
    | "browser"
    | "device"
    | "files"
    | "workflow"
    | "search"
  ),
];

export const VIEW_CATALOG_SPECS: Readonly<Record<string, ViewCatalogSpec>> = {
  "daily-files": [
    msg("Daily files"),
    msg(
      "Continue editing recent documents or browse a companion’s folder without choosing a project.",
    ),
    "code-files",
    "files",
  ],
  file: [
    msg("Files Explorer & Editor"),
    msg("Browse project folders and edit a file alongside the conversation."),
    "code-files",
    "files",
  ],
  diff: [
    msg("Diff Inspector"),
    msg("Compare changes line by line before you commit."),
    "code-files",
    "diff",
  ],
  git: [
    msg("Git Workbench"),
    msg("Stage files, create a commit and trace changes across branches."),
    "source-control",
    "git",
  ],
  pr: [
    msg("Pull Requests"),
    msg("Check a pull request’s diff, reviews and build results together."),
    "source-control",
    "pr",
  ],
  issue: [
    msg("Project issues"),
    msg("Open an issue to read the discussion, reply or update its status."),
    "source-control",
    "issue",
  ],
  terminal: [
    msg("Integrated Terminal"),
    msg("Run commands in the project directory and follow their output."),
    "runtime",
    "terminal",
  ],
  preview: [
    msg("Browser Preview"),
    msg("Open a local site beside the code to check your changes."),
    "runtime",
    "browser",
  ],
  workflow: [
    msg("Workflows"),
    msg("Run a workflow and respond when a step needs your input."),
    "workflow",
    "workflow",
  ],
  artifact: [
    msg("Artifacts"),
    msg("View conversation deliverables and their versions."),
    "code-files",
    "files",
  ],
  observation: [
    msg("Observations"),
    msg("Check whether a subscription is active and see its latest events."),
    "runtime",
    "search",
  ],
  device: [
    msg("Mobile Devices"),
    msg("Find a connected phone or emulator and interact with its screen."),
    "runtime",
    "device",
  ],
};
