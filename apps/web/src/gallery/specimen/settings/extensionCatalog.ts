import type { Bilingual } from "../i18n/localizedCopy";

export type ExtensionKind = "plugin" | "skill" | "mcp";
export interface Extension {
  id: string;
  kind: ExtensionKind;
  name: Bilingual;
  description: Bilingual;
  example: Bilingual;
  source: string;
  option: Bilingual;
  choices?: readonly Bilingual[];
  endpoint?: string;
}

const services = [
  [
    "gmail",
    "Gmail",
    "查找邮件，整理往来要点",
    "Find mail and summarize threads",
    "找出出版社最近一封来信，列出要确认的事。",
    "List requests in the publisher’s latest email.",
  ],
  [
    "drive",
    "Google Drive",
    "在云端硬盘中查找文件",
    "Find files in your Drive",
    "找到最近修改的书稿。",
    "Find the most recently edited manuscript.",
  ],
  [
    "calendar",
    "Google Calendar",
    "查看日程，寻找空闲时间",
    "Review events and find free time",
    "明天下午哪一小时适合开会？",
    "When am I free tomorrow afternoon?",
  ],
  [
    "docs",
    "Google Docs",
    "查阅文档，提取重点",
    "Read documents and extract key points",
    "把这份访谈整理成提纲。",
    "Outline this interview.",
  ],
  [
    "sheets",
    "Google Sheets",
    "分析表格和汇总数据",
    "Analyze and summarize spreadsheets",
    "按月份汇总这张表里的支出。",
    "Summarize these expenses by month.",
  ],
] as const;

export const extensionCatalog: readonly Extension[] = [
  ...services.map(([id, name, zh, en, exampleZh, exampleEn]): Extension => ({
    id,
    kind: "plugin",
    name: { zh: name, en: name },
    description: { zh, en },
    example: { zh: exampleZh, en: exampleEn },
    source: "Google Workspace",
    option: { zh: "回答格式", en: "Response format" },
    choices: [
      { zh: "附来源链接", en: "Include links" },
      { zh: "仅摘要", en: "Summary only" },
    ],
  })),
  {
    id: "clippings",
    kind: "plugin",
    source: "Exodus · 1.2",
    name: { zh: "网页摘录", en: "Web clipper" },
    description: {
      zh: "把选中的段落和出处一起放进笔记。",
      en: "Save a passage with its source in your notes.",
    },
    example: {
      zh: "把这段话存到《阅读摘记》，保留原文链接。",
      en: "Save this passage to Reading Notes with the original link.",
    },
    option: { zh: "保存内容", en: "Include" },
    choices: [
      { zh: "摘录与链接", en: "Passage and link" },
      { zh: "仅链接", en: "Link only" },
    ],
  },
  {
    id: "paper",
    kind: "plugin",
    source: "Exodus · 1.0",
    name: { zh: "论文书架", en: "Paper shelf" },
    description: {
      zh: "按标题、作者和年份整理已选的论文。",
      en: "Organize selected papers by title, author and year.",
    },
    example: {
      zh: "把这三篇论文的引用放在文末，按作者排序。",
      en: "Add these three references at the end, sorted by author.",
    },
    option: { zh: "引用格式", en: "Citation style" },
    choices: [
      { zh: "GB/T 7714", en: "GB/T 7714" },
      { zh: "APA", en: "APA" },
    ],
  },
  {
    id: "reading",
    kind: "skill",
    source: "reading/SKILL.md",
    name: { zh: "阅读批注", en: "Reading notes" },
    description: {
      zh: "区分原文与感想，按主题归纳书摘。",
      en: "Group excerpts by topic and separate quotes from comments.",
    },
    example: {
      zh: "把这周的书摘分成几个主题，原文单独列一栏。",
      en: "Group this week’s highlights by topic and keep the quotes separate.",
    },
    option: { zh: "归纳方式", en: "Group by" },
    choices: [
      { zh: "按主题", en: "Topic" },
      { zh: "按章节", en: "Chapter" },
    ],
  },
  {
    id: "review",
    kind: "skill",
    source: ".agents/skills/review/SKILL.md",
    name: { zh: "变更审阅", en: "Change review" },
    description: {
      zh: "审阅项目中的改动，指出可能受影响的行为。",
      en: "Review changes in a project and explain their impact.",
    },
    example: {
      zh: "这次修改会影响原来的快捷键吗？",
      en: "Will this change affect existing shortcuts?",
    },
    option: { zh: "报告内容", en: "Report" },
    choices: [
      { zh: "仅问题", en: "Issues only" },
      { zh: "问题与建议", en: "Issues and suggestions" },
    ],
  },
  {
    id: "weekly",
    kind: "skill",
    source: "weekly/SKILL.md",
    name: { zh: "每周回顾", en: "Weekly review" },
    description: {
      zh: "从选定的笔记里提取进展、疑问和下一步。",
      en: "Turn selected notes into progress, open questions and next steps.",
    },
    example: {
      zh: "用三句话总结本周进展，最后列出还没解决的问题。",
      en: "Summarize my week in three sentences and list open questions.",
    },
    option: { zh: "篇幅", en: "Length" },
    choices: [
      { zh: "简短", en: "Brief" },
      { zh: "详细", en: "Detailed" },
    ],
  },
  {
    id: "library",
    kind: "mcp",
    source: "HTTP · MCP",
    name: { zh: "本地资料库", en: "Local library" },
    description: {
      zh: "按需检索资料库中已有的书目和摘要。",
      en: "Look up titles and abstracts in a local library on demand.",
    },
    example: {
      zh: "资料库里有哪些关于城市散步的书？",
      en: "Which books in the library discuss urban walks?",
    },
    option: { zh: "服务地址", en: "Server URL" },
    endpoint: "http://localhost:8080/mcp",
  },
  {
    id: "handbook",
    kind: "mcp",
    source: "HTTPS · MCP",
    name: { zh: "团队手册", en: "Team handbook" },
    description: {
      zh: "在对话中按需查阅团队文档。",
      en: "Search team documentation during a conversation.",
    },
    example: {
      zh: "帮我找一下手册里的发布检查清单。",
      en: "Find the release checklist in our handbook.",
    },
    option: { zh: "服务地址", en: "Server URL" },
    endpoint: "https://docs.example.com/mcp",
  },
];

export type Installations = Record<string, string>;
export const initialInstallations: Installations = { clippings: "0", reading: "0", review: "0" };
