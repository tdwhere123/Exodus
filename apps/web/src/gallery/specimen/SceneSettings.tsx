import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import {
  BookOpen,
  Check,
  Code,
  Cpu,
  Globe,
  House,
  type Icon,
  Layout,
  ShieldCheck,
  SlidersHorizontal,
  UserCircle,
} from "~/ui/icons";
import { Switch } from "~/ui/primitives/switch";
import { EXODUS_THEME_IDS, resolveExodusThemeAttributes } from "~/ui/theme";

import { SpecimenShell } from "./SpecimenShell";
import { type Bilingual, COPY, pick, type SpecimenContext, THEME_NAMES } from "./specimenData";

type SettingsSectionId = "appearance" | "profile" | "models" | "spaces" | "shortcuts";

const SECTION_TRANSITION = { duration: 0.16, ease: [0.22, 0.61, 0.36, 1] } as const;
const NAV_SPRING = { type: "spring", duration: 0.22, bounce: 0 } as const;

const SECTIONS: readonly {
  readonly id: SettingsSectionId;
  readonly icon: Icon;
  readonly label: Bilingual;
}[] = [
  { id: "appearance", icon: SlidersHorizontal, label: { zh: "外观与阅读", en: "Appearance" } },
  { id: "profile", icon: UserCircle, label: { zh: "关于我", en: "About me" } },
  { id: "models", icon: Cpu, label: { zh: "模型与提供商", en: "Models & providers" } },
  { id: "spaces", icon: Layout, label: { zh: "空间与工作台", en: "Spaces & layout" } },
  { id: "shortcuts", icon: ShieldCheck, label: { zh: "快捷键与本地数据", en: "Shortcuts & data" } },
];

const PROVIDERS: readonly {
  readonly name: string;
  readonly model: string;
  readonly detail: Bilingual;
  readonly connected: boolean;
}[] = [
  {
    name: "Anthropic",
    model: "claude-sonnet-4-5",
    detail: { zh: "Pi 运行时直连 · 均衡推理", en: "Pi runtime direct · balanced" },
    connected: true,
  },
  {
    name: "OpenAI",
    model: "gpt-5.4",
    detail: { zh: "已配置密钥 · 代码与审阅", en: "API key configured · code & review" },
    connected: true,
  },
  {
    name: "Google Gemini",
    model: "gemini-2.5-pro",
    detail: { zh: "已连接 · 长文档阅读", en: "Connected · long document reading" },
    connected: true,
  },
  {
    name: "Local Ollama",
    model: "qwen3:14b",
    detail: { zh: "未检测到本地端口 11434", en: "Local port 11434 not detected" },
    connected: false,
  },
];

const SHORTCUTS: readonly { readonly keys: string; readonly label: Bilingual }[] = [
  { keys: "⌘ K", label: { zh: "全局命令与跳转", en: "Command palette & jump" } },
  { keys: "⌘ F", label: { zh: "会话内搜索", en: "Find in conversation" } },
  { keys: "⌘ \\", label: { zh: "收起或展开通讯录槽", en: "Toggle navigation rail" } },
  { keys: "⌘ .", label: { zh: "打开或收起右侧工作台", en: "Toggle right resource panel" } },
  { keys: "Esc", label: { zh: "退出专注模式或关闭浮卡", en: "Close focus mode or overlay" } },
];

