import { useState } from "react";

import {
  ArrowCounterClockwise,
  Copy,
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

import { neighbor, pick, type SpecimenLocale } from "../specimenData";
import {
  INITIAL_PROJECT_GRANTS,
  INITIAL_SPACES,
  SHORTCUTS_LIST,
  SPECIMEN_COMPONENTS,
  SPECIMEN_PROJECTS,
  SPECIMEN_USAGE_BY_DIMENSION,
  type SettingsSectionId,
  type UsageDimensionId,
} from "./settingsData";

function ProjectsSection({ locale }: { readonly locale: SpecimenLocale }) {
  const [grants, setGrants] = useState(INITIAL_PROJECT_GRANTS);
  const revokeGrant = (id: string) => setGrants((prev) => prev.filter((item) => item.id !== id));
  const restoreGrants = () => setGrants(INITIAL_PROJECT_GRANTS);

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "项目与准入", en: "Projects & access" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "项目准入按「邻居 → 项目」持久生效，不提供“仅这一次”临时放行；随时可一键撤销。",
              en: "Project access is granted persistently per Bot and Project (no one-time bypasses) and can be revoked anytime.",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="settings-card">
        <div data-sp="pi-subhead-bar">
          <span>{pick({ zh: "已登记本地项目", en: "Registered local projects" }, locale)}</span>
          <Button size="xs" variant="ghost-muted">
            <Plus aria-hidden size={12} />
            {pick({ zh: "登记项目目录", en: "Add folder" }, locale)}
          </Button>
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
                  en: `${grants.filter((grant) => grant.projectId === project.id).length} bots granted`,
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
            <Button size="xs" variant="ghost-muted" onClick={restoreGrants}>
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
                    <div data-sp="settings-row-desc">
                      {pick(grant.scope, locale)} · {pick(grant.grantedAt, locale)}
                    </div>
                  </div>
                </div>
                <Button size="xs" variant="ghost-muted" onClick={() => revokeGrant(grant.id)}>
                  <Trash aria-hidden size={12} />
                  {pick({ zh: "撤销准入", en: "Revoke" }, locale)}
                </Button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function SpacesComponentsSection({ locale }: { readonly locale: SpecimenLocale }) {
  const [enabledMap, setEnabledMap] = useState<Readonly<Record<string, boolean>>>(() =>
    Object.fromEntries(SPECIMEN_COMPONENTS.map((item) => [item.id, item.defaultEnabled])),
  );
  const [resetNote, setResetNote] = useState(false);

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "空间与组件", en: "Spaces & components" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "每个空间记住独立的布局与已挂载视图；切换空间零重挂、绝不唤醒模型。",
              en: "Each space remembers its panel layout and open views without remounting or waking models.",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="settings-card">
        <div data-sp="pi-subhead-bar">
          <span>{pick({ zh: "已保存空间", en: "Saved spaces" }, locale)}</span>
          <Button size="xs" variant="ghost-muted">
            <Plus aria-hidden size={12} />
            {pick({ zh: "新建空间", en: "New space" }, locale)}
          </Button>
        </div>
        {INITIAL_SPACES.map(({ id, icon: SpaceIcon, name, desc, isDefault }) => (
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
              <Button size="xs" variant="ghost-muted" onClick={() => setResetNote(true)}>
                <ArrowCounterClockwise aria-hidden size={12} />
                {pick(
                  resetNote
                    ? { zh: "已恢复默认", en: "Restored" }
                    : { zh: "恢复默认", en: "Reset default" },
                  locale,
                )}
              </Button>
            ) : (
              <span data-sp="card-meta">
                {pick({ zh: "可重命名 / 复制", en: "Rename / duplicate" }, locale)}
              </span>
            )}
          </div>
        ))}
      </div>

      <div data-sp="settings-notice">
        <ShieldCheck aria-hidden size={15} weight="duotone" />
        <span>
          {pick(
            {
              zh: "禁用界面组件即零代码加载、零后台订阅；绝不改变任何 Bot 的后端工具或项目执行权限。",
              en: "Disabling a UI component unloads its bundle and subscriptions, and never changes any Bot's backend execution permissions.",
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
              zh: "支持 Bot、项目、Automation、模型四维归因；缺少上游回执时明确标示「未知」，绝不显示为 0。",
              en: "Attributed across Bot, Project, Automation, and Model. Missing upstream telemetry is marked Unknown, never coerced to 0.",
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
  const [copied, setCopied] = useState(false);
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "设备与连接", en: "Devices & connections" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "通过本地配对码、Exodus Relay 或 SSH / Tailscale 从手机与其他电脑安全接入你的宿主机。",
              en: "Pair phones and secondary desktops over local pairing tokens, Exodus Relay, or SSH / Tailscale.",
            },
            locale,
          )}
        </p>
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <DeviceMobile aria-hidden size={16} weight="duotone" />
            <div>
              <div data-sp="settings-row-title">
                {pick({ zh: "跨设备配对", en: "Device pairing" }, locale)}
                <code data-sp="settings-code">EXD-842-K9P</code>
              </div>
              <div data-sp="settings-row-desc">
                {pick(
                  {
                    zh: "一次性短效配对口令，仅限当前本地宿主机。",
                    en: "One-time short-lived token scoped to this local host.",
                  },
                  locale,
                )}
              </div>
            </div>
          </div>
          <Button size="xs" variant="outline" onClick={() => setCopied(true)}>
            <Copy aria-hidden size={12} />
            {pick(
              copied ? { zh: "已复制", en: "Copied" } : { zh: "复制口令", en: "Copy token" },
              locale,
            )}
          </Button>
        </div>
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "Exodus Relay 中继", en: "Exodus Relay" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "端到端加密中继通道，当前按需开启。",
                  en: "End-to-end encrypted relay, enabled on demand.",
                },
                locale,
              )}
            </div>
          </div>
          <span data-sp="settings-status">
            <span aria-hidden data-part="dot" />
            {pick({ zh: "未开启", en: "Standby" }, locale)}
          </span>
        </div>
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "SSH / Tailscale 远程主机", en: "SSH / Tailscale hosts" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                { zh: "尚未添加额外远程宿主机。", en: "No additional remote hosts configured." },
                locale,
              )}
            </div>
          </div>
          <Button size="xs" variant="ghost-muted">
            <Plus aria-hidden size={12} />
            {pick({ zh: "添加主机", en: "Add host" }, locale)}
          </Button>
        </div>
      </div>
    </div>
  );
}

