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
        rows: [
          {
            id: "send-shortcut",
            title: msg("Send shortcut"),
            keywords: ["enter", "send shortcut", "发送快捷键", "回车", "发送方式"],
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
        rows: [
          {
            id: "model-providers",
            title: msg("Model connections"),
            keywords: [
              "providers",
              "api key",
              "oauth",
              "provider login",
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
        title: msg("Models & Pi Runtime"),
        subtitle: msg("Providers, default model, and reasoning effort"),
        keywords: ["models", "pi", "provider", "runtime", "reasoning", "模型"],
      },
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
        rows: [
          {
            id: "view-catalog",
            title: msg("Views in all spaces"),
            keywords: [
              "git",
              "pr",
              "diff",
              "terminal",
              "browser preview",
              "workflows",
              "view plugins",
              "capabilities",
              "工作台",
              "预览",
              "终端",
              "工作流",
              "视图开关",
              "插件市场",
              "视图目录",
              "能力目录",
            ],
          },
        ],
        title: msg("Spaces & Views"),
        subtitle: msg("Manage saved spaces and optional workspace views"),
        legacyTitle: msg("Spaces & Plugins"),
        keywords: [
          "spaces",
          "views",
          "panels",
          "capabilities",
          "plugins",
          "built-in",
          "bundled",
          "空间",
          "视图",
          "插件",
          "内置",
          "能力",
          "主机能力",
        ],
      },
    ],
  },
  {
    id: "connections-automation",
    title: msg("Connections & Automation"),
    sections: [
      {
        id: "observation",
        rows: [
          {
            id: "external-mcp",
            title: msg("External MCP services"),
            keywords: [
              "MCP",
              "tool permissions",
              "service discovery",
              "MCP 服务",
              "工具权限",
              "外部工具",
              "连接器",
              "工具发现",
              "授权",
            ],
          },
        ],
        title: msg("Environment monitoring"),
        subtitle: msg("Read-only accounts, sources and subscriptions"),
        keywords: [
          "monitoring",
          "subscriptions",
          "external accounts",
          "Gmail",
          "IMAP",
          "CalDAV",
          "Google Calendar",
          "webhook",
          "环境监听",
          "外部账号连接",
          "授权邮箱",
          "邮件",
          "邮箱",
          "日历",
          "订阅",
          "外部账号",
          "外部账户",
        ],
      },
      {
        id: "automations",
        title: msg("Automations"),
        subtitle: msg("Scheduled rules and actions triggered by subscriptions"),
        keywords: ["automations", "rules", "subscriptions", "schedule", "自动化"],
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
        keywords: [
          "devices",
          "host",
          "paired",
          "speech",
          "voice",
          "设备",
          "语音",
          "配对",
          "后台",
          "WSL",
          "主机",
        ],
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
    msg("Open a generated file from the message that produced it."),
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
