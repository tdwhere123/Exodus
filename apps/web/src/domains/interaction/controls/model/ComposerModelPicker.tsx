import type { PiModelSelection, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, useRef } from "react";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { CaretDown, Check, Gear, Lightning, MagnifyingGlass, Star } from "~/ui/icons";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { Menu, MenuPopup, MenuTrigger, MenuRadioGroup, MenuRadioButton } from "~/ui/overlays/menu";
import { ReasoningEffortSlider } from "~/ui/motion/ReasoningEffortSlider";
import { EffortGlyph, resolveEffortGlyph } from "./EffortGlyph";
import { buildComposerScopeModelSelection } from "../../composer/composerSendState";
import type {
  ComposerEffortDisplayMode,
  ComposerModelEffortOption,
  ComposerModelFavorite,
  ComposerModelOption,
  ComposerModelSummary,
  ComposerTargetBinding,
} from "../../composer/composerTypes";
function resolveComposerEffortDisplay(
  effortLevels: readonly ComposerModelEffortOption[],
  currentEffort: string | null,
  effortDisplay: ComposerEffortDisplayMode,
) {
  if (!currentEffort) return null;
  const matchedLevel = effortLevels.find((level) => level.id === currentEffort);
  if (!matchedLevel) return null;
  const label = matchedLevel.label;
  if (effortDisplay === "dots" || effortDisplay === "bars") {
    const glyph = resolveEffortGlyph({ options: effortLevels }, currentEffort);
    if (glyph && !glyph.special) {
      return { kind: "glyph" as const, count: glyph.count, filled: glyph.filled, label };
    }
  }
  return { kind: "label" as const, label };
}

function matchesModelSearch(option: ComposerModelOption, normalizedQuery: string): boolean {
  if (normalizedQuery.length === 0) return true;
  return (
    option.label.toLowerCase().includes(normalizedQuery) ||
    option.model.toLowerCase().includes(normalizedQuery) ||
    (option.providerLabel?.toLowerCase().includes(normalizedQuery) ?? false) ||
    (option.subProvider?.toLowerCase().includes(normalizedQuery) ?? false)
  );
}