function AppearanceSection({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const [readingSerif, setReadingSerif] = useState(true);
  const [quietBranchRail, setQuietBranchRail] = useState(true);
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "外观与主题", en: "Appearance & theme" }, locale)}</h2>
        <p>{pick(COPY.appearanceHint, locale)}</p>
      </div>
      <div data-sp="theme-swatches">
        {EXODUS_THEME_IDS.map((themeId) => {
          const active = context.theme === themeId;
          return (
            <button
              key={themeId}
              type="button"
              aria-pressed={active}
              data-sp="theme-swatch"
              onClick={() => context.onThemeChange(themeId)}
            >
              <span {...resolveExodusThemeAttributes(themeId)} data-sp="theme-swatch-art">
                <span data-part="rail" />
                <span data-part="canvas">
                  <span data-part="line" />
                  <span data-part="line" />
                  <span data-part="accent" />
                </span>
              </span>
              <span data-sp="theme-swatch-foot">
                <span data-sp="theme-swatch-name">{pick(THEME_NAMES[themeId], locale)}</span>
                {active ? <Check aria-hidden size={13} weight="bold" /> : null}
              </span>
            </button>
          );
        })}
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "长文与引言启用霞鹜文楷", en: "Use LXGW WenKai for quotes" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "本地离线字体切片，仅作用于引用块与长文阅读，不改变界面控件。",
                  en: "Offline local font slices applied only to quotes and long-form reading.",
                },
                locale,
              )}
            </div>
          </div>
          <Switch checked={readingSerif} onCheckedChange={setReadingSerif} />
        </div>
        <blockquote data-sp="settings-quote" data-reading-font={readingSerif || undefined}>
          {pick(
            {
              zh: "“读书不必赶进度，给纸面和自己留一点呼吸的空白。”",
              en: "“No need to rush a book. Leave quiet breathing room on the page.”",
            },
            locale,
          )}
        </blockquote>
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "智能分支轨道静息自动隐退", en: "Auto-dim branch rail at rest" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "指针移开时收为极淡书签线，悬停后展开分叉曲线与毛玻璃预览卡。",
                  en: "Stays whisper-quiet while reading and blooms with previews on hover.",
                },
                locale,
              )}
            </div>
          </div>
          <Switch checked={quietBranchRail} onCheckedChange={setQuietBranchRail} />
        </div>
      </div>
    </div>
  );
}

function ProfileSection({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "关于我", en: "About me" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "仅存本地。聊天流中你的消息保持干净轻气泡，不重复贴头像。",
              en: "Stored locally. Your messages stay clean bubbles without repeating avatars.",
            },
            locale,
          )}
        </p>
      </div>
      <div data-sp="settings-card">
        <div data-sp="profile-hero">
          <span data-sp="profile-monogram" aria-hidden>
            T
          </span>
          <div>
            <div data-sp="settings-row-title">tdwhere</div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "单人本地工作区 · 默认首字字标",
                  en: "Personal local workspace · initial monogram",
                },
                locale,
              )}
            </div>
          </div>
        </div>
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              <Globe aria-hidden size={14} />
              {pick({ zh: "界面语言", en: "Interface language" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                { zh: "立即切换全站文案与日期格式。", en: "Switch interface copy immediately." },
                locale,
              )}
            </div>
          </div>
          <div data-sp="segmented">
            <button
              type="button"
              aria-pressed={locale === "zh"}
              onClick={() => context.onLocaleChange("zh")}
            >
              {pick({ zh: "简体中文", en: "简体中文" }, locale)}
            </button>
            <button
              type="button"
              aria-pressed={locale === "en"}
              onClick={() => context.onLocaleChange("en")}
            >
              {pick({ zh: "English", en: "English" }, locale)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ModelsSection({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const [effort, setEffort] = useState<"low" | "balanced" | "high">("balanced");
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "模型与提供商", en: "Models & providers" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "由 Pi 运行时统一托管；每位邻居也可在伴侣卡中覆盖默认模型。",
              en: "Managed through the Pi runtime; each neighbor can override its default model.",
            },
            locale,
          )}
        </p>
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "默认推理强度", en: "Default reasoning effort" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                { zh: "用于新创建的邻居与快速对话。", en: "Used for newly created neighbors." },
                locale,
              )}
            </div>
          </div>
          <div data-sp="segmented">
            {(
              [
                ["low", { zh: "轻快", en: "Fast" }],
                ["balanced", { zh: "均衡", en: "Balanced" }],
                ["high", { zh: "深入", en: "Deep" }],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={effort === id}
                onClick={() => setEffort(id)}
              >
                {pick(label, locale)}
              </button>
            ))}
          </div>
        </div>
        {PROVIDERS.map((provider) => (
          <div key={provider.name} data-sp="settings-row">
            <div>
              <div data-sp="settings-row-title">
                {provider.name}
                <code data-sp="settings-code">{provider.model}</code>
              </div>
              <div data-sp="settings-row-desc">{pick(provider.detail, locale)}</div>
            </div>
            <span data-sp="settings-status" data-connected={provider.connected || undefined}>
              <span aria-hidden data-part="dot" />
              {pick(
                provider.connected
                  ? { zh: "已就绪", en: "Ready" }
                  : { zh: "未连接", en: "Offline" },
                locale,
              )}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function SpacesSection({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const [autoCollapse, setAutoCollapse] = useState(true);
  const spaces: readonly {
    readonly icon: Icon;
    readonly name: Bilingual;
    readonly desc: Bilingual;
  }[] = [
    {
      icon: House,
      name: COPY.defaultSpace,
      desc: { zh: "日常书房 · 零编程右栏 · 优先安静阅读", en: "Daily study · zero coding chrome" },
    },
    {
      icon: BookOpen,
      name: COPY.writingSpace,
      desc: {
        zh: "长文与读书笔记 · 默认打开 Markdown 预览",
        en: "Long-form notes · Markdown preview default",
      },
    },
    {
      icon: Code,
      name: COPY.projectSpace,
      desc: {
        zh: "精密工作台 · 固定 Diff 与 Git 提交轨道",
        en: "Precision workbench · pinned Diff & Git graph",
      },
    },
  ];
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "空间与工作台", en: "Spaces & layout" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "每个空间记住自己的面板比例与常驻页签，切换空间零重挂、不唤醒模型。",
              en: "Each space remembers its panel layout and switches without waking models.",
            },
            locale,
          )}
        </p>
      </div>
      <div data-sp="settings-card">
        {spaces.map(({ icon: SpaceIcon, name, desc }) => (
          <div key={name.en} data-sp="settings-row">
            <div data-sp="settings-space-item">
              <SpaceIcon aria-hidden size={16} weight="duotone" />
              <div>
                <div data-sp="settings-row-title">{pick(name, locale)}</div>
                <div data-sp="settings-row-desc">{pick(desc, locale)}</div>
              </div>
            </div>
          </div>
        ))}
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick(
                { zh: "无项目会话自动收起右栏", en: "Auto-hide right panel outside projects" },
                locale,
              )}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                { zh: "保持日常聊天区完整居中留白。", en: "Keeps daily chats quiet and centered." },
                locale,
              )}
            </div>
          </div>
          <Switch checked={autoCollapse} onCheckedChange={setAutoCollapse} />
        </div>
      </div>
    </div>
  );
}

