import { motion } from "motion/react";
import { useRef, useState } from "react";

import { Check, MagnifyingGlass, Star } from "~/ui/icons";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import { pick, type SpecimenLocale } from "../specimenData";
import {
  INITIAL_SPECIMEN_SUB_PROVIDERS,
  resolveEffectiveEffort,
  resolveEffortBars,
  resolveModelBySlug,
  type SpecimenModelEntry,
  type SpecimenModelStore,
  type SubProviderId,
} from "./modelCatalog";
import { EffortBars, FastSpeedBolt, ProviderMark, type ProviderMarkId } from "./ProviderMarks";

type RailTabId = "favorites" | "pi" | SubProviderId;

const RAIL_SPRING = { type: "spring", duration: 0.2, bounce: 0 } as const;

const SUB_PROVIDER_LABELS: Readonly<Record<SubProviderId, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  custom: "Custom",
};

function groupVisibleModels(
  models: readonly SpecimenModelEntry[],
  tab: RailTabId,
  query: string,
  favoriteSet: ReadonlySet<string>,
): readonly {
  readonly id: string;
  readonly heading: string | null;
  readonly items: readonly SpecimenModelEntry[];
}[] {
  const trimmed = query.trim().toLowerCase();
  const matching = trimmed
    ? models.filter(
        (entry) =>
          entry.name.toLowerCase().includes(trimmed) ||
          entry.slug.toLowerCase().includes(trimmed) ||
          SUB_PROVIDER_LABELS[entry.subProvider].toLowerCase().includes(trimmed),
      )
    : tab === "favorites"
      ? models.filter((entry) => favoriteSet.has(entry.slug))
      : tab === "pi"
        ? models
        : models.filter((entry) => entry.subProvider === tab);

  if (tab === "favorites" && !trimmed) {
    return [{ id: "favorites", heading: null, items: matching }];
  }
  if (tab !== "pi" && !trimmed) {
    return [{ id: tab, heading: null, items: matching }];
  }
  const order: readonly SubProviderId[] = ["anthropic", "openai", "google", "custom"];
  return order
    .map((subId) => ({
      id: subId,
      heading: SUB_PROVIDER_LABELS[subId],
      items: matching.filter((entry) => entry.subProvider === subId),
    }))
    .filter((group) => group.items.length > 0);
}

/**
 * Unified T3 Code model & reasoning picker adapted to Exodus's Pi-only runtime:
 * - Single borderless trigger: [Provider mark] [Model name] [Effort bars / label] [Fast bolt]
 * - Docked 2-column popover: left favorites/sub-provider rail, searchable model list with live stars,
 *   right docked reasoning effort radio column, and bottom speed + Main/Fork scope footer.
 */
