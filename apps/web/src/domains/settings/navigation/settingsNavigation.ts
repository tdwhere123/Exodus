import { msg } from "gt-react";

/** One section identity, title and searchable destination for both Settings entry points. */
export const SETTINGS_NAVIGATION = [
  {
    id: "personal-preferences",
    title: msg("Profile & Preferences"),
    sections: [
      {
        id: "profile",
        title: msg("Personal Center"),
        subtitle: msg("About me, account, and communication preferences"),
        keywords: [
          "profile",
          "persona",
          "about me",
          "bio",
          "sign in with Google",
          "Google login",
          "个人中心",
          "关于我",
          "使用 Google 登录",
          "谷歌登录",
          "谷歌登陆",
        ],
      },
      {
        id: "general",
        title: msg("General"),
        subtitle: msg("Language, conversation behavior, and notifications"),
        keywords: ["preferences", "locale", "language", "notifications", "通用", "语言", "通知"],
      },
      {
        id: "appearance",
        title: msg("Appearance & Editor"),
        subtitle: msg("Theme presets, custom palette, and text scale"),
        legacyTitle: msg("Appearance"),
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
    ],
  },
  {
    id: "model-workspace",
    title: msg("Models & Workspace"),
    sections: [
      {
        id: "models",
        title: msg("Models & Pi Runtime"),
        subtitle: msg("Providers, default model, and reasoning effort"),
        keywords: ["models", "pi", "provider", "runtime", "reasoning", "模型"],
      },
      {
        id: "usage",
        title: msg("Usage"),
        subtitle: msg("Usage totals, costs, and budgets"),
        keywords: ["tokens", "cost", "quota", "budgets", "用量", "额度", "费用", "预算"],
      },
      {
        id: "projects",
        title: msg("Projects & Worktrees"),
        subtitle: msg("Authorized folders and workspace access scope"),
        legacyTitle: msg("Projects & Access"),
        keywords: [
          "projects",
          "folders",
          "access",
          "grants",
          "worktrees",
          "issue tracker",
          "项目",
          "目录",
          "问题追踪",
        ],
      },
      {
        id: "spaces",
        title: msg("Spaces & Plugins"),
        subtitle: msg("Manage saved spaces and optional workspace views"),
        legacyTitle: msg("Spaces & Views"),
        keywords: ["spaces", "views", "panels", "capabilities", "plugins", "空间", "视图", "插件"],
      },
    ],
  },
  {
    id: "connections-automation",
    title: msg("Connections & Automation"),
    sections: [
      {
        id: "automations",
        title: msg("Automations & Subscriptions"),
        subtitle: msg("Scheduled rules and external observation feeds"),
        keywords: [
          "automations",
          "rules",
          "subscriptions",
          "schedule",
          "external accounts",
          "Gmail",
          "IMAP",
          "CalDAV",
          "自动化",
          "订阅",
          "外部账号",
          "外部账户",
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
        rows: [
          {
            id: "keyboard-shortcuts",
            title: msg("Keyboard shortcuts"),
            keywords: ["keyboard shortcuts", "keybindings", "快捷键", "键盘快捷键"],
          },
        ],
        title: msg("Host, Voice & Shortcuts"),
        subtitle: msg("Connected devices, pairing, and voice input"),
        legacyTitle: msg("Host & Clients"),
        keywords: ["devices", "host", "paired", "speech", "voice", "设备"],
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
        title: msg("Storage, Diagnostics & About"),
        subtitle: msg("Database path, cache size, and local logs"),
        legacyTitle: msg("Storage & Diagnostics"),
        keywords: [
          "diagnostics",
          "storage",
          "sqlite",
          "cache",
          "logs",
          "version",
          "updates",
          "licenses",
          "诊断",
          "存储",
          "版本",
          "更新",
          "许可证",
        ],
      },
      {
        id: "backup",
        title: msg("Backup & Restore"),
        subtitle: msg("Export and verify backups, and prepare offline restore"),
        keywords: ["backup", "archive", "restore", "备份", "归档", "恢复"],
      },
    ],
  },
] as const;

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
  file: [
    msg("Files Explorer & Editor"),
    msg("Browse repository files, inspect code, and edit workspace documents."),
    "code-files",
    "files",
  ],
  diff: [
    msg("Diff Inspector"),
    msg("Review uncommitted changes, branch diffs, and line-by-line patches."),
    "code-files",
    "diff",
  ],
  git: [
    msg("Git Workbench"),
    msg(
      "Stage hunks and files, commit, amend, switch branches, cherry-pick, and manage worktrees.",
    ),
    "source-control",
    "git",
  ],
  pr: [
    msg("Pull Requests"),
    msg("Inspect project PRs, CI checks, review threads, and diffs."),
    "source-control",
    "pr",
  ],
  issue: [
    msg("Issues"),
    msg("Browse project issue trackers, view threads, comment, and update status."),
    "source-control",
    "issue",
  ],
  terminal: [
    msg("Integrated Terminal"),
    msg("Interactive host shell scoped to the active project."),
    "runtime",
    "terminal",
  ],
  preview: [
    msg("Browser Preview"),
    msg("Live interactive dev-server and web preview inside the workspace."),
    "runtime",
    "browser",
  ],
  workflow: [
    msg("Workflows"),
    msg(
      "Turn this on to create a workflow file when the host folder is empty, start an authorized run, and answer a waiting question with an optional reason. The plugin stays unloaded until you enable it.",
    ),
    "workflow",
    "workflow",
  ],
  artifact: [
    msg("Artifacts"),
    msg("Open a produced artifact from its source identity."),
    "code-files",
    "files",
  ],
  observation: [
    msg("Observations"),
    msg("See a subscription’s status and recent event titles. Connector history comes later."),
    "runtime",
    "search",
  ],
  device: [
    msg("Mobile Devices"),
    msg("Discover devices on configured hosts and open interactive sessions."),
    "runtime",
    "device",
  ],
};
