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
        keywords: ["profile", "persona", "about me", "bio", "个人中心", "关于我"],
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
        title: msg("Host, Voice & Shortcuts"),
        subtitle: msg("Connected devices, pairing, and voice input"),
        legacyTitle: msg("Host & Clients"),
        keywords: [
          "devices",
          "host",
          "paired",
          "speech",
          "voice",
          "keyboard shortcuts",
          "设备",
          "快捷键",
        ],
      },
      {
        id: "diagnostics",
        title: msg("Storage, Diagnostics & About"),
        subtitle: msg("Database path, cache size, and local logs"),
        legacyTitle: msg("Storage & Diagnostics"),
        keywords: ["diagnostics", "storage", "sqlite", "cache", "logs", "诊断", "存储"],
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
