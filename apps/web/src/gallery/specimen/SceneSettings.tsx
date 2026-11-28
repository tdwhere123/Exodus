import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { Check, Globe, MagnifyingGlass, UserCircle, X } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";
import { EXODUS_THEME_IDS, resolveExodusThemeAttributes } from "~/ui/theme";

import { EffortDots } from "./composer/ProviderMarks";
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
  const [readingSerif, setReadingSerif] = useState(
    () =>
      !globalThis.document?.querySelector("[data-ex-specimen-root][data-reading-font-disabled]"),
  );
  const [quietBranchRail, setQuietBranchRail] = useState(
    () =>
      !globalThis.document?.querySelector("[data-ex-specimen-root][data-branch-rail-prominent]"),
  );
  const sectionRef = useRef<HTMLDivElement>(null);

  return (
    <div data-sp="settings-stack" ref={sectionRef}>
      <div data-sp="settings-head">
        <h2>{pick({ zh: "通用", en: "General" }, locale)}</h2>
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
                  zh: "切换界面文字与菜单，立即生效。",
                  en: "Changes interface labels and menus immediately.",
                },
                locale,
              )}
            </div>
          </div>
          <div data-sp="segmented" role="group" aria-label={pick(COPY.locale, locale)}>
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

      <section data-sp="settings-theme-section" aria-label={pick(COPY.theme, locale)}>
        <div data-sp="settings-section-label">
          <h3>{pick(COPY.theme, locale)}</h3>
          <p data-sp="settings-row-desc">
            {pick(
              {
                zh: "使用内置主题，不支持导入第三方主题。",
                en: "Choose a built-in theme. Third-party themes can’t be imported.",
              },
              locale,
            )}
          </p>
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
                  <span data-sp="theme-swatch-name">
                    {pick(THEME_NAMES[themeId], locale)}
                    {themeId === "ember" ? (
                      <span data-sp="theme-swatch-default">
                        {pick({ zh: "默认", en: "Default" }, locale)}
                      </span>
                    ) : null}
                  </span>
                  {active ? <Check aria-hidden size={13} weight="bold" /> : null}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "输入框推理强度显示", en: "Composer effort indicator" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "输入框和伴侣卡使用同一种样式。圆点数量随模型的推理档位变化。",
                  en: "Applies to the composer and companion card. The number of dots follows the model’s effort levels.",
                },
                locale,
              )}
            </div>
          </div>
          <div
            data-sp="segmented"
            role="group"
            aria-label={pick({ zh: "推理强度样式", en: "Effort display style" }, locale)}
          >
            <button
              type="button"
              aria-pressed={models.effortDisplay === "label"}
              onClick={() => models.onEffortDisplayChange("label")}
            >
              {pick({ zh: "英文标签", en: "English label" }, locale)}
            </button>
            <button
              type="button"
              aria-pressed={models.effortDisplay === "dots"}
              onClick={() => models.onEffortDisplayChange("dots")}
            >
              <span aria-hidden>
                <EffortDots count={4} filled={3} size="xs" />
              </span>
              {pick({ zh: "圆点", en: "Dots" }, locale)}
            </button>
          </div>
        </div>
        <div data-sp="settings-effort-preview" aria-hidden>
          {models.effortDisplay === "label" ? (
            <>
              <span>{pick({ zh: "Medium", en: "Medium" }, locale)}</span>
              <span>{pick({ zh: "Extra High", en: "Extra High" }, locale)}</span>
            </>
          ) : (
            <EffortDots count={4} filled={3} size="xs" />
          )}
        </div>

        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "霞鹜文楷阅读字体", en: "LXGW WenKai Lite reading font" }, locale)}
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
          <Switch
            checked={readingSerif}
            onCheckedChange={(checked) => {
              setReadingSerif(checked);
              sectionRef.current
                ?.closest("[data-ex-specimen-root]")
                ?.toggleAttribute("data-reading-font-disabled", !checked);
            }}
            aria-label={pick(
              { zh: "霞鹜文楷阅读字体", en: "LXGW WenKai Lite reading font" },
              locale,
            )}
          />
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
              {pick({ zh: "闲置时淡化分支轨道", en: "Dim the branch rail when idle" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "阅读时淡化分支标记。用鼠标悬停或键盘聚焦可查看预览。",
                  en: "Softens branch markers while you read. Hover or focus a marker to preview it.",
                },
                locale,
              )}
            </div>
          </div>
          <Switch
            checked={quietBranchRail}
            aria-label={pick(
              { zh: "闲置时淡化分支轨道", en: "Dim the branch rail when idle" },
              locale,
            )}
            onCheckedChange={(checked) => {
              setQuietBranchRail(checked);
              sectionRef.current
                ?.closest("[data-ex-specimen-root]")
                ?.toggleAttribute("data-branch-rail-prominent", !checked);
            }}
          />
        </div>
      </div>
    </div>
  );
}

