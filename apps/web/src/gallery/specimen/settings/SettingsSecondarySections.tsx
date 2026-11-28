import { useState } from "react";

import { APP_VERSION } from "~/branding";
import {
  ArrowCounterClockwise,
  DeviceMobile,
  FolderOpen,
  Globe,
  Info,
  Microphone,
  Plus,
  ShieldCheck,
  Trash,
  Wrench,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";

import { neighbor, pick, type SpecimenContext, type SpecimenLocale } from "../specimenData";
import {
  INITIAL_PROJECT_GRANTS,
  INITIAL_SPACES,
  readSpecimenGrants,
  saveSpecimenGrants,
  SHORTCUTS_LIST,
  SPECIMEN_COMPONENTS,
  SPECIMEN_PROJECTS,
  SPECIMEN_USAGE_BY_DIMENSION,
  type SettingsSectionId,
  type UsageDimensionId,
} from "./settingsData";

function ProjectsSection({ context }: { readonly context: SpecimenContext }) {
  const { locale, models } = context;
  const [grants, setGrants] = useState(readSpecimenGrants);
  const [saveError, setSaveError] = useState(false);
  const applyGrants = (next: typeof INITIAL_PROJECT_GRANTS) => {
    try {
      saveSpecimenGrants(next);
      setGrants(next);
      setSaveError(false);
      if (
        models.activeProjectId !== null &&
        !next.some(
          ({ botId, projectId }) => botId === "mira" && projectId === models.activeProjectId,
        )
      ) {
        models.onActiveProjectChange(null);
      }
    } catch {
      setSaveError(true);
    }
  };

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "项目与准入", en: "Projects & access" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "项目准入授予指定 Bot，持续有效，直至撤销。Bot 首次申请时由你审批。",
              en: "Each grant gives one Bot lasting access to a project until you revoke it. You approve the Bot’s first request for access.",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="settings-card">
        <div data-sp="pi-subhead-bar">
          <span>{pick({ zh: "已登记本地项目", en: "Registered local projects" }, locale)}</span>
        </div>
        {SPECIMEN_PROJECTS.map((project) => (
          <div key={project.id} data-sp="settings-row">
            <div data-sp="settings-space-item">
              <FolderOpen aria-hidden size={16} weight="duotone" />
              <div>
                <div data-sp="settings-row-title">
                  <span>{project.name}</span>
                  <code data-sp="settings-code">{project.path}</code>
                </div>
                <div data-sp="settings-row-desc">{pick(project.summary, locale)}</div>
              </div>
            </div>
            <span data-sp="card-meta">
              {pick(
                {
                  zh: `${grants.filter((grant) => grant.projectId === project.id).length} 位邻居已准入`,
                  en: `${grants.filter((grant) => grant.projectId === project.id).length} with access`,
                },
                locale,
              )}
            </span>
          </div>
        ))}
      </div>

      <div data-sp="settings-card">
        <div data-sp="pi-subhead-bar">
          <span>{pick({ zh: "Bot 持久准入清单", en: "Bot persistent grants" }, locale)}</span>
          {grants.length < INITIAL_PROJECT_GRANTS.length ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => applyGrants(INITIAL_PROJECT_GRANTS)}
            >
              <ArrowCounterClockwise aria-hidden size={12} />
              {pick({ zh: "恢复演示准入", en: "Restore demo grants" }, locale)}
            </Button>
          ) : null}
        </div>
        {grants.length === 0 ? (
          <div data-sp="mp-empty">
            {pick(
              { zh: "当前没有任何 Bot 持有项目准入。", en: "No active project grants." },
              locale,
            )}
          </div>
        ) : (
          grants.map((grant) => {
            const bot = neighbor(grant.botId);
            return (
              <div key={grant.id} data-sp="settings-row">
                <div data-sp="grant-who">
                  <span data-sp="grant-avatar" data-ex-avatar-stage="">
                    <img src={bot.headshot.src} alt="" />
                  </span>
                  <div>
                    <div data-sp="settings-row-title">
                      <span>{bot.displayName}</span>
                      <span data-sp="grant-arrow" aria-hidden>
                        →
                      </span>
                      <code data-sp="settings-code">{grant.projectId}</code>
                    </div>
                    <div data-sp="settings-row-desc">{pick(grant.grantedAt, locale)}</div>
                  </div>
                </div>
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => applyGrants(grants.filter(({ id }) => id !== grant.id))}
                >
                  <Trash aria-hidden size={12} />
                  {pick({ zh: "撤销准入", en: "Revoke" }, locale)}
                </Button>
              </div>
            );
          })
        )}
      </div>
      {saveError ? (
        <p data-sp="pm-error" role="alert">
          {pick({ zh: "无法保存演示准入。", en: "Could not save preview grants." }, locale)}
        </p>
      ) : null}
    </div>
  );
}

