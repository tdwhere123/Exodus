import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { Check, Globe, MagnifyingGlass, UserCircle, X } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";
import { EXODUS_THEME_IDS, resolveExodusThemeAttributes } from "~/ui/theme";

import { EffortBars } from "./composer/ProviderMarks";
import { SpecimenShell } from "./SpecimenShell";
import { COPY, pick, type SpecimenContext, THEME_NAMES } from "./specimenData";
import { SETTINGS_NAV_GROUPS, type SettingsSectionId } from "./settings/settingsData";
import { SettingsModelsSection } from "./settings/SettingsModelsSection";
import { SettingsSecondaryOutlet } from "./settings/SettingsSecondarySections";

const SECTION_TRANSITION = { duration: 0.16, ease: [0.22, 0.61, 0.36, 1] } as const;
const NAV_SPRING = { type: "spring", duration: 0.22, bounce: 0 } as const;

function resolveValidSection(candidate?: string): SettingsSectionId {
  for (const group of SETTINGS_NAV_GROUPS) {
    for (const item of group.items) {
      if (item.id === candidate) return item.id;
    }
  }
  return "general";
}

function GeneralSection({ context }: { readonly context: SpecimenContext }) {
  const { locale, models } = context;
  const [readingSerif, setReadingSerif] = useState(true);
  const [quietBranchRail, setQuietBranchRail] = useState(true);

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "通用", en: "General" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "界面语言、书房主题与阅读细节。浅色提供 Ember（默认）/ Grove / Ocean 三款，暗黑统一为纯黑松绿，不支持第三方主题导入。",
              en: "Language, study themes, and reading defaults. Light offers Ember (default), Grove, and Ocean; dark uses one pure-black Sage theme with no third-party theme imports.",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              <Globe aria-hidden size={14} />
              {pick({ zh: "界面语言", en: "Interface language" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "立即切换全站文案、菜单与日期格式。",
                  en: "Switch all interface copy and date formats immediately.",
                },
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
              {pick({ zh: "输入框推理强度显示", en: "Composer effort indicator" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "选择在模型名称旁显示阶梯条形图或中文/英文文字标签。",
                  en: "Show rising bars or a text label beside the model name in the composer.",
                },
                locale,
              )}
            </div>
          </div>
          <div data-sp="segmented">
            <button
              type="button"
              aria-pressed={models.effortDisplay === "bars"}
              onClick={() => models.onEffortDisplayChange("bars")}
            >
              <EffortBars count={3} filled={2} height={12} />
              <span>{pick({ zh: "条形图", en: "Bars" }, locale)}</span>
            </button>
            <button
              type="button"
              aria-pressed={models.effortDisplay === "label"}
              onClick={() => models.onEffortDisplayChange("label")}
            >
              {pick({ zh: "文字", en: "Label" }, locale)}
            </button>
          </div>
        </div>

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

function AboutMeSection({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const [displayName, setDisplayName] = useState("tdwhere");
  const [bio, setBio] = useState(
    locale === "zh"
      ? "喜欢简洁、克制的工具与清晰的书面表达。讨论代码时偏好直接给出权衡与最小改动；日常聊天不需要过多客套。"
      : "Prefers calm, focused tools and concise writing. Give direct trade-offs in code discussions; keep daily chats relaxed.",
  );
  const [savedNotice, setSavedNotice] = useState(false);
  const initial = (displayName.trim()[0] ?? "E").toUpperCase();

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "关于我", en: "About me" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "填写你的称呼与沟通偏好，所有 Bot 在对话时都可读取这份资料，仅保存在本机 SQLite（与「开源许可」完全独立）。",
              en: "Your name and communication notes are readable by all Bots and stored only in local SQLite (separate from Open source licenses).",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="settings-card">
        <div data-sp="profile-hero">
          <span data-sp="profile-monogram" aria-hidden>
            {initial}
          </span>
          <div data-sp="profile-hero-info">
            <div data-sp="settings-row-title">{displayName.trim() || "tdwhere"}</div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "默认使用姓名首字圆形字标；聊天流中你的消息不重复贴头像。",
                  en: "Defaults to an initial monogram; your chat messages stay clean without repeating avatars.",
                },
                locale,
              )}
            </div>
          </div>
          <Button size="xs" variant="outline">
            <UserCircle aria-hidden size={14} />
            {pick({ zh: "上传自定义头像", en: "Upload avatar" }, locale)}
          </Button>
        </div>

        <div data-sp="profile-fields">
          <label data-sp="pi-field">
            <span>{pick({ zh: "称呼", en: "Display name" }, locale)}</span>
            <input
              type="text"
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
                setSavedNotice(false);
              }}
            />
          </label>
          <label data-sp="pi-field">
            <span>
              {pick(
                {
                  zh: "个人简介与沟通习惯（所有 Bot 可读）",
                  en: "Bio & communication preferences (readable by all Bots)",
                },
                locale,
              )}
            </span>
            <textarea
              rows={4}
              value={bio}
              onChange={(event) => {
                setBio(event.target.value);
                setSavedNotice(false);
              }}
            />
          </label>
          <div data-sp="profile-save-bar">
            <span data-sp="card-meta">
              {pick(
                savedNotice
                  ? { zh: "已写入本地个人资料", en: "Saved to local profile" }
                  : {
                      zh: "外部账号头像同步已预留扩展位",
                      en: "External account avatar sync reserved",
                    },
                locale,
              )}
            </span>
            <Button size="xs" variant="outline" onClick={() => setSavedNotice(true)}>
              {pick({ zh: "保存资料", en: "Save profile" }, locale)}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function SettingsContent({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const [section, setSection] = useState<SettingsSectionId>(() =>
    resolveValidSection(context.initialSettingsSection),
  );
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();

  const filteredGroups = SETTINGS_NAV_GROUPS.map((group) => ({
    ...group,
    items: query
      ? group.items.filter(
          (item) =>
            item.title.zh.toLowerCase().includes(query) ||
            item.title.en.toLowerCase().includes(query) ||
            item.keywords.includes(query),
        )
      : group.items,
  })).filter((group) => group.items.length > 0);

  return (
    <div data-sp="settings-page" data-testid="specimen-settings-page">
      <nav data-sp="settings-page-nav" aria-label={pick(COPY.settings, locale)}>
        <div data-sp="settings-nav-top">
          <div data-sp="settings-page-title">{pick(COPY.settings, locale)}</div>
          <button
            type="button"
            data-sp="icon-btn"
            aria-label={pick(COPY.closeSettings, locale)}
            onClick={() => context.onSceneChange("study-chat")}
          >
            <X aria-hidden size={14} />
          </button>
        </div>
        <div data-sp="settings-search-wrap">
          <MagnifyingGlass aria-hidden size={13} />
          <input
            type="text"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={pick({ zh: "搜索设置…", en: "Search settings…" }, locale)}
            aria-label={pick({ zh: "搜索设置", en: "Search settings" }, locale)}
          />
          {search ? (
            <button
              type="button"
              data-sp="settings-search-clear"
              aria-label={pick({ zh: "清空搜索", en: "Clear search" }, locale)}
              onClick={() => setSearch("")}
            >
              <X aria-hidden size={11} />
            </button>
          ) : null}
        </div>
        <div data-sp="settings-nav-scroll">
          {filteredGroups.map((group) => (
            <div key={group.id} data-sp="settings-nav-group">
              <div data-sp="settings-nav-heading">{pick(group.heading, locale)}</div>
              {group.items.map(({ id, icon: SectionIcon, title }) => {
                const active = section === id;
                return (
                  <button
                    key={id}
                    type="button"
                    data-sp="settings-nav-btn"
                    data-testid={`specimen-settings-nav-${id}`}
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
                    <span>{pick(title, locale)}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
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
            {section === "general" ? <GeneralSection context={context} /> : null}
            {section === "about-me" ? <AboutMeSection context={context} /> : null}
            {section === "models" ? (
              <SettingsModelsSection models={context.models} locale={locale} />
            ) : null}
            {section !== "general" && section !== "about-me" && section !== "models" ? (
              <SettingsSecondaryOutlet section={section} locale={locale} />
            ) : null}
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