function VoiceBrowserSection({ locale }: { readonly locale: SpecimenLocale }) {
  const [dictation, setDictation] = useState(true);
  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "语音、浏览器与快捷键", en: "Voice, browser & shortcuts" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "语音听写仅作为输入方式，不另建独立语音通话；内置浏览器与全局快捷键可按需调整。",
              en: "Voice dictation feeds directly into the composer. Configure preview browser profiles and global shortcuts.",
            },
            locale,
          )}
        </p>
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <Microphone aria-hidden size={16} weight="duotone" />
            <div>
              <div data-sp="settings-row-title">
                {pick({ zh: "输入框语音听写", en: "Composer voice dictation" }, locale)}
              </div>
              <div data-sp="settings-row-desc">
                {pick(
                  {
                    zh: "默认麦克风 · 中文 / 英文自动识别。",
                    en: "Default microphone · auto ZH / EN recognition.",
                  },
                  locale,
                )}
              </div>
            </div>
          </div>
          <Switch checked={dictation} onCheckedChange={setDictation} />
        </div>
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <Globe aria-hidden size={16} weight="duotone" />
            <div>
              <div data-sp="settings-row-title">
                {pick({ zh: "内置浏览器配置文件", en: "Preview browser profile" }, locale)}
              </div>
              <div data-sp="settings-row-desc">
                {pick(
                  {
                    zh: "独立会话 Cookie，与系统默认浏览器隔离。",
                    en: "Isolated preview cookies separate from your system browser.",
                  },
                  locale,
                )}
              </div>
            </div>
          </div>
          <code data-sp="settings-code">default-profile</code>
        </div>
      </div>
      <div data-sp="settings-card">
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
        <p>
          {pick(
            {
              zh: "所有会话、人格版本与空间状态全部存储于本地 SQLite 独立目录，不依赖外部云端。",
              en: "Conversations, persona history, and spaces live inside an isolated local SQLite directory.",
            },
            locale,
          )}
        </p>
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <Wrench aria-hidden size={16} weight="duotone" />
            <div>
              <div data-sp="settings-row-title">
                {pick({ zh: "本地状态库路径", en: "Local SQLite store" }, locale)}
              </div>
              <div data-sp="settings-row-desc">~/.exodus/state.sqlite · 18.4 MB · WAL</div>
            </div>
          </div>
          <span data-sp="settings-status" data-connected="true">
            <span aria-hidden data-part="dot" />
            {pick({ zh: "健康", en: "Healthy" }, locale)}
          </span>
        </div>
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "宿主机物理资源准入", en: "Host physical resource admission" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "CPU 14% · 内存余量 6.8 GB · Swap 正常 · 活跃执行租约 1",
                  en: "CPU 14% · 6.8 GB RAM free · Swap healthy · 1 active lease",
                },
                locale,
              )}
            </div>
          </div>
          <span data-sp="card-meta">{pick({ zh: "准入充足", en: "Headroom ok" }, locale)}</span>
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
        <p>
          {pick(
            {
              zh: "软件版本与第三方开源组件声明（与「关于我」个人资料完全独立）。",
              en: "Application version and third-party license notices (kept strictly separate from About me).",
            },
            locale,
          )}
        </p>
      </div>
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div data-sp="settings-space-item">
            <Info aria-hidden size={16} weight="duotone" />
            <div>
              <div data-sp="settings-row-title">Exodus</div>
              <div data-sp="settings-row-desc">
                {pick(
                  {
                    zh: "本地优先个人智能体协作环境",
                    en: "Local-first personal agent environment",
                  },
                  locale,
                )}
              </div>
            </div>
          </div>
          <code data-sp="settings-code">0.1.0-preview</code>
        </div>
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick(
                {
                  zh: "Base UI · Phosphor Icons · Motion · Effect · Pi",
                  en: "Base UI · Phosphor Icons · Motion · Effect · Pi",
                },
                locale,
              )}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "MIT / Apache-2.0 / OFL-1.1（霞鹜文楷开源字体切片）",
                  en: "MIT / Apache-2.0 / OFL-1.1 (LXGW WenKai font subsets)",
                },
                locale,
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function SettingsSecondaryOutlet({
  section,
  locale,
}: {
  readonly section: Exclude<SettingsSectionId, "general" | "about-me" | "models">;
  readonly locale: SpecimenLocale;
}) {
  switch (section) {
    case "projects":
      return <ProjectsSection locale={locale} />;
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
