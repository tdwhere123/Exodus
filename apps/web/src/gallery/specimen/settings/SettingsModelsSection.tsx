import { useState } from "react";

import {
  ArrowClockwise,
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeSlash,
  MagnifyingGlass,
  Plus,
  Star,
  X,
} from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";

import {
  INITIAL_SPECIMEN_SUB_PROVIDERS,
  type SpecimenModelEntry,
  type SpecimenModelStore,
  type SpecimenSubProviderInfo,
} from "../composer/modelCatalog";
import { ProviderMark } from "../composer/ProviderMarks";
import { pick, type SpecimenLocale } from "../specimenData";

function capabilitySummary(model: SpecimenModelEntry, locale: SpecimenLocale): string[] {
  const tags: string[] = [];
  if (model.supportsFastMode) tags.push(pick({ zh: "快速模式", en: "Fast mode" }, locale));
  if (!model.isCustom && model.effortLevels.length === 0) {
    tags.push(pick({ zh: "无推理档位", en: "No reasoning" }, locale));
  }
  return tags;
}

function groupCatalogForSettings(
  models: readonly SpecimenModelEntry[],
  favoriteSet: ReadonlySet<string>,
  hiddenSet: ReadonlySet<string>,
) {
  const favorites = models.filter((entry) => favoriteSet.has(entry.slug));
  const visible = models.filter(
    (entry) => !favoriteSet.has(entry.slug) && (entry.isCustom || !hiddenSet.has(entry.slug)),
  );
  const hidden = models.filter(
    (entry) => !favoriteSet.has(entry.slug) && !entry.isCustom && hiddenSet.has(entry.slug),
  );
  return { favorites, visible, hidden };
}

