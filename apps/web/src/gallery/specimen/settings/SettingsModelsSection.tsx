import { useId, useState } from "react";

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
} from "../composer/modelCatalog";
import { ProviderMark } from "../composer/ProviderMarks";
import { pick, type SpecimenLocale } from "../specimenData";

function capabilitySummary(model: SpecimenModelEntry, locale: SpecimenLocale): string[] {
  const tags: string[] = [];
  if (model.supportsFastMode) tags.push(pick({ zh: "快速模式", en: "Fast mode" }, locale));
  if (!model.isCustom) {
    const levels = model.effortLevels.length;
    tags.push(
      pick(
        levels > 0
          ? { zh: `${levels} 档推理`, en: `${levels} levels` }
          : { zh: "无推理档位", en: "No reasoning" },
        locale,
      ),
    );
  }
  return tags;
}

function groupCatalogForSettings(
  models: readonly SpecimenModelEntry[],
  favoriteSet: ReadonlySet<string>,
  hiddenSet: ReadonlySet<string>,
) {
  const hidden = models.filter((entry) => hiddenSet.has(entry.slug));
  const available = models.filter((entry) => !hiddenSet.has(entry.slug));
  const favorites = available.filter((entry) => favoriteSet.has(entry.slug));
  const visible = available.filter((entry) => !favoriteSet.has(entry.slug));
  return { favorites, visible, hidden };
}