function SpacesComponentsSection({ locale }: { readonly locale: SpecimenLocale }) {
  const [enabledMap, setEnabledMap] = useState<Readonly<Record<string, boolean>>>(() =>
    Object.fromEntries(SPECIMEN_COMPONENTS.map((item) => [item.id, item.defaultEnabled])),
  );
  const [spaces, setSpaces] = useState(INITIAL_SPACES);
  const [nextSpaceId, setNextSpaceId] = useState(1);
  const [resourcePanelOpen, setResourcePanelOpen] = useState(false);
  const [resetNote, setResetNote] = useState(false);

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "空间与组件", en: "Spaces & components" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "空间在当前客户端保存布局和打开的视图。切换空间不会启动模型回合。",
              en: "Spaces save layouts and open views on this client. Switching spaces starts no model turn.",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="settings-card">
        <div data-sp="pi-subhead-bar">
          <span>{pick({ zh: "已保存空间", en: "Saved spaces" }, locale)}</span>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => {
              setSpaces([
                ...spaces,
                {
                  id: `space-${nextSpaceId}`,
                  icon: INITIAL_SPACES[0]!.icon,
                  name: { zh: `新空间 ${nextSpaceId}`, en: `New space ${nextSpaceId}` },
                  desc: { zh: "使用系统默认布局", en: "Uses the system layout" },
                },
              ]);
              setNextSpaceId(nextSpaceId + 1);
            }}
          >
            <Plus aria-hidden size={12} />
            {pick({ zh: "新建空间", en: "New space" }, locale)}
          </Button>
        </div>
        {spaces.map(({ id, icon: SpaceIcon, name, desc, isDefault }) => (
          <div key={id} data-sp="settings-row">
            <div data-sp="settings-space-item">
              <SpaceIcon aria-hidden size={16} weight="duotone" />
              <div>
                <div data-sp="settings-row-title">
                  <span>{pick(name, locale)}</span>
                  {isDefault ? (
                    <span data-sp="pm-tag">{pick({ zh: "默认", en: "Default" }, locale)}</span>
                  ) : null}
                </div>
                <div data-sp="settings-row-desc">{pick(desc, locale)}</div>
              </div>
            </div>
            {isDefault ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  setResourcePanelOpen(false);
                  setResetNote(true);
                }}
              >
                <ArrowCounterClockwise aria-hidden size={12} />
                {pick(
                  resetNote
                    ? { zh: "已恢复默认", en: "Restored" }
                    : { zh: "恢复默认", en: "Reset default" },
                  locale,
                )}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => setSpaces(spaces.filter((space) => space.id !== id))}
              >
                {pick({ zh: "删除空间", en: "Delete space" }, locale)}
              </Button>
            )}
          </div>
        ))}
        <div data-sp="settings-row">
          <label data-sp="settings-row-title" htmlFor="specimen-default-space-panel">
            {pick(
              { zh: "在默认空间展开资源区", en: "Show the resource panel in Default space" },
              locale,
            )}
          </label>
          <Switch
            id="specimen-default-space-panel"
            checked={resourcePanelOpen}
            onCheckedChange={(checked) => {
              setResourcePanelOpen(checked);
              setResetNote(false);
            }}
          />
        </div>
      </div>

      <div data-sp="settings-notice">
        <ShieldCheck aria-hidden size={15} weight="duotone" />
        <span>
          {pick(
            {
              zh: "组件开关只影响视图及其订阅，Bot 的工具和项目准入保持有效。",
              en: "Component switches control views and their subscriptions. Bot tools and project grants stay in effect.",
            },
            locale,
          )}
        </span>
      </div>

      <div data-sp="settings-card">
        <div data-sp="pi-subhead-bar">
          <span>{pick({ zh: "可选工作台组件", en: "Optional workspace components" }, locale)}</span>
          <span data-sp="card-meta">
            {pick(
              {
                zh: `已启用 ${Object.values(enabledMap).filter(Boolean).length} / ${SPECIMEN_COMPONENTS.length}`,
                en: `${Object.values(enabledMap).filter(Boolean).length} / ${SPECIMEN_COMPONENTS.length} enabled`,
              },
              locale,
            )}
          </span>
        </div>
        {SPECIMEN_COMPONENTS.map(({ id, icon: CompIcon, name, desc }) => {
          const checked = enabledMap[id] ?? false;
          return (
            <div key={id} data-sp="settings-row">
              <div data-sp="settings-space-item">
                <CompIcon aria-hidden size={16} weight={checked ? "duotone" : "regular"} />
                <div>
                  <div data-sp="settings-row-title">{pick(name, locale)}</div>
                  <div data-sp="settings-row-desc">{pick(desc, locale)}</div>
                </div>
              </div>
              <Switch
                checked={checked}
                onCheckedChange={(next) => setEnabledMap((prev) => ({ ...prev, [id]: next }))}
                aria-label={pick(name, locale)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function UsageSection({ locale }: { readonly locale: SpecimenLocale }) {
  const [dimension, setDimension] = useState<UsageDimensionId>("bot");
  const rows = SPECIMEN_USAGE_BY_DIMENSION[dimension];
  const tabs: readonly {
    readonly id: UsageDimensionId;
    readonly name: { zh: string; en: string };
  }[] = [
    { id: "bot", name: { zh: "按 Bot", en: "By Bot" } },
    { id: "project", name: { zh: "按项目", en: "By Project" } },
    { id: "automation", name: { zh: "按 Automation", en: "By Automation" } },
    { id: "model", name: { zh: "按模型", en: "By Model" } },
  ];

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "用量归因", en: "Usage attribution" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "示例用量可按 Bot、项目、Automation 或模型查看。部分数据仅统计已回报的用量，未知表示没有用量回执。",
              en: "View sample usage by Bot, project, Automation, or model. Partial totals include reported usage only. Unknown means usage was unreported.",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="segmented">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={dimension === tab.id}
            onClick={() => setDimension(tab.id)}
          >
            {pick(tab.name, locale)}
          </button>
        ))}
      </div>

      <div data-sp="settings-card">
        {rows.map((row) => (
          <div key={row.id} data-sp="settings-row">
            <div>
              <div data-sp="settings-row-title">
                <span>{pick(row.name, locale)}</span>
                {row.completeness !== "complete" ? (
                  <span data-sp="usage-completeness" data-state={row.completeness}>
                    {pick(
                      row.completeness === "partial"
                        ? { zh: "部分未知", en: "Partial" }
                        : { zh: "计量未知", en: "Unknown" },
                      locale,
                    )}
                  </span>
                ) : null}
              </div>
              <div data-sp="settings-row-desc">{pick(row.sub, locale)}</div>
            </div>
            <div data-sp="usage-figures">
              <span data-sp="usage-tokens">
                {row.tokens ?? pick({ zh: "未知", en: "Unknown" }, locale)}
              </span>
              <span data-sp="card-meta">
                {row.cost ?? pick({ zh: "费用未知", en: "Cost unknown" }, locale)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function DevicesSection({ locale }: { readonly locale: SpecimenLocale }) {
  const rows = [
    {
      icon: DeviceMobile,
      name: { zh: "跨设备配对", en: "Device pairing" },
      desc: {
        zh: "使用宿主机生成的短效口令配对手机或其他客户端。",
        en: "Pair a phone or another client with a short-lived token from the host.",
      },
      status: { zh: "无有效口令", en: "No active token" },
    },
    {
      icon: Globe,
      name: { zh: "Exodus Relay", en: "Exodus Relay" },
      desc: {
        zh: "可为外网设备配置中继连接。",
        en: "Configure a relay connection for devices outside your local network.",
      },
      status: { zh: "未配置", en: "Unconfigured" },
    },
    {
      icon: Wrench,
      name: { zh: "SSH / Tailscale", en: "SSH / Tailscale" },
      desc: { zh: "连接已配置的远程宿主机。", en: "Connect to a configured remote host." },
      status: { zh: "无远程主机", en: "No remote hosts" },
    },
  ];
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "设备与连接", en: "Devices & connections" }, locale)}</h2>
      </div>
      <div data-sp="settings-card">
        {rows.map(({ icon: Icon, name, desc, status }) => (
          <div key={name.en} data-sp="settings-row">
            <div data-sp="settings-space-item">
              <Icon aria-hidden size={16} weight="duotone" />
              <div>
                <h3 data-sp="settings-row-title">{pick(name, locale)}</h3>
                <div data-sp="settings-row-desc">{pick(desc, locale)}</div>
              </div>
            </div>
            <span data-sp="settings-status">
              <span aria-hidden data-part="dot" />
              {pick(status, locale)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function VoiceBrowserSection({ locale }: { readonly locale: SpecimenLocale }) {
  const [dictation, setDictation] = useState(false);
  const voiceLabel = pick({ zh: "输入框语音听写", en: "Composer dictation" }, locale);
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "语音、浏览器与快捷键", en: "Voice, browser & shortcuts" }, locale)}</h2>
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <Microphone aria-hidden size={16} weight="duotone" />
            <div>
              <h3 data-sp="settings-row-title">{voiceLabel}</h3>
              <div data-sp="settings-row-desc">
                {pick(
                  {
                    zh: "听写将语音转为草稿，发送前可以编辑。",
                    en: "Dictate a draft and edit the transcript before sending.",
                  },
                  locale,
                )}
              </div>
            </div>
          </div>
          <Switch checked={dictation} onCheckedChange={setDictation} aria-label={voiceLabel} />
        </div>
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <Globe aria-hidden size={16} weight="duotone" />
            <div>
              <h3 data-sp="settings-row-title">
                {pick({ zh: "内置浏览器", en: "Preview browser" }, locale)}
              </h3>
              <div data-sp="settings-row-desc">
                {pick(
                  {
                    zh: "在资源区打开页面预览。",
                    en: "Open a page preview in the resource panel.",
                  },
                  locale,
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <div data-sp="settings-card">
        <div data-sp="pi-subhead-bar">
          <h3>{pick({ zh: "快捷键示例（macOS）", en: "Example shortcuts (macOS)" }, locale)}</h3>
        </div>
        {SHORTCUTS_LIST.map((item) => (
          <div key={item.keys} data-sp="settings-row">
            <span data-sp="settings-row-title">{pick(item.name, locale)}</span>
            <kbd data-sp="settings-kbd">{item.keys}</kbd>
          </div>
        ))}
      </div>
    </div>
  );
}

function DiagnosticsSection({ locale }: { readonly locale: SpecimenLocale }) {
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "诊断与维护", en: "Diagnostics & maintenance" }, locale)}</h2>
        <p>{pick({ zh: "示例宿主机快照。", en: "Sample host snapshot." }, locale)}</p>
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <Wrench aria-hidden size={16} weight="duotone" />
            <div>
              <h3 data-sp="settings-row-title">
                {pick({ zh: "宿主机 SQLite 状态库", en: "Host SQLite state store" }, locale)}
              </h3>
              <div data-sp="settings-row-desc">
                <code data-sp="settings-code">userdata/statev2.sqlite</code> ·{" "}
                {pick({ zh: "WAL 模式", en: "WAL mode" }, locale)}
              </div>
            </div>
          </div>
        </div>
        <div data-sp="settings-row">
          <div>
            <h3 data-sp="settings-row-title">
              {pick({ zh: "宿主机资源准入", en: "Host resource admission" }, locale)}
            </h3>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "CPU 使用率 14% · 可用内存 6.8 GiB · 可用交换空间 2.0 GiB",
                  en: "CPU 14% utilized · 6.8 GiB available memory · 2.0 GiB free swap",
                },
                locale,
              )}
            </div>
          </div>
          <span data-sp="card-meta">
            {pick({ zh: "1 项有效租约", en: "1 active lease" }, locale)}
          </span>
        </div>
      </div>
    </div>
  );
}

