import type { PiModelSelection, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, type RefObject } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import {
  CaretDown,
  ChatCircleDots,
  Check,
  File,
  FolderSimple,
  Gear,
  GitFork,
  GitPullRequest,
  Lightning,
  MagnifyingGlass,
  Star,
  ComposerStop,
  TerminalWindow,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { ReasoningEffortSlider } from "~/ui/motion/ReasoningEffortSlider";

import { EffortGlyph, resolveEffortGlyph } from "../controls/model/EffortGlyph";
import { buildComposerScopeModelSelection } from "./composerSendState";
import type { ComposerTriggerCandidate } from "./composerTriggers";
import type {
  ComposerEffortDisplayMode,
  ComposerModelEffortOption,
  ComposerModelFavorite,
  ComposerModelOption,
  ComposerModelSummary,
  ComposerSendState,
  ComposerTargetBinding,
} from "./composerTypes";

function TargetIdentityIcon({ kind }: { readonly kind: ComposerTargetBinding["kind"] }) {
  switch (kind) {
    case "main":
      return <ChatCircleDots size={14} weight="duotone" />;
    case "fork":
      return <GitFork size={14} weight="duotone" />;
    case "room":
      return <UsersThree size={14} weight="duotone" />;
  }
}

export function SendStatusPill({ state }: { readonly state: ComposerSendState }) {
  if (state.phase === "idle" || state.phase === "accepted_running") return null;

  if (state.phase === "sending") {
    return (
      <span data-slot="composer-send-status" data-status="sending" role="status" aria-live="polite">
        <Spinner size="xs" tone="muted" />
        <T>Sending…</T>
      </span>
    );
  }

  if (state.phase === "accepted_queued") {
    return (
      <span data-slot="composer-send-status" data-status="queued" role="status" aria-live="polite">
        <T>Queued</T>
      </span>
    );
  }

  if (state.phase === "unknown") {
    return (
      <span data-slot="composer-send-status" data-status="unknown" role="status" aria-live="polite">
        <WarningCircle size={12} weight="fill" />
        {state.retryBlockedReason === "storage_write_failed" ? (
          <T>Send outcome uncertain. Could not save recovery state in browser storage to retry.</T>
        ) : (
          <T>Send outcome uncertain.</T>
        )}
      </span>
    );
  }

  return (
    <span data-slot="composer-send-status" data-status="error" role="status" aria-live="polite">
      <WarningCircle size={12} weight="fill" />
      {state.message ? (
        state.message
      ) : state.reason === "project_grant_required" ? (
        <T>Project access required.</T>
      ) : state.reason === "stale_pause_version" ? (
        <T>Queue pause changed. Review before sending.</T>
      ) : state.reason === "no_active_coordinator" ? (
        <T>No active coordinator. Choose a recipient to send.</T>
      ) : state.reason === "blocked_removed_recipient" ? (
        <T>Remove unavailable recipients before sending.</T>
      ) : state.reason === "blocked_invalid_recipient_selection" ? (
        <T>Remove invalid saved recipients or choose recipients before sending.</T>
      ) : state.reason === "attachment_upload_required" ? (
        <T>Finish uploading attachments before sending.</T>
      ) : state.reason === "storage_write_failed" ? (
        <T>Could not save recovery state in browser storage. Your message was not sent.</T>
      ) : state.reason === "thread_loading" ? (
        <T>Loading conversation state…</T>
      ) : state.reason === "thread_unavailable" ? (
        <T>Conversation state unavailable. Try again after reconnecting.</T>
      ) : state.reason === "effort_unavailable" ? (
        <T>This effort is not supported for this model in the current workspace.</T>
      ) : state.reason === "model_unavailable" ? (
        <T>This model is not ready: the model is unavailable.</T>
      ) : state.reason === "provider_unavailable" ? (
        <T>This model is not ready: the provider is unavailable.</T>
      ) : state.reason === "unconfigured" ? (
        <T>This model is not ready: no model is configured.</T>
      ) : state.reason === "configuration_unavailable" ? (
        <T>Could not prepare a workspace for this conversation.</T>
      ) : (
        <T>Not sent. Draft preserved.</T>
      )}
    </span>
  );
}

export function ComposerTargetStrip({
  target,
  sendState,
  showProject = true,
}: {
  readonly showProject?: boolean;
  readonly target: ComposerTargetBinding | null;
  readonly sendState: ComposerSendState;
}) {
  return (
    <div data-slot="composer-target-strip">
      <div data-slot="composer-target-identity">
        {target ? (
          <>
            <TargetIdentityIcon kind={target.kind} />
            <span data-slot="composer-target-label">{target.targetLabel}</span>
            {showProject && target.projectId !== null && target.projectName ? (
              <span data-slot="composer-project-chip">
                <FolderSimple size={12} />
                <span>{target.projectName}</span>
              </span>
            ) : null}
          </>
        ) : (
          <span>
            <T>No conversation selected</T>
          </span>
        )}
      </div>
      <SendStatusPill state={sendState} />
    </div>
  );
}

function triggerCandidateKey(candidate: ComposerTriggerCandidate): string {
  switch (candidate.kind) {
    case "room-all":
      return "room-all";
    case "bot":
      return `bot:${candidate.botId}`;
    case "file":
      return `file:${candidate.path}`;
    case "slash-command":
      return `slash:${candidate.command}`;
    case "skill":
      return `skill:${candidate.name}`;
    case "pull-request":
      return `pr:${candidate.number}`;
  }
}

function TriggerCandidateIcon({ candidate }: { readonly candidate: ComposerTriggerCandidate }) {
  switch (candidate.kind) {
    case "room-all":
      return <UsersThree size={16} />;
    case "bot":
      return (
        <NeighborAvatar
          avatar={candidate.avatar}
          name={candidate.name}
          size={22}
          shape="soft-round"
        />
      );
    case "file":
      return <File size={13} />;
    case "slash-command":
      return <TerminalWindow size={13} />;
    case "skill":
      return <Lightning size={13} />;
    case "pull-request":
      return <GitPullRequest size={13} />;
  }
}

function triggerCandidateLabel(
  candidate: Exclude<ComposerTriggerCandidate, { kind: "room-all" }>,
): string {
  switch (candidate.kind) {
    case "bot":
      return candidate.name;
    case "file":
      return candidate.path;
    case "slash-command":
      return candidate.label;
    case "skill":
      return candidate.label;
    case "pull-request":
      return `${candidate.reference} ${candidate.title}`;
  }
}

export function ComposerMentionPopover({
  open = true,
  anchorRef,
  candidates,
  highlightedIndex,
  onSelectMention,
}: {
  readonly open?: boolean;
  readonly anchorRef?: RefObject<HTMLElement | null> | undefined;
  readonly candidates: readonly ComposerTriggerCandidate[];
  readonly highlightedIndex: number;
  readonly onSelectMention: (index: number) => void;
}) {
  const gt = useGT();
  const list = (
    <div
      data-slot="composer-mention-popover"
      data-floating={anchorRef ? "true" : undefined}
      role="listbox"
      aria-label={gt("Mentions")}
    >
      {candidates.map((candidate, index) => (
        <button
          key={triggerCandidateKey(candidate)}
          type="button"
          role="option"
          aria-selected={index === highlightedIndex}
          data-slot="composer-mention-item"
          data-candidate-kind={candidate.kind}
          data-highlighted={index === highlightedIndex ? "true" : "false"}
          onMouseDown={(event) => {
            event.preventDefault();
            onSelectMention(index);
          }}
        >
          <span data-slot="composer-target-identity">
            <TriggerCandidateIcon candidate={candidate} />
            <span>
              {candidate.kind === "room-all" ? gt("Everyone") : triggerCandidateLabel(candidate)}
            </span>
          </span>
          <span data-slot="composer-mention-meta">
            {candidate.kind === "room-all" ? (
              candidate.members.length
            ) : candidate.kind === "bot" ? (
              <T>Bot</T>
            ) : candidate.kind === "file" ? (
              <T>File</T>
            ) : candidate.kind === "slash-command" ? (
              <T>Command</T>
            ) : candidate.kind === "skill" ? (
              <T>Skill</T>
            ) : (
              <T>Pull request</T>
            )}
          </span>
        </button>
      ))}
    </div>
  );

  if (!anchorRef || typeof document === "undefined") {
    return open ? list : null;
  }

  return (
    <Popover open={open} modal={false}>
      <PopoverPopup
        anchor={anchorRef}
        side="top"
        align="start"
        sideOffset={8}
        padding="none"
        initialFocus={false}
        finalFocus={false}
        collisionAvoidance={{ side: "flip", align: "shift" }}
        data-ex-glass="dropdown"
        data-slot="composer-mention-popup"
      >
        {list}
      </PopoverPopup>
    </Popover>
  );
}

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
  onSelectModel,
  onToggleFavorite,
  onManageModels,
}: {
  readonly target: ComposerTargetBinding;
  readonly summary: ComposerModelSummary;
  readonly effortDisplay?: ComposerEffortDisplayMode | undefined;
  readonly favorites?: readonly ComposerModelFavorite[] | undefined;
  readonly disabled: boolean;
  readonly onSelectModel: (selection: PiModelSelection | null) => void | Promise<void>;
  readonly onToggleFavorite?: ((instanceId: ProviderInstanceId, model: string) => void) | undefined;
  readonly onManageModels?: (() => void) | undefined;
}) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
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
  const clampedHighlightedIndex =
    orderedVisibleOptions.length === 0 || highlightedIndex < 0
      ? -1
      : Math.min(highlightedIndex, orderedVisibleOptions.length - 1);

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
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearchQuery("");
      setHighlightedIndex(-1);
    }
  };
  if (open && readOnly) handleOpenChange(false);

  const renderOptionRow = (option: ComposerModelOption, flatIndex: number) => {
    const selected =
      summary.selection?.model === option.model &&
      summary.selection?.instanceId === option.instanceId;
    const highlighted = flatIndex === clampedHighlightedIndex;
    const starred = isFavorite(option);
    const hasEffort = (option.effortLevels?.length ?? 0) > 0;
    return (
      <div
        key={`${option.instanceId}:${option.model}`}
        data-slot="composer-model-row"
        data-highlighted={highlighted ? "true" : undefined}
      >
        <button
          type="button"
          role="menuitemradio"
          aria-checked={selected}
          data-slot="composer-model-option"
          disabled={updateDisabled}
          data-highlighted={highlighted ? "true" : undefined}
          onMouseEnter={() => setHighlightedIndex(flatIndex)}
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
        </button>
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
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        aria-label={gt("Choose model and effort")}
        className=""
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
      </PopoverTrigger>
      <PopoverPopup align="end" padding="none" side="top" sideOffset={8}>
        <div
          data-slot="composer-model-popover"
          onKeyDown={(event) => {
            // Only the search field drives the highlighted result. Other controls own their keys.
            if (event.key !== "Escape" && !(event.target instanceof HTMLInputElement)) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (orderedVisibleOptions.length > 0) {
                setHighlightedIndex((prev) =>
                  prev < 0 ? 0 : (prev + 1) % orderedVisibleOptions.length,
                );
              }
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              if (orderedVisibleOptions.length > 0) {
                setHighlightedIndex((prev) =>
                  prev < 0
                    ? orderedVisibleOptions.length - 1
                    : (prev - 1 + orderedVisibleOptions.length) % orderedVisibleOptions.length,
                );
              }
            } else if (event.key === "Enter") {
              const targetOption =
                clampedHighlightedIndex >= 0
                  ? orderedVisibleOptions[clampedHighlightedIndex]
                  : undefined;
              if (targetOption) {
                event.preventDefault();
                selectOption(targetOption);
              }
            } else if (event.key === "Escape") {
              event.preventDefault();
              handleOpenChange(false);
            }
          }}
        >
          {options.length > 0 ? (
            <>
              <div data-slot="composer-model-search">
                <MagnifyingGlass size={13} aria-hidden="true" />
                <input
                  type="search"
                  data-slot="composer-model-search-input"
                  value={searchQuery}
                  onChange={(event) => {
                    const nextValue = event.currentTarget.value;
                    setSearchQuery(nextValue);
                    setHighlightedIndex(nextValue.trim().length > 0 ? 0 : -1);
                  }}
                  placeholder={gt("Search models…")}
                  aria-label={gt("Search models")}
                />
              </div>
              <div
                data-slot="composer-model-list"
                role="menu"
                aria-label={gt("Models")}
                onMouseLeave={() => setHighlightedIndex(-1)}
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
                        {favoritedOptions.map((option, index) => renderOptionRow(option, index))}
                        {regularOptions.length > 0 ? (
                          <div data-slot="composer-model-group-label">
                            <T>All models</T>
                          </div>
                        ) : null}
                      </>
                    ) : null}
                    {regularOptions.map((option, index) =>
                      renderOptionRow(option, favoritedOptions.length + index),
                    )}
                  </>
                )}
              </div>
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
      </PopoverPopup>
    </Popover>
  );
}

export function ComposerStopButton({
  onStop,
  pending,
}: {
  readonly onStop: () => void;
  readonly pending: boolean;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-slot="composer-stop-button"
            aria-label={gt("Stop run")}
            aria-busy={pending || undefined}
            aria-disabled={pending || undefined}
            onClick={onStop}
          >
            <ComposerStop size={12} aria-hidden />
          </button>
        }
      />
      <TooltipPopup side="top">
        <T>Stop run</T>
      </TooltipPopup>
    </Tooltip>
  );
}