function ModelCatalog({
  models,
  locale,
}: {
  readonly models: SpecimenModelStore;
  readonly locale: SpecimenLocale;
}) {
  const [filter, setFilter] = useState("");
  const [isAddingCustom, setIsAddingCustom] = useState(false);
  const [customSlug, setCustomSlug] = useState("");
  const [customError, setCustomError] = useState<"empty" | "duplicate" | null>(null);
  const customErrorId = useId();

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

  const submitCustomModel = () => {
    const trimmed = customSlug.trim();
    if (!trimmed) {
      setCustomError("empty");
      return;
    }
    if (models.catalog.some((entry) => entry.slug === trimmed)) {
      setCustomError("duplicate");
      return;
    }
    models.onAddCustomModel(trimmed);
    setCustomSlug("");
    setFilter("");
    setCustomError(null);
    setIsAddingCustom(false);
  };

  const renderModelGroup = (heading: string, items: readonly SpecimenModelEntry[]) => {
    if (items.length === 0) return null;
    return (
      <div data-sp="pm-group">
        <h4 data-sp="pm-group-label">{heading}</h4>
        {items.map((model, groupIndex) => {
          const isFav = favoriteSet.has(model.slug);
          const isHidden = hiddenSet.has(model.slug);
          const caps = capabilitySummary(model, locale);
          const modelIndex = models.catalog.indexOf(model);
          const moveWithinGroup = (direction: -1 | 1) => {
            const target = items[groupIndex + direction];
            if (!target) return;
            const steps = Math.abs(models.catalog.indexOf(target) - modelIndex);
            for (let step = 0; step < steps; step++) models.onMoveModel(model.slug, direction);
          };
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
                aria-pressed={isFav}
                aria-label={pick(
                  { zh: `收藏 ${model.name}`, en: `Favorite ${model.name}` },
                  locale,
                )}
                onClick={() => models.onToggleFavorite(model.slug)}
              >
                <Star aria-hidden size={13} weight={isFav ? "fill" : "regular"} />
              </button>
              <span data-sp="pm-identity">
                <ProviderMark id={model.subProvider} size={13} />
                <span data-sp="pm-name-stack">
                  <span data-sp="pm-name">{model.name}</span>
                  <code data-sp="pm-slug">{model.slug}</code>
                </span>
              </span>
              <span data-sp="pm-caps">
                {caps.map((tag) => (
                  <span key={tag} data-sp="pm-tag">
                    {tag}
                  </span>
                ))}
                {model.isCustom ? (
                  <span data-sp="pm-tag">{pick({ zh: "自定义", en: "Custom" }, locale)}</span>
                ) : null}
              </span>
              <span data-sp="pm-actions">
                {!normalizedFilter ? (
                  <>
                    <button
                      type="button"
                      data-sp="pm-micro-btn"
                      disabled={groupIndex === 0}
                      aria-label={pick(
                        { zh: `上移 ${model.name}`, en: `Move ${model.name} up` },
                        locale,
                      )}
                      onClick={() => moveWithinGroup(-1)}
                    >
                      <ArrowUp aria-hidden size={12} />
                    </button>
                    <button
                      type="button"
                      data-sp="pm-micro-btn"
                      disabled={groupIndex === items.length - 1}
                      aria-label={pick(
                        { zh: `下移 ${model.name}`, en: `Move ${model.name} down` },
                        locale,
                      )}
                      onClick={() => moveWithinGroup(1)}
                    >
                      <ArrowDown aria-hidden size={12} />
                    </button>
                  </>
                ) : null}
                {model.isCustom ? (
                  <button
                    type="button"
                    data-sp="pm-micro-btn"
                    aria-label={pick(
                      {
                        zh: `移除自定义模型 ${model.name}`,
                        en: `Remove custom model ${model.name}`,
                      },
                      locale,
                    )}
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
                    aria-label={pick(
                      {
                        zh: `在模型选择器中显示 ${model.name}`,
                        en: `Show ${model.name} in the model picker`,
                      },
                      locale,
                    )}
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
    <div data-sp="settings-card">
      <div data-sp="pi-subhead-bar">
        <h3>{pick({ zh: "模型目录", en: "Model catalog" }, locale)}</h3>
        <span data-sp="pm-summary" role="status">
          {pick(
            {
              zh: `${models.catalog.length} 个模型 · ${models.favoriteSlugs.length} 个收藏 · ${hiddenBuiltInCount} 个隐藏`,
              en: `${models.catalog.length} models · ${models.favoriteSlugs.length} favorites · ${hiddenBuiltInCount} hidden`,
            },
            locale,
          )}
        </span>
      </div>
      <div data-sp="pi-subsection">
        <div data-sp="pm-toolbar">
          <div data-sp="pm-filter-wrap">
            <MagnifyingGlass aria-hidden size={13} />
            <input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={pick({ zh: "按名称或标识筛选…", en: "Filter by name or slug…" }, locale)}
              aria-label={pick({ zh: "筛选模型", en: "Filter models" }, locale)}
              spellCheck={false}
            />
          </div>
          <Button size="xs" variant="ghost-muted" onClick={models.onBulkToggleHidden}>
            {pick(
              allHidden
                ? { zh: "显示全部内置模型", en: "Show all built-in models" }
                : { zh: "隐藏全部内置模型", en: "Hide all built-in models" },
              locale,
            )}
          </Button>
          <Button
            size="xs"
            variant="outline"
            aria-expanded={isAddingCustom}
            onClick={() => {
              setIsAddingCustom(!isAddingCustom);
              setCustomError(null);
            }}
          >
            <Plus aria-hidden size={12} />
            {pick({ zh: "添加自定义模型", en: "Add custom model" }, locale)}
          </Button>
        </div>
        {isAddingCustom ? (
          <form
            data-sp="pm-custom-form"
            onSubmit={(event) => {
              event.preventDefault();
              submitCustomModel();
            }}
          >
            <input
              type="text"
              value={customSlug}
              onChange={(event) => {
                setCustomSlug(event.target.value);
                setCustomError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setIsAddingCustom(false);
                  setCustomError(null);
                }
              }}
              placeholder="provider/model-id"
              aria-label={pick({ zh: "自定义模型标识", en: "Custom model slug" }, locale)}
              aria-invalid={customError !== null}
              aria-describedby={customError ? customErrorId : undefined}
              spellCheck={false}
            />
            <Button size="xs" variant="outline" type="submit">
              <Check aria-hidden size={12} />
              {pick({ zh: "添加", en: "Add" }, locale)}
            </Button>
          </form>
        ) : null}
        {customError ? (
          <p id={customErrorId} data-sp="pm-error" role="alert">
            {pick(
              customError === "empty"
                ? {
                    zh: "请输入 Pi 配置中的模型标识。",
                    en: "Enter a model slug from your Pi configuration.",
                  }
                : { zh: "该模型已在目录中。", en: "That model is already in the catalog." },
              locale,
            )}
          </p>
        ) : null}
        <div data-sp="pm-list" data-testid="specimen-settings-model-list">
          {filteredCatalog.length === 0 ? (
            <div data-sp="mp-empty" role="status">
              {pick({ zh: "没有匹配的模型。", en: "No models match." }, locale)}
            </div>
          ) : (
            <>
              {renderModelGroup(pick({ zh: "收藏", en: "Favorites" }, locale), favorites)}
              {renderModelGroup(pick({ zh: "全部", en: "All" }, locale), visible)}
              {renderModelGroup(pick({ zh: "已隐藏", en: "Hidden" }, locale), hidden)}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ProviderCredentials({
  locale,
  isDefault,
}: {
  readonly locale: SpecimenLocale;
  readonly isDefault: boolean;
}) {
  const [revealedEmail, setRevealedEmail] = useState(false);
  const [customConnected, setCustomConnected] = useState(false);

  return (
    <div data-sp="pi-subsection">
      <div data-sp="pi-subhead">
        <h4>{pick({ zh: "供应商凭据", en: "Provider credentials" }, locale)}</h4>
      </div>
      <div data-sp="pi-auth-list">
        {INITIAL_SPECIMEN_SUB_PROVIDERS.map((account) => {
          const connected =
            account.id === "custom" ? customConnected : isDefault && account.connected;
          return (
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
                  {account.id === "anthropic" && connected ? (
                    <button
                      type="button"
                      data-sp="pi-redact-btn"
                      aria-label={pick({ zh: "显示登录邮箱", en: "Reveal sign-in email" }, locale)}
                      aria-pressed={revealedEmail}
                      onClick={() => setRevealedEmail(!revealedEmail)}
                    >
                      <code>{revealedEmail ? "mira-demo@example.com" : "mi•••@example.com"}</code>
                      {revealedEmail ? (
                        <EyeSlash aria-hidden size={12} />
                      ) : (
                        <Eye aria-hidden size={12} />
                      )}
                    </button>
                  ) : account.id === "custom" ? (
                    <code>http://localhost:11434/v1</code>
                  ) : connected ? (
                    <code>
                      {account.id === "openai" ? "keychain://openai-main" : "GEMINI_API_KEY"}
                    </code>
                  ) : (
                    pick({ zh: "由 Pi 配置凭据", en: "Credentials configured through Pi" }, locale)
                  )}
                </div>
              </div>
              <div data-sp="pi-auth-controls">
                <span data-sp="settings-status" data-connected={connected || undefined}>
                  <span aria-hidden data-part="dot" />
                  {pick(
                    connected
                      ? { zh: "已连接", en: "Connected" }
                      : { zh: "未连接", en: "Disconnected" },
                    locale,
                  )}
                </span>
                {account.id === "custom" ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setCustomConnected(!customConnected)}
                  >
                    {pick(
                      connected ? { zh: "断开", en: "Disconnect" } : { zh: "连接", en: "Connect" },
                      locale,
                    )}
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PiRuntimeCard({
  instance,
  locale,
}: {
  readonly instance: number;
  readonly locale: SpecimenLocale;
}) {
  const starter = instance === 1;
  const [enabled, setEnabled] = useState(true);
  const [showLaunch, setShowLaunch] = useState(false);
  const [binaryPath, setBinaryPath] = useState("pi");
  const [launchArgs, setLaunchArgs] = useState("");
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const launchId = useId();

  return (
    <div data-sp="settings-card">
      <div data-sp="pi-card-header">
        <div data-sp="pi-card-title-group">
          <span data-sp="pi-brand-badge">
            <ProviderMark id="pi" size={18} />
          </span>
          <div>
            <h3 data-sp="settings-row-title">
              {pick(
                starter
                  ? { zh: "本地 Pi", en: "Local Pi" }
                  : { zh: `Pi 实例 ${instance}`, en: `Pi instance ${instance}` },
                locale,
              )}
              {starter ? <code data-sp="settings-code">v1.6.0</code> : null}
            </h3>
            <div data-sp="settings-row-desc" role="status">
              <span
                data-sp="settings-status"
                data-connected={enabled && starter ? true : undefined}
              >
                <span aria-hidden data-part="dot" />
                {pick(
                  !enabled
                    ? { zh: "已停用", en: "Disabled" }
                    : starter
                      ? { zh: "就绪", en: "Ready" }
                      : { zh: "待配置", en: "Set up required" },
                  locale,
                )}
              </span>
              {refreshedAt ? (
                <span data-sp="pi-check-time">
                  {pick({ zh: "已刷新预览", en: "Preview refreshed" }, locale)} ·{" "}
                  {refreshedAt.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}
                </span>
              ) : null}
            </div>
          </div>
        </div>
        <div data-sp="pi-card-actions">
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={!enabled}
            onClick={() => setRefreshedAt(new Date())}
          >
            <ArrowClockwise aria-hidden size={13} />
            {pick({ zh: "刷新", en: "Refresh" }, locale)}
          </Button>
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label={pick({ zh: "启用 Pi 实例", en: "Enable Pi instance" }, locale)}
          />
        </div>
      </div>
      <div hidden={!enabled}>
        <ProviderCredentials locale={locale} isDefault={starter} />
      </div>
      <div data-sp="pi-subsection">
        <div data-sp="pi-subhead">
          <h4>{pick({ zh: "Pi 启动设置", en: "Pi launch settings" }, locale)}</h4>
          <button
            type="button"
            data-sp="pi-inline-link"
            aria-expanded={showLaunch}
            aria-controls={launchId}
            onClick={() => setShowLaunch(!showLaunch)}
          >
            {pick(
              showLaunch ? { zh: "收起", en: "Collapse" } : { zh: "展开", en: "Expand" },
              locale,
            )}
          </button>
        </div>
        <div id={launchId} data-sp="pi-advanced-grid" hidden={!showLaunch}>
          <label data-sp="pi-field">
            <span>
              {pick({ zh: "可执行文件路径", en: "Binary path" }, locale)} <code>binaryPath</code>
            </span>
            <input
              value={binaryPath}
              onChange={(event) => setBinaryPath(event.target.value)}
              placeholder="pi"
              spellCheck={false}
            />
          </label>
          <label data-sp="pi-field">
            <span>
              {pick({ zh: "附加启动参数", en: "Additional launch arguments" }, locale)}{" "}
              <code>launchArgs</code>
            </span>
            <input
              value={launchArgs}
              onChange={(event) => setLaunchArgs(event.target.value)}
              spellCheck={false}
            />
          </label>
        </div>
      </div>
    </div>
  );
}

export function SettingsModelsSection({
  models,
  locale,
}: {
  readonly models: SpecimenModelStore;
  readonly locale: SpecimenLocale;
}) {
  const [instanceCount, setInstanceCount] = useState(1);
  const [textGenEnabled, setTextGenEnabled] = useState(false);
  const [idleCompact, setIdleCompact] = useState(true);
  const textGenerators = pick({ zh: "文本生成器", en: "Text generators" }, locale);
  const compaction = pick({ zh: "Pi 原生空闲压缩", en: "Pi native idle compaction" }, locale);

  return (
    <div data-sp="settings-stack">
      <div data-sp="settings-head">
        <h2>{pick({ zh: "模型与连接", en: "Models & connections" }, locale)}</h2>
        <p>
          {pick(
            {
              zh: "Pi 是 Exodus 的唯一智能体运行时。用 Pi 配置供应商，并选择输入框里显示的模型。",
              en: "Pi is Exodus’s sole agent runtime. Configure providers through Pi and choose which models appear in the composer.",
            },
            locale,
          )}
        </p>
      </div>
      {Array.from({ length: instanceCount }, (_, index) => (
        <PiRuntimeCard key={index + 1} instance={index + 1} locale={locale} />
      ))}
      <div data-sp="pi-instance-add">
        <Button size="xs" variant="ghost-muted" onClick={() => setInstanceCount(instanceCount + 1)}>
          <Plus aria-hidden size={12} />
          {pick({ zh: "添加实例", en: "Add instance" }, locale)}
        </Button>
      </div>
      <ModelCatalog models={models} locale={locale} />
      <div data-sp="settings-card">
        <div data-sp="settings-row">
          <div>
            <h3 data-sp="settings-row-title">{textGenerators}</h3>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "按需起草提交说明和拉取请求。Main 的章节标题由你命名。",
                  en: "Draft commit messages and pull requests on demand. You name chapters in Main.",
                },
                locale,
              )}
            </div>
          </div>
          <Switch
            checked={textGenEnabled}
            onCheckedChange={setTextGenEnabled}
            aria-label={textGenerators}
          />
        </div>
        <div data-sp="settings-row">
          <div>
            <h3 data-sp="settings-row-title">{compaction}</h3>
            <div data-sp="settings-row-desc">
              {pick(
                {
                  zh: "提示缓存将过期时，Pi 在当前段内压缩上下文。切换项目可复用已有摘要。",
                  en: "Pi compacts context in the current segment before its prompt cache expires. Project handoffs can reuse the summary.",
                },
                locale,
              )}
            </div>
          </div>
          <Switch checked={idleCompact} onCheckedChange={setIdleCompact} aria-label={compaction} />
        </div>
      </div>
    </div>
  );
}
