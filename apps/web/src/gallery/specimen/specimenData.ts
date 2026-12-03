import type { RefObject } from "react";
import type { useSpecimenDirectory } from "./conversation/useSpecimenDirectory";
import type { useConversationActivity } from "./conversation/useConversationActivity";
import type { useWorkbenchGit } from "./workbench/useWorkbenchGit";
import type { ExodusThemeId } from "~/ui/theme";
import { type NeighborAvatarEntry } from "~/assets/avatars/avatarCatalog";
import type { SpecimenModelStore } from "./composer/modelCatalog";

import type { SpaceStore, SpaceStoreSnapshot } from "~/space/spaceStore";
import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import type { useSpecimenSettings } from "./settings/useSpecimenSettings";

import type { Bilingual, SpecimenLocale } from "./i18n/localizedCopy";
export type SpecimenSceneId =
  | "study-chat"
  | "onboarding"
  | "empty-option-c"
  | "companion-card"
  | "precision-workbench"
  | "settings"
  | "neighbor-bench";

export type SpecimenFrame = "full" | "wide" | "narrow";

/** What every scene reads from the studio: language, theme and the two demo toggles. */
export interface SpecimenContext {
  readonly conversationProject: SpecimenContext["fixtures"]["projects"][number] | null;
  readonly companionAnchorRef: RefObject<HTMLButtonElement | null>;
  readonly directory: ReturnType<typeof useSpecimenDirectory>;
  readonly activity: ReturnType<typeof useConversationActivity>;
  readonly git: ReturnType<typeof useWorkbenchGit>;
  readonly selectConversation: (id: string) => void;
  readonly openWorker: (id: string) => void;
  readonly openCopy: (id: string, tab: "git" | "diff") => void;
  readonly draftKey: string;
  readonly scene: SpecimenSceneId;
  readonly locale: SpecimenLocale;
  readonly onLocaleChange: (locale: SpecimenLocale) => void;
  readonly onSceneChange: (scene: SpecimenSceneId) => void;
  readonly appearance: "light" | "dark";
  readonly theme: ExodusThemeId;
  readonly onThemeChange: (theme: ExodusThemeId) => void;
  readonly pendingCount: number;
  readonly queuePaused: boolean;
  readonly onQueuePausedChange: (paused: boolean) => void;
  readonly models: SpecimenModelStore;
  readonly onEffortDisplayChange: (mode: SpecimenModelStore["effortDisplay"]) => void;
  readonly initialSettingsSection: SettingsSectionId;
  readonly spaceStore: SpaceStore;
  readonly spaceSnapshot: SpaceStoreSnapshot;
  readonly slot: RightDockSlot;
  readonly setSlot: (slot: RightDockSlot) => void;
  readonly toggleInbox: () => void;
  readonly drafts: Readonly<Record<string, string>>;
  readonly setDraft: (recipient: string, text: string) => void;
  readonly fixtures: ReturnType<typeof useSpecimenSettings>;
  readonly onOpenSettingsSection: (sectionId: SettingsSectionId) => void;
}

export const SPECIMEN_SCENES: readonly {
  readonly id: SpecimenSceneId;
  readonly name: Bilingual;
}[] = [
  { id: "study-chat", name: { zh: "日常书房对话", en: "Study chat" } },
  { id: "onboarding", name: { zh: "初见引导", en: "Onboarding" } },
  { id: "empty-option-c", name: { zh: "空态 · 方案 C", en: "First meeting" } },
  { id: "companion-card", name: { zh: "伴侣小卡", en: "Companion card" } },
  { id: "precision-workbench", name: { zh: "精密工作台", en: "Workbench" } },
  { id: "settings", name: { zh: "设置", en: "Settings" } },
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
  attach: { zh: "添加附件", en: "Attach" },
  dictate: { zh: "听写", en: "Dictate" },
  send: { zh: "发送", en: "Send" },
  queueStopped: { zh: "已停止 · 2 条排队已暂停", en: "Stopped · 2 queued messages paused" },
  queueResume: { zh: "继续", en: "Resume" },
  queueClear: { zh: "清空", en: "Clear" },
  you: { zh: "你", en: "You" },
  backToLatest: { zh: "回到最新", en: "Back to latest" },
  emptyGreeting: { zh: "下午好，我是 {name}。", en: "Good afternoon, I'm {name}." },
  emptySubtitle: {
    zh: "想聊点什么？日常、读书或项目都可以。",
    en: "What's on your mind? Daily life, books or a project.",
  },
  meetNeighbor: { zh: "换一位邻居", en: "Meet another neighbor" },
  companionCard: { zh: "伴侣小卡", en: "Companion card" },
  openWorkbench: { zh: "打开工作台", en: "Open workbench" },
  closeWorkbench: { zh: "收起工作台", en: "Close workbench" },
  resourcePanel: { zh: "资源区", en: "Resources" },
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

/** Invoked model slugs for Specimen background Workers so each Worker badge renders its real vendor mark. */
export const SPECIMEN_WORKER_MODELS: Readonly<Record<string, string>> = {
  sort: "anthropic/claude-sonnet-5-5",
  notes: "openai/gpt-6.2-astra",
  collect: "google/gemini-4-neon",
};