export function SpecimenModelPicker({
  models,
  locale,
  recipientName,
  scope = "main",
  onOpenSettings,
}: {
  readonly models: SpecimenModelStore;
  readonly locale: SpecimenLocale;
  readonly recipientName: string;
  readonly scope?: "main" | "fork";
  readonly onOpenSettings?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [railTab, setRailTab] = useState<RailTabId>("favorites");
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const favoriteSet = new Set(models.favoriteSlugs);
  const hiddenSet = new Set(models.hiddenSlugs);
  const activeModel = resolveModelBySlug(models.catalog, models.activeSlug);
  const activeEffort = resolveEffectiveEffort(activeModel, models.effortId);
  const effortBars = resolveEffortBars(activeModel, activeEffort);
  const visibleCatalog = models.catalog.filter(
    (entry) => entry.isCustom || !hiddenSet.has(entry.slug) || entry.slug === activeModel.slug,
  );
  const groups = groupVisibleModels(visibleCatalog, railTab, query, favoriteSet);

  const railEntries: readonly {
    readonly id: RailTabId;
    readonly icon: ProviderMarkId | "favorites";
    readonly title: string;
    readonly offline?: boolean;
  }[] = [
    {
      id: "favorites",
      icon: "favorites",
      title: pick({ zh: "收藏模型", en: "Favorites" }, locale),
    },
    { id: "pi", icon: "pi", title: pick({ zh: "Pi 全部模型", en: "All Pi models" }, locale) },
    ...INITIAL_SPECIMEN_SUB_PROVIDERS.map((provider) => ({
      id: provider.id as RailTabId,
      icon: provider.id as ProviderMarkId,
      title: provider.connected
        ? provider.name
        : `${provider.name} · ${pick({ zh: "未连接", en: "Offline" }, locale)}`,
      offline: !provider.connected,
    })),
  ];

  const triggerEffortText = activeEffort
    ? effortBars?.namedOnly || models.effortDisplay === "label"
      ? pick(activeEffort.name, locale)
      : null
    : null;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            data-sp="model-trigger"
            data-testid="specimen-model-picker-trigger"
            aria-label={`${activeModel.name}${activeEffort ? `, ${pick(activeEffort.name, locale)}` : ""}`}
          />
        }
      >
        <span data-sp="model-trigger-inner">
          <ProviderMark id={activeModel.subProvider} size={14} />
          <span data-sp="model-trigger-name">{activeModel.name}</span>
          {activeEffort || (activeModel.supportsFastMode && models.fastMode) ? (
            <span data-sp="model-trigger-suffix">
              {triggerEffortText ? (
                <span>{triggerEffortText}</span>
              ) : effortBars ? (
                <EffortBars count={effortBars.count} filled={effortBars.filled} />
              ) : null}
              {activeModel.supportsFastMode && models.fastMode ? <FastSpeedBolt /> : null}
            </span>
          ) : null}
        </span>
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        side="top"
        sideOffset={8}
        padding="none"
        initialFocus={searchRef}
        data-sp="model-popover"
        data-testid="specimen-model-picker-popover"
      >
        <div data-sp="mp-shell">
          <div data-sp="mp-columns">
            <div
              role="toolbar"
              aria-orientation="vertical"
              aria-label={pick({ zh: "提供商", en: "Providers" }, locale)}
              data-sp="mp-rail"
            >
              {railEntries.map((entry, index) => {
                const selected = railTab === entry.id;
                return (
                  <div key={entry.id} data-sp="mp-rail-slot">
                    {index === 1 ? <div data-sp="mp-rail-sep" aria-hidden /> : null}
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            data-sp="mp-rail-btn"
                            aria-label={entry.title}
                            aria-pressed={selected}
                            data-offline={entry.offline || undefined}
                            onClick={() => {
                              setRailTab(entry.id);
                              setQuery("");
                            }}
                          />
                        }
                      >
                        {selected ? (
                          <motion.span
                            aria-hidden
                            layoutId="specimen-mp-rail-indicator"
                            data-sp="mp-rail-indicator"
                            transition={RAIL_SPRING}
                          />
                        ) : null}
                        {entry.icon === "favorites" ? (
                          <Star aria-hidden size={16} weight={selected ? "fill" : "regular"} />
                        ) : (
                          <ProviderMark id={entry.icon} size={16} />
                        )}
                      </TooltipTrigger>
                      <TooltipPopup side="left" sideOffset={8}>
                        {entry.title}
                      </TooltipPopup>
                    </Tooltip>
                  </div>
                );
              })}
            </div>

            <div data-sp="mp-list-col">
              <div data-sp="mp-search-wrap">
                <MagnifyingGlass aria-hidden size={14} />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={pick({ zh: "搜索模型…", en: "Search models…" }, locale)}
                  aria-label={pick({ zh: "搜索模型", en: "Search models" }, locale)}
                  data-sp="mp-search"
                />
              </div>
              <div
                data-sp="mp-list"
                role="listbox"
                aria-label={pick({ zh: "可选模型", en: "Models" }, locale)}
              >
                {groups.length === 0 ? (
                  <div data-sp="mp-empty">
                    {pick(
                      railTab === "favorites" && !query.trim()
                        ? { zh: "点击星标收藏常用模型", en: "Star models to pin them here" }
                        : { zh: "没有匹配的模型", en: "No matching models" },
                      locale,
                    )}
                  </div>
                ) : (
                  groups.map((group) => (
                    <div key={group.id} data-sp="mp-group">
                      {group.heading ? <div data-sp="mp-group-head">{group.heading}</div> : null}
                      {group.items.map((item) => {
                        const selected = item.slug === activeModel.slug;
                        const isFav = favoriteSet.has(item.slug);
                        return (
                          <div
                            key={item.slug}
                            role="option"
                            aria-selected={selected}
                            data-sp="mp-row"
                            data-selected={selected || undefined}
                            onClick={() => models.onSelectModel(item.slug)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                models.onSelectModel(item.slug);
                              }
                            }}
                            tabIndex={0}
                          >
                            <ProviderMark id={item.subProvider} size={14} />
                            <span data-sp="mp-row-name">{item.name}</span>
                            {selected ? <Check aria-hidden size={13} weight="bold" /> : null}
                            {item.badge === "new" ? (
                              <span data-sp="mp-badge-new">
                                {pick({ zh: "新", en: "NEW" }, locale)}
                              </span>
                            ) : null}
                            <span data-sp="mp-row-ctx">{item.contextWindow}</span>
                            <button
                              type="button"
                              data-sp="mp-star"
                              data-fav={isFav || undefined}
                              aria-label={pick(
                                isFav
                                  ? { zh: "取消收藏", en: "Remove from favorites" }
                                  : { zh: "加入收藏", en: "Add to favorites" },
                                locale,
                              )}
                              onClick={(event) => {
                                event.stopPropagation();
                                models.onToggleFavorite(item.slug);
                              }}
                            >
                              <Star aria-hidden size={12} weight={isFav ? "fill" : "regular"} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>

            <div data-sp="mp-effort-col">
              <div data-sp="mp-effort-head">
                <span>{pick({ zh: "推理强度", en: "Effort" }, locale)}</span>
                <span data-sp="mp-effort-model">{activeModel.shortName}</span>
              </div>
              <div data-sp="mp-effort-body">
                {activeModel.effortLevels.length > 0 ? (
                  <div
                    role="radiogroup"
                    aria-label={pick({ zh: "推理强度", en: "Reasoning effort" }, locale)}
                    data-sp="mp-effort-list"
                  >
                    {activeModel.effortLevels.map((level) => {
                      const checked = activeEffort?.id === level.id;
                      return (
                        <Tooltip key={level.id}>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                role="radio"
                                aria-checked={checked}
                                data-sp="mp-effort-row"
                                onClick={() => models.onSelectEffort(level.id)}
                              />
                            }
                          >
                            <span data-sp="mp-effort-label">{pick(level.name, locale)}</span>
                            {checked ? (
                              <Check aria-hidden size={13} weight="bold" />
                            ) : level.isDefault ? (
                              <span data-sp="mp-default-tag">
                                {pick({ zh: "默认", en: "Default" }, locale)}
                              </span>
                            ) : null}
                          </TooltipTrigger>
                          <TooltipPopup side="right" sideOffset={8}>
                            {pick(level.description, locale)}
                          </TooltipPopup>
                        </Tooltip>
                      );
                    })}
                  </div>
                ) : (
                  <div data-sp="mp-no-effort">
                    {pick({ zh: "该模型无推理档位", en: "No effort levels" }, locale)}
                  </div>
                )}
                <div data-sp="mp-option-meta">
                  <span>{pick({ zh: "上下文窗口", en: "Context window" }, locale)}</span>
                  <strong>{activeModel.contextWindow}</strong>
                </div>
              </div>
            </div>
          </div>

          <div data-sp="mp-footer">
            {activeModel.supportsFastMode ? (
              <div
                role="radiogroup"
                aria-label={pick({ zh: "响应速度", en: "Response speed" }, locale)}
                data-sp="mp-speed"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={!models.fastMode}
                  data-checked={!models.fastMode || undefined}
                  onClick={() => models.onFastModeChange(false)}
                >
                  {pick({ zh: "标准", en: "Standard" }, locale)}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={models.fastMode}
                  data-checked={models.fastMode || undefined}
                  onClick={() => models.onFastModeChange(true)}
                >
                  <FastSpeedBolt />
                  {pick({ zh: "快速", en: "Fast" }, locale)}
                </button>
              </div>
            ) : (
              <span data-sp="mp-footer-note">
                {pick({ zh: "由 Pi 运行时托管", en: "Managed by Pi runtime" }, locale)}
              </span>
            )}
            <span data-sp="mp-footer-scope">
              {scope === "fork"
                ? pick({ zh: "仅覆盖当前分支", en: "This branch only" }, locale)
                : pick(
                    { zh: "同步为 {name} 默认", en: "Updates {name}'s default" },
                    locale,
                  ).replace("{name}", recipientName)}
            </span>
            {onOpenSettings ? (
              <button
                type="button"
                data-sp="mp-footer-link"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
              >
                {pick({ zh: "模型设置", en: "Manage" }, locale)}
              </button>
            ) : null}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