/** T3 Code Pi runtime instance card, provider auth rows, and live-synced model catalog. */
export function SettingsModelsSection({
  models,
  locale,
}: {
  readonly models: SpecimenModelStore;
  readonly locale: SpecimenLocale;
}) {
  const [piEnabled, setPiEnabled] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [revealedEmail, setRevealedEmail] = useState(false);
  const [accounts, setAccounts] = useState<readonly SpecimenSubProviderInfo[]>(
    INITIAL_SPECIMEN_SUB_PROVIDERS,
  );
  const [binaryPath, setBinaryPath] = useState("pi");
  const [launchArgs, setLaunchArgs] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [filter, setFilter] = useState("");
  const [isAddingCustom, setIsAddingCustom] = useState(false);
  const [customSlug, setCustomSlug] = useState("");
  const [customError, setCustomError] = useState<string | null>(null);
  const [textGenEnabled, setTextGenEnabled] = useState(true);
  const [idleCompact, setIdleCompact] = useState(true);

  const favoriteSet = new Set(models.favoriteSlugs);
  const hiddenSet = new Set(models.hiddenSlugs);
  const normalizedFilter = filter.trim().toLowerCase();
  const filteredCatalog = normalizedFilter
    ? models.catalog.filter(
        (entry) =>
          entry.name.toLowerCase().includes(normalizedFilter) ||
          entry.slug.toLowerCase().includes(normalizedFilter),
      )
    : models.catalog;
  const { favorites, visible, hidden } = groupCatalogForSettings(
    filteredCatalog,
    favoriteSet,
    hiddenSet,
  );
  const builtInCount = models.catalog.filter((entry) => !entry.isCustom).length;
  const hiddenBuiltInCount = models.catalog.filter(
    (entry) => !entry.isCustom && hiddenSet.has(entry.slug),
  ).length;
  const allHidden = builtInCount > 0 && hiddenBuiltInCount === builtInCount;
  const connectedCount = accounts.filter((account) => account.connected).length;

  const submitCustomModel = () => {
    const trimmed = customSlug.trim();
    if (!trimmed) {
      setCustomError(
        pick(
          {
            zh: "请输入模型标识，例如 anthropic/claude-sonnet-5",
            en: "Enter a model slug such as anthropic/claude-sonnet-5",
          },
          locale,
        ),
      );
      return;
    }
    if (models.catalog.some((entry) => entry.slug === trimmed)) {
      setCustomError(
        pick({ zh: "该模型已在目录中。", en: "That model is already in the catalog." }, locale),
      );
      return;
    }
    models.onAddCustomModel(trimmed);
    setCustomSlug("");
    setCustomError(null);
    setIsAddingCustom(false);
  };

  const toggleAccountConnection = (id: SpecimenSubProviderInfo["id"]) => {
    setAccounts((prev) =>
      prev.map((account) =>
        account.id === id ? { ...account, connected: !account.connected } : account,
      ),
    );
  };

  const renderModelGroup = (
    heading: string | null,
    items: readonly SpecimenModelEntry[],
    groupHidden: boolean,
  ) => {
    if (items.length === 0) return null;
    return (
      <div data-sp="pm-group">
        {heading ? <div data-sp="pm-group-label">{heading}</div> : null}
        {items.map((model, idx) => {
          const isFav = favoriteSet.has(model.slug);
          const isHidden = !model.isCustom && hiddenSet.has(model.slug);
          const caps = capabilitySummary(model, locale);
          return (
            <div
              key={model.slug}
              data-sp="pm-row"
              data-hidden={isHidden || undefined}
              data-model-slug={model.slug}
            >
              <button
                type="button"
                data-sp="pm-star"
                data-fav={isFav || undefined}
                aria-label={pick(
                  isFav
                    ? { zh: "取消收藏", en: "Remove from favorites" }
                    : { zh: "加入收藏", en: "Add to favorites" },
                  locale,
                )}
                onClick={() => models.onToggleFavorite(model.slug)}
              >
                <Star aria-hidden size={13} weight={isFav ? "fill" : "regular"} />
              </button>
              <span data-sp="pm-identity">
                <ProviderMark id={model.subProvider} size={13} />
                <span data-sp="pm-name">{model.name}</span>
                <code data-sp="pm-slug">{model.slug}</code>
                {model.isCustom ? (
                  <span data-sp="pm-tag">{pick({ zh: "自定义", en: "custom" }, locale)}</span>
                ) : null}
              </span>
              <span data-sp="pm-caps">{caps.join(" · ")}</span>
              <span data-sp="pm-actions">
                {!groupHidden && !normalizedFilter ? (
                  <>
                    <button
                      type="button"
                      data-sp="pm-micro-btn"
                      disabled={idx === 0}
                      aria-label={pick({ zh: "上移", en: "Move up" }, locale)}
                      onClick={() => models.onMoveModel(model.slug, -1)}
                    >
                      <ArrowUp aria-hidden size={12} />
                    </button>
                    <button
                      type="button"
                      data-sp="pm-micro-btn"
                      disabled={idx === items.length - 1}
                      aria-label={pick({ zh: "下移", en: "Move down" }, locale)}
                      onClick={() => models.onMoveModel(model.slug, 1)}
                    >
                      <ArrowDown aria-hidden size={12} />
                    </button>
                  </>
                ) : null}
                {model.isCustom ? (
                  <button
                    type="button"
                    data-sp="pm-micro-btn"
                    aria-label={pick({ zh: "移除自定义模型", en: "Remove custom model" }, locale)}
                    onClick={() => models.onRemoveCustomModel(model.slug)}
                  >
                    <X aria-hidden size={12} />
                  </button>
                ) : null}
              </span>
              <Tooltip>
                <TooltipTrigger render={<span data-sp="pm-switch-wrap" />}>
                  <Switch
                    size="sm"
                    checked={!isHidden}
                    disabled={model.isCustom}
                    onCheckedChange={() => models.onToggleHidden(model.slug)}
                    aria-label={`${model.name}`}
                  />
                </TooltipTrigger>
                <TooltipPopup side="top">
                  {pick(
                    model.isCustom
                      ? {
                          zh: "自定义模型始终显示在选型器中",
                          en: "Custom models always appear in picker",
                        }
                      : isHidden
                        ? { zh: "已在选型器中隐藏", en: "Hidden from model picker" }
                        : { zh: "在输入框选型器中显示", en: "Shown in composer picker" },
                    locale,
                  )}
                </TooltipPopup>
              </Tooltip>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "模型与连接", en: "Models & connections" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "Pi 是 Exodus 的唯一生产运行时，统一管理多家模型供应商登录、密钥引用与选型器目录；所有收藏与隐藏偏好即时同步到输入框。",
              en: "Pi is Exodus's sole runtime, hosting provider sign-ins, secret references, and the model catalog. Favorites and visibility sync live with the composer picker.",
            },
            locale,
          )}
        </p>
      </div>

      <div data-sp="settings-card">
        <div data-sp="pi-card-header">
          <div data-sp="pi-card-title-group">
            <span data-sp="pi-brand-badge">
              <ProviderMark id="pi" size={16} />
            </span>
            <div>
              <div data-sp="settings-row-title">
                <span>Pi</span>
                <code data-sp="settings-code">v0.19.4</code>
                <span data-sp="settings-status" data-connected={piEnabled || undefined}>
                  <span aria-hidden data-part="dot" />
                  {pick(
                    piEnabled
                      ? {
                          zh: `已连接 · ${connectedCount} 家可用`,
                          en: `Ready · ${connectedCount} connected`,
                        }
                      : { zh: "已停用", en: "Disabled" },
                    locale,
                  )}
                </span>
              </div>
              <div data-sp="settings-row-desc">
                {pick(
                  refreshTick > 0
                    ? {
                        zh: "本地默认实例 · 刚刚已刷新模型目录",
                        en: "Local default instance · catalog refreshed just now",
                      }
                    : {
                        zh: "本地默认实例 · 2 分钟前已核验",
                        en: "Local default instance · checked 2m ago",
                      },
                  locale,
                )}
              </div>
            </div>
          </div>
          <div data-sp="pi-card-actions">
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => setRefreshTick((count) => count + 1)}
            >
              <ArrowClockwise aria-hidden size={13} />
              {pick({ zh: "刷新目录", en: "Refresh" }, locale)}
            </Button>
            <Switch
              checked={piEnabled}
              onCheckedChange={setPiEnabled}
              aria-label={pick({ zh: "启用 Pi 运行时", en: "Enable Pi runtime" }, locale)}
            />
          </div>
        </div>

        <div data-sp="pi-subsection">
          <div data-sp="pi-subhead">
            <span>
              {pick({ zh: "供应商账号与密钥", en: "Provider accounts & credentials" }, locale)}
            </span>
            <span data-sp="pi-subhead-hint">
              {pick(
                {
                  zh: "凭据仅存本机钥匙串或环境变量",
                  en: "Credentials stay in local keychain or env",
                },
                locale,
              )}
            </span>
          </div>
          <div data-sp="pi-auth-list">
            {accounts.map((account) => (
              <div key={account.id} data-sp="pi-auth-row">
                <span data-sp="pi-auth-icon">
                  <ProviderMark id={account.id} size={15} />
                </span>
                <div data-sp="pi-auth-info">
                  <div data-sp="settings-row-title">
                    <span>{account.name}</span>
                    <span data-sp="pm-tag">{pick(account.authKind, locale)}</span>
                  </div>
                  <div data-sp="settings-row-desc">
                    {account.id === "anthropic" && account.connected ? (
                      <span data-sp="pi-secret-inline">
                        {pick({ zh: "已登录 · ", en: "Signed in as " }, locale)}
                        <button
                          type="button"
                          data-sp="pi-redact-btn"
                          onClick={() => setRevealedEmail((prev) => !prev)}
                        >
                          <code>
                            {revealedEmail ? "tdwhere@exodus.local" : "td•••@exodus.local"}
                          </code>
                          {revealedEmail ? (
                            <EyeSlash aria-hidden size={12} />
                          ) : (
                            <Eye aria-hidden size={12} />
                          )}
                        </button>
                      </span>
                    ) : account.connected ? (
                      pick(account.accountSummary, locale)
                    ) : (
                      pick({ zh: "未配置或离线", en: "Not connected" }, locale)
                    )}
                  </div>
                </div>
                <div data-sp="pi-auth-controls">
                  <span data-sp="settings-status" data-connected={account.connected || undefined}>
                    <span aria-hidden data-part="dot" />
                    {pick(
                      account.connected
                        ? { zh: "就绪", en: "Ready" }
                        : { zh: "未连接", en: "Offline" },
                      locale,
                    )}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => toggleAccountConnection(account.id)}
                  >
                    {pick(
                      account.connected
                        ? account.id === "anthropic"
                          ? { zh: "退出登录", en: "Sign out" }
                          : { zh: "断开", en: "Disconnect" }
                        : account.id === "custom"
                          ? { zh: "连接端点", en: "Connect" }
                          : { zh: "重新连接", en: "Sign in" },
                      locale,
                    )}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div data-sp="pi-subsection">
          <div data-sp="pi-subhead">
            <span>
              {pick({ zh: "模型目录与选型器偏好", en: "Models & picker preferences" }, locale)}
            </span>
            <button
              type="button"
              data-sp="pi-inline-link"
              onClick={() => setShowAdvanced((prev) => !prev)}
            >
              {pick(
                showAdvanced
                  ? { zh: "收起 Pi 启动参数", en: "Hide Pi launch args" }
                  : { zh: "Pi 启动参数", en: "Pi launch args" },
                locale,
              )}
            </button>
          </div>

          {showAdvanced ? (
            <div data-sp="pi-advanced-grid">
              <label data-sp="pi-field">
                <span>{pick({ zh: "Binary path", en: "Binary path" }, locale)}</span>
                <input
                  type="text"
                  value={binaryPath}
                  onChange={(event) => setBinaryPath(event.target.value)}
                  placeholder="pi"
                  spellCheck={false}
                />
              </label>
              <label data-sp="pi-field">
                <span>
                  {pick(
                    {
                      zh: "Launch arguments (pi --mode rpc)",
                      en: "Launch arguments (pi --mode rpc)",
                    },
                    locale,
                  )}
                </span>
                <input
                  type="text"
                  value={launchArgs}
                  onChange={(event) => setLaunchArgs(event.target.value)}
                  placeholder="--no-telemetry"
                  spellCheck={false}
                />
              </label>
            </div>
          ) : null}

          <div data-sp="pm-toolbar">
            <div data-sp="pm-filter-wrap">
              <MagnifyingGlass aria-hidden size={13} />
              <input
                type="text"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={pick({ zh: "筛选模型…", en: "Filter models…" }, locale)}
                aria-label={pick({ zh: "筛选模型", en: "Filter models" }, locale)}
                spellCheck={false}
              />
            </div>
            <Button size="xs" variant="ghost-muted" onClick={models.onBulkToggleHidden}>
              {pick(
                allHidden
                  ? { zh: "全部启用", en: "Enable all" }
                  : { zh: "全部隐藏", en: "Disable all" },
                locale,
              )}
            </Button>
            <span data-sp="pm-summary">
              {pick(
                {
                  zh: `${models.catalog.length} 个模型 · ${models.favoriteSlugs.length} 个收藏${hiddenBuiltInCount > 0 ? ` · ${hiddenBuiltInCount} 个隐藏` : ""}`,
                  en: `${models.catalog.length} models · ${models.favoriteSlugs.length} favorites${hiddenBuiltInCount > 0 ? ` · ${hiddenBuiltInCount} hidden` : ""}`,
                },
                locale,
              )}
            </span>
            {!isAddingCustom ? (
              <Button size="xs" variant="ghost-muted" onClick={() => setIsAddingCustom(true)}>
                <Plus aria-hidden size={12} />
                {pick({ zh: "添加自定义模型", en: "Add custom model" }, locale)}
              </Button>
            ) : null}
          </div>

          <div data-sp="pm-list" data-testid="specimen-settings-model-list">
            {filteredCatalog.length === 0 ? (
              <div data-sp="mp-empty">
                {pick({ zh: "没有匹配的模型。", en: "No models match." }, locale)}
              </div>
            ) : (
              <>
                {renderModelGroup(
                  favorites.length > 0 ? pick({ zh: "收藏", en: "Favorites" }, locale) : null,
                  favorites,
                  false,
                )}
                {renderModelGroup(
                  favorites.length > 0 ? pick({ zh: "全部", en: "All" }, locale) : null,
                  visible,
                  false,
                )}
                {renderModelGroup(
                  pick({ zh: "已在选型器中隐藏", en: "Hidden from picker" }, locale),
                  hidden,
                  true,
                )}
              </>
            )}
          </div>

          {isAddingCustom ? (
            <div data-sp="pm-custom-form">
              <input
                type="text"
                value={customSlug}
                onChange={(event) => {
                  setCustomSlug(event.target.value);
                  if (customError) setCustomError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submitCustomModel();
                  } else if (event.key === "Escape") {
                    setIsAddingCustom(false);
                    setCustomError(null);
                  }
                }}
                placeholder="anthropic/claude-sonnet-5"
                aria-label={pick({ zh: "自定义模型标识", en: "Custom model slug" }, locale)}
                spellCheck={false}
              />
              <Button size="xs" variant="outline" onClick={submitCustomModel}>
                <Check aria-hidden size={12} />
                {pick({ zh: "添加", en: "Add" }, locale)}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setIsAddingCustom(false);
                  setCustomError(null);
                }}
              >
                {pick({ zh: "取消", en: "Cancel" }, locale)}
              </Button>
            </div>
          ) : null}
          {customError ? <p data-sp="pm-error">{customError}</p> : null}
        </div>
      </div>

      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "轻量文本生成", en: "Text generators" }, locale)}
              <code data-sp="settings-code">anthropic/claude-haiku-4-5</code>
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "用于生成短标题、提交说明与分支摘要，无需启动完整 Agent 会话。",
                  en: "Writes short titles, commit summaries, and branch captions without starting a full agent.",
                },
                locale,
              )}
            </div>
          </div>
          <Switch checked={textGenEnabled} onCheckedChange={setTextGenEnabled} />
        </div>
        <div data-sp="settings-row">
          <div>
            <div data-sp="settings-row-title">
              {pick({ zh: "Pi 原生空闲整理", en: "Pi native idle compaction" }, locale)}
            </div>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "会话空闲时按阈值整理长上下文；切换项目段交接保持零额外模型调用。",
                  en: "Compacts long idle sessions natively; project segment handoffs make zero extra model calls.",
                },
                locale,
              )}
            </div>
          </div>
          <Switch checked={idleCompact} onCheckedChange={setIdleCompact} />
        </div>
      </div>
    </div>
  );
}