function ShortcutsSection({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "快捷键与本地数据", en: "Shortcuts & local data" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "所有对话、人格与空间状态保存在本地 SQLite，不上传云端。",
              en: "All conversations, personas, and spaces live in local SQLite.",
            },
            locale,
          )}
        </p>
      </div>
      <div data-sp="settings-card">
        {SHORTCUTS.map((item) => (
          <div key={item.keys} data-sp="settings-row">
            <span data-sp="settings-row-title">{pick(item.label, locale)}</span>
            <kbd data-sp="settings-kbd">{item.keys}</kbd>
          </div>
        ))}
      </div>
    </div>
  );
}

function SettingsContent({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const [section, setSection] = useState<SettingsSectionId>("appearance");
  return (
    <div data-sp="settings-page" data-testid="specimen-settings-page">
      <nav data-sp="settings-page-nav" aria-label={pick(COPY.settings, locale)}>
        <div data-sp="settings-page-title">{pick(COPY.settings, locale)}</div>
        {SECTIONS.map(({ id, icon: SectionIcon, label }) => {
          const active = section === id;
          return (
            <button
              key={id}
              type="button"
              data-sp="settings-nav-btn"
              aria-current={active ? "page" : undefined}
              onClick={() => setSection(id)}
            >
              {active ? (
                <motion.span
                  layoutId="specimen-settings-nav-pill"
                  data-sp="settings-nav-pill"
                  transition={NAV_SPRING}
                />
              ) : null}
              <SectionIcon aria-hidden size={15} weight={active ? "duotone" : "regular"} />
              <span>{pick(label, locale)}</span>
            </button>
          );
        })}
      </nav>
      <div data-sp="settings-page-body">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={section}
            initial={{ opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -3 }}
            transition={SECTION_TRANSITION}
          >
            {section === "appearance" ? <AppearanceSection context={context} /> : null}
            {section === "profile" ? <ProfileSection context={context} /> : null}
            {section === "models" ? <ModelsSection context={context} /> : null}
            {section === "spaces" ? <SpacesSection context={context} /> : null}
            {section === "shortcuts" ? <ShortcutsSection context={context} /> : null}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

export function SceneSettings({ context }: { readonly context: SpecimenContext }) {
  const [contactId, setContactId] = useState<NeighborAvatarId>("mira");
  return (
    <SpecimenShell
      context={context}
      contactId={contactId}
      onContactChange={(id) => {
        setContactId(id);
        context.onSceneChange("study-chat");
      }}
    >
      <SettingsContent context={context} />
    </SpecimenShell>
  );
}