function LicensesSection({ locale }: { readonly locale: SpecimenLocale }) {
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "开源许可", en: "Open source licenses" }, locale)}</h2>
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <Info aria-hidden size={16} weight="duotone" />
            <div>
              <h3 data-sp="settings-row-title">{pick({ zh: "Exodus", en: "Exodus" }, locale)}</h3>
              <div data-sp="settings-row-desc">
                {pick(
                  {
                    zh: "基于 T3 Code 的本地优先协作环境。",
                    en: "Local-first collaboration environment based on T3 Code.",
                  },
                  locale,
                )}
              </div>
            </div>
          </div>
          <code data-sp="settings-code">{APP_VERSION}</code>
        </div>
        <div data-sp="settings-row">
          <span data-sp="settings-row-title">
            {pick(
              {
                zh: "T3 Code 快照 · © 2026 T3 Tools Inc.",
                en: "T3 Code snapshot · © 2026 T3 Tools Inc.",
              },
              locale,
            )}
          </span>
          <code data-sp="settings-code">MIT</code>
        </div>
        <div data-sp="settings-row">
          <span data-sp="settings-row-title">
            {pick(
              { zh: "第三方依赖及完整许可声明", en: "Third-party dependencies and full notices" },
              locale,
            )}
          </span>
          <a data-sp="pi-inline-link" href="/settings/open-source-licenses">
            {pick({ zh: "查看声明", en: "View notices" }, locale)}
          </a>
        </div>
      </div>
    </div>
  );
}

export function SettingsSecondaryOutlet({
  section,
  context,
}: {
  readonly section: Exclude<SettingsSectionId, "general" | "about-me" | "models">;
  readonly context: SpecimenContext;
}) {
  const { locale } = context;
  switch (section) {
    case "projects":
      return <ProjectsSection context={context} />;
    case "spaces":
      return <SpacesComponentsSection locale={locale} />;
    case "usage":
      return <UsageSection locale={locale} />;
    case "devices":
      return <DevicesSection locale={locale} />;
    case "voice-browser":
      return <VoiceBrowserSection locale={locale} />;
    case "diagnostics":
      return <DiagnosticsSection locale={locale} />;
    case "licenses":
      return <LicensesSection locale={locale} />;
  }
}