const PROFILE_KEY = "exodus.specimen.profile";
const AVATAR_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

interface SpecimenProfile {
  readonly displayName: string;
  readonly bio: string;
  readonly avatar: string | null;
}

function readProfile(): SpecimenProfile {
  const empty = { displayName: "", bio: "", avatar: null };
  try {
    const stored = window.localStorage.getItem(PROFILE_KEY);
    if (!stored) return empty;
    const profile = JSON.parse(stored) as Partial<SpecimenProfile>;
    return {
      displayName: typeof profile.displayName === "string" ? profile.displayName : "",
      bio: typeof profile.bio === "string" ? profile.bio : "",
      avatar:
        typeof profile.avatar === "string" &&
        /^data:image\/(png|jpeg|webp);base64,/.test(profile.avatar)
          ? profile.avatar
          : null,
    };
  } catch {
    return empty;
  }
}

function AboutMeSection({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const [profile, setProfile] = useState(readProfile);
  const [notice, setNotice] = useState<"saved" | "avatar-error" | "save-error" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const readerRef = useRef<FileReader | null>(null);
  const name = profile.displayName.trim();
  const initial = (Array.from(name)[0] ?? pick({ zh: "我", en: "Y" }, locale)).toUpperCase();

  const updateProfile = (patch: Partial<SpecimenProfile>) => {
    setProfile((previous) => ({ ...previous, ...patch }));
    setNotice(null);
  };

  const uploadAvatar = (file: File) => {
    readerRef.current?.abort();
    if (!AVATAR_TYPES.has(file.type) || file.size > 1024 * 1024) {
      setNotice("avatar-error");
      return;
    }
    const reader = new FileReader();
    readerRef.current = reader;
    reader.onload = () => {
      if (typeof reader.result === "string") updateProfile({ avatar: reader.result });
    };
    reader.onerror = () => setNotice("avatar-error");
    reader.readAsDataURL(file);
  };

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "关于我", en: "About me" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "称呼和沟通偏好可选填，供所有 Bot 读取。样板中的资料保存在当前浏览器。",
              en: "Your name and communication preferences are optional and readable by all Bots. This specimen saves your preview profile in this browser.",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="settings-card">
        <div data-sp="profile-hero">
          <span data-sp="profile-monogram" aria-hidden>
            {profile.avatar ? <img src={profile.avatar} alt="" /> : initial}
          </span>
          <div data-sp="profile-hero-info">
            <div data-sp="settings-row-title">{name || pick(COPY.you, locale)}</div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "默认取称呼的首字。外部账号头像同步尚未开放。",
                  en: "Defaults to your initial. Avatar sync from external accounts is unavailable.",
                },
                locale,
              )}
            </div>
          </div>
          <input
            ref={fileInput}
            hidden
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) uploadAvatar(file);
              event.currentTarget.value = "";
            }}
          />
          <Button size="xs" variant="outline" onClick={() => fileInput.current?.click()}>
            <UserCircle aria-hidden size={14} />
            {pick({ zh: "上传自定义头像", en: "Upload avatar" }, locale)}
          </Button>
        </div>

        <div data-sp="profile-fields">
          <label data-sp="pi-field">
            <span>{pick({ zh: "称呼", en: "Display name" }, locale)}</span>
            <input
              type="text"
              value={profile.displayName}
              onChange={(event) => updateProfile({ displayName: event.target.value })}
            />
          </label>
          <label data-sp="pi-field">
            <span>
              {pick(
                {
                  zh: "个人简介与沟通偏好",
                  en: "Bio & communication preferences",
                },
                locale,
              )}
            </span>
            <textarea
              rows={4}
              value={profile.bio}
              onChange={(event) => updateProfile({ bio: event.target.value })}
            />
          </label>
          <div data-sp="profile-save-bar">
            <span data-sp="card-meta" role="status">
              {notice === "saved"
                ? pick({ zh: "已保存在此浏览器", en: "Saved in this browser" }, locale)
                : null}
              {notice === "avatar-error"
                ? pick(
                    {
                      zh: "请选择不超过 1 MB 的 PNG、JPEG 或 WebP 图片。",
                      en: "Choose a PNG, JPEG, or WebP image up to 1 MB.",
                    },
                    locale,
                  )
                : null}
              {notice === "save-error"
                ? pick(
                    { zh: "无法写入浏览器本地存储。", en: "Browser storage is unavailable." },
                    locale,
                  )
                : null}
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                try {
                  window.localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
                  setNotice("saved");
                } catch {
                  setNotice("save-error");
                }
              }}
            >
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
          {filteredGroups.length === 0 ? (
            <p data-sp="settings-nav-empty" role="status">
              {pick({ zh: "没有匹配的设置", en: "No matching settings" }, locale)}
            </p>
          ) : null}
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
              <SettingsSecondaryOutlet section={section} context={context} />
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