export function ComposerModelPicker({
  target,
  summary,
  effortDisplay = "label",
  favorites = [],
  disabled,
  open: controlledOpen,
  onOpenChange,
  onSelectModel,
  onToggleFavorite,
  onManageModels,
}: {
  readonly target: ComposerTargetBinding;
  readonly summary: ComposerModelSummary;
  readonly effortDisplay?: ComposerEffortDisplayMode | undefined;
  readonly favorites?: readonly ComposerModelFavorite[] | undefined;
  readonly disabled: boolean;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onSelectModel: (selection: PiModelSelection | null) => void | Promise<void>;
  readonly onToggleFavorite?: ((instanceId: ProviderInstanceId, model: string) => void) | undefined;
  readonly onManageModels?: (() => void) | undefined;
}) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const [searchQuery, setSearchQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [updatingFork, setUpdatingFork] = useState(false);
  const readOnly = disabled || (target.kind === "fork" && target.canUpdateModelOverride === false);
  const updateDisabled = readOnly || updatingFork;
  const selectModel = async (selection: PiModelSelection | null) => {
    if (updateDisabled) return;
    if (target.kind === "fork") setUpdatingFork(true);
    await Promise.resolve()
      .then(() => onSelectModel(selection))
      .finally(() => {
        if (target.kind === "fork") setUpdatingFork(false);
      });
  };
  const [optimisticEffort, setOptimisticEffort] = useState<{
    readonly modelKey: string;
    readonly baseEffort: string | null;
    readonly pending: string | null;
  }>({ modelKey: "", baseEffort: null, pending: null });

  const options = summary.options ?? [];
  const activeOption = options.find(
    (option) =>
      option.model === summary.selection?.model &&
      option.instanceId === summary.selection?.instanceId,
  );
  const effortLevels =
    summary.selection !== null ? (activeOption?.effortLevels ?? summary.effortLevels ?? []) : [];
  const committedEffort = summary.effortLabel ?? summary.selection?.effort ?? null;
  const activeModelKey = `${summary.selection?.instanceId ?? ""}:${summary.selection?.model ?? ""}`;
  const activeOptimisticEffort =
    optimisticEffort.pending !== null &&
    optimisticEffort.modelKey === activeModelKey &&
    optimisticEffort.baseEffort === committedEffort &&
    optimisticEffort.pending !== committedEffort &&
    effortLevels.some((level) => level.id === optimisticEffort.pending)
      ? optimisticEffort.pending
      : null;
  const currentEffort = activeOptimisticEffort ?? committedEffort;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- clears stale optimistic effort if model update command fails
  useEffect(() => {
    if (activeOptimisticEffort === null) return;
    const timeoutId = window.setTimeout(() => {
      setOptimisticEffort((current) =>
        current.pending === activeOptimisticEffort
          ? { modelKey: activeModelKey, baseEffort: committedEffort, pending: null }
          : current,
      );
    }, 2500);
    return () => window.clearTimeout(timeoutId);
  }, [activeModelKey, activeOptimisticEffort, committedEffort]);

  const effectiveEffortDisplay = summary.effortDisplay ?? effortDisplay;
  const effortLabelText = gt("Effort");
  const effortPresentation =
    summary.selection !== null
      ? resolveComposerEffortDisplay(effortLevels, currentEffort, effectiveEffortDisplay)
      : null;
  const activeBrand = resolveProviderMarkId(
    [summary.selection?.model, summary.modelLabel, activeOption?.subProvider]
      .filter(Boolean)
      .join(" "),
  );

  const favoriteKeySet = new Set(favorites.map((fav) => `${fav.provider}:${fav.model}`));
  const isFavorite = (option: ComposerModelOption) =>
    favoriteKeySet.has(`${option.instanceId}:${option.model}`);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredOptions = options.filter((option) => matchesModelSearch(option, normalizedQuery));
  const favoritedOptions = filteredOptions.filter(isFavorite);
  const regularOptions = filteredOptions.filter((option) => !isFavorite(option));
  const orderedVisibleOptions = [...favoritedOptions, ...regularOptions];
  const selectOption = (option: ComposerModelOption) => {
    const same =
      option.instanceId === summary.selection?.instanceId &&
      option.model === summary.selection.model;
    const effort = same ? summary.selection.effort : null;
    const next = buildComposerScopeModelSelection(summary.selection, {
      instanceId: option.instanceId,
      model: option.model,
      effort,
    });
    if (next) void selectModel(next);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
    if (!nextOpen) {
      setSearchQuery("");
    }
  };
  if (open && readOnly) handleOpenChange(false);

  const renderOptionRow = (option: ComposerModelOption) => {
    const selected =
      summary.selection?.model === option.model &&
      summary.selection?.instanceId === option.instanceId;

    const starred = isFavorite(option);
    const hasEffort = (option.effortLevels?.length ?? 0) > 0;
    return (
      <div key={`${option.instanceId}:${option.model}`} data-slot="composer-model-row">
        <MenuRadioButton
          value={JSON.stringify([option.instanceId, option.model])}
          closeOnClick={false}
          data-slot="composer-model-option"
          disabled={updateDisabled}

          onClick={() => selectOption(option)}
        >
          <span data-slot="composer-model-option-lead">
            <ProviderMark
              id={resolveProviderMarkId(
                [option.model, option.label, option.subProvider].filter(Boolean).join(" "),
              )}
              size={14}
            />
            <span data-slot="composer-model-option-name">{option.label}</span>
          </span>
          <span data-slot="composer-model-option-trail">
            {option.supportsFastMode ? (
              <Lightning
                size={12}
                weight="fill"
                aria-label={gt("Fast mode supported")}
                data-slot="composer-model-capability"
              />
            ) : null}
            {hasEffort ? (
              <span
                data-slot="composer-model-capability-tag"
                aria-label={gt("Supports reasoning effort")}
              >
                <EffortGlyph count={3} filled={2} size="xs" />
              </span>
            ) : null}
            {selected ? <Check size={12.5} weight="bold" /> : null}
          </span>
        </MenuRadioButton>
        {onToggleFavorite ? (
          <button
            type="button"
            data-slot="composer-model-star"
            data-starred={starred ? "true" : undefined}
            aria-label={
              starred
                ? gt("Remove {model} from favorites", { model: option.label })
                : gt("Add {model} to favorites", { model: option.label })
            }
            aria-pressed={starred}
            onClick={(event) => {
              event.stopPropagation();
              onToggleFavorite(option.instanceId, option.model);
            }}
          >
            <Star size={12} weight={starred ? "fill" : "regular"} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <Menu
      open={open}
      modal={false}
      onOpenChangeComplete={(shown) => {
        if (shown) searchRef.current?.focus();
      }}
      onOpenChange={handleOpenChange}
    >
      <MenuTrigger
        aria-label={gt("Choose model and effort")}

        data-slot="composer-model-trigger"
        disabled={readOnly}
      >
        {summary.selection?.model ? <ProviderMark id={activeBrand} size={14} /> : null}
        <span data-slot="composer-model-label">{summary.modelLabel}</span>
        {effortPresentation ? (
          <span
            data-slot="composer-model-effort"
            data-effort-display={effortPresentation.kind === "glyph" ? "dots" : "label"}
          >
            {effortPresentation.kind === "glyph" ? (
              <>
                <EffortGlyph
                  count={effortPresentation.count}
                  filled={effortPresentation.filled}
                  size="xs"
                />
                <span className="sr-only">{effortPresentation.label}</span>
              </>
            ) : (
              <>
                <span aria-hidden="true" data-slot="composer-model-sep">
                  {" · "}
                </span>
                {effortPresentation.label}
              </>
            )}
          </span>
        ) : null}
        <CaretDown size={10} data-slot="composer-model-chevron" data-open={open || undefined} />
      </MenuTrigger>
      <MenuPopup
        width="content"
        aria-label={gt("Models")}
        align="end"
        padding="none"
        side="top"
        sideOffset={8}
      >
        <div data-slot="composer-model-popover">
          {options.length > 0 ? (
            <>
              <div data-slot="composer-model-search">
                <MagnifyingGlass size={13} aria-hidden="true" />
                <input
                  type="search"
                  data-slot="composer-model-search-input"
                  value={searchQuery}
                  ref={searchRef}
                  onChange={(event) => setSearchQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Escape" ||
                      event.key === "ArrowDown" ||
                      event.key === "ArrowUp"
                    )
                      return;
                    event.stopPropagation();
                    const first = orderedVisibleOptions[0];
                    if (
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing &&
                      normalizedQuery &&
                      first
                    ) {
                      event.preventDefault();
                      selectOption(first);
                    }
                  }}
                  placeholder={gt("Search models…")}
                  aria-label={gt("Search models")}
                />
              </div>
              <MenuRadioGroup
                data-slot="composer-model-list"
                value={JSON.stringify([summary.selection?.instanceId, summary.selection?.model])}
              >
                <div className="sr-only">
                  <T>Model</T>
                </div>
                {orderedVisibleOptions.length === 0 ? (
                  <div data-slot="composer-model-empty">
                    <T>No matching models.</T>
                  </div>
                ) : (
                  <>
                    {favoritedOptions.length > 0 ? (
                      <>
                        <div data-slot="composer-model-group-label">
                          <T>Favorites</T>
                        </div>
                        {favoritedOptions.map(renderOptionRow)}
                        {regularOptions.length > 0 ? (
                          <div data-slot="composer-model-group-label">
                            <T>All models</T>
                          </div>
                        ) : null}
                      </>
                    ) : null}
                    {regularOptions.map(renderOptionRow)}
                  </>
                )}
              </MenuRadioGroup>
            </>
          ) : (
            <div data-slot="composer-model-empty">
              <T>No selectable models reported by connected providers.</T>
            </div>
          )}
          <AnimatePresence initial={false}>
            {summary.selection !== null && effortLevels.length > 0 ? (
              <motion.div
                key="composer-effort-tray"
                onKeyDown={(event) => {
                  if (event.key !== "Escape") event.stopPropagation();
                }}
                data-slot="composer-model-effort-collapse"
                initial={reducedMotion ? false : { height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
              >
                <ReasoningEffortSlider
                  key={activeModelKey}
                  levels={[{ id: "default", label: gt("Model default") }, ...effortLevels]}
                  value={currentEffort ?? "default"}
                  onValueChange={(nextEffortId) => {
                    if (target.kind !== "fork") {
                      setOptimisticEffort({
                        modelKey: activeModelKey,
                        baseEffort: committedEffort,
                        pending: nextEffortId,
                      });
                    }
                    const next = buildComposerScopeModelSelection(summary.selection, {
                      effort: nextEffortId === "default" ? null : nextEffortId,
                    });
                    if (next) void selectModel(next);
                  }}
                  title={<T>Effort</T>}
                  ariaLabel={effortLabelText}
                  disabled={updateDisabled}
                  stopRole="menuitemradio"
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
          {target.kind === "fork" && target.modelSource ? (
            <div data-slot="composer-model-fork">
              {summary.selection ? (
                <span data-slot="composer-fork-selection">
                  {summary.selection.model}
                  {summary.selection.effort ? ` (${summary.selection.effort})` : ""}
                </span>
              ) : null}
              {target.modelSource === "inherited" ? (
                <span>
                  <T>Using Bot default.</T>
                </span>
              ) : (
                <>
                  <span>
                    <T>Fork override</T>
                  </span>
                  <button
                    type="button"
                    data-slot="composer-model-manage"
                    disabled={updateDisabled}
                    onClick={() => {
                      handleOpenChange(false);
                      void selectModel(null);
                    }}
                  >
                    <T>Restore Bot default</T>
                  </button>
                </>
              )}
            </div>
          ) : null}
          <div data-slot="composer-model-footer">
            <div data-slot="composer-model-scope">
              {target.kind === "fork" ? (
                <T>Applies only to this Fork.</T>
              ) : (
                <T>Updates Bot default model.</T>
              )}
            </div>
            {onManageModels ? (
              <button
                type="button"
                data-slot="composer-model-manage"
                onClick={() => {
                  handleOpenChange(false);
                  onManageModels();
                }}
              >
                <Gear size={12} aria-hidden="true" />
                <span>
                  <T>Manage models…</T>
                </span>
              </button>
            ) : null}
          </div>
        </div>
      </MenuPopup>
    </Menu>
  );
}
