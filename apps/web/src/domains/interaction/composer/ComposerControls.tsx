import type { PiModelSelection } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useState } from "react";

import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import {
  CaretDown,
  ChatCircleDots,
  Check,
  File,
  FolderSimple,
  GitFork,
  GitPullRequest,
  Lightning,
  Robot,
  Stop,
  TerminalWindow,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { ReasoningEffortSlider } from "~/ui/motion/ReasoningEffortSlider";

import { EffortGlyph, resolveEffortGlyph } from "../controls/model/EffortGlyph";
import { buildComposerScopeModelSelection } from "./composerSendState";
import type { ComposerTriggerCandidate } from "./composerTriggers";
import type {
  ComposerEffortDisplayMode,
  ComposerModelEffortOption,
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
      ) : (
        <T>Not sent. Draft preserved.</T>
      )}
    </span>
  );
}

export function ComposerTargetStrip({
  target,
  sendState,
}: {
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
            {target.projectId !== null && target.projectName ? (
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
    case "bot":
      return <Robot size={13} />;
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

function triggerCandidateLabel(candidate: ComposerTriggerCandidate): string {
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
  candidates,
  highlightedIndex,
  onSelectMention,
}: {
  readonly candidates: readonly ComposerTriggerCandidate[];
  readonly highlightedIndex: number;
  readonly onSelectMention: (index: number) => void;
}) {
  const gt = useGT();
  return (
    <div data-slot="composer-mention-popover" role="listbox" aria-label={gt("Mentions")}>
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
            <span>{triggerCandidateLabel(candidate)}</span>
          </span>
          <span data-slot="composer-mention-meta">
            {candidate.kind === "bot" ? (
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
}

function resolveComposerEffortDisplay(
  effortLevels: readonly ComposerModelEffortOption[],
  currentEffort: string | null,
  effortDisplay: ComposerEffortDisplayMode,
  effortLabel: string,
) {
  if (!currentEffort) return null;
  const matchedLevel = effortLevels.find((level) => level.id === currentEffort);
  const label = matchedLevel?.label ?? currentEffort;
  if (effortDisplay === "dots" || effortDisplay === "bars") {
    const glyph =
      effortLevels.length >= 2
        ? resolveEffortGlyph(
            {
              type: "select",
              id: "effort",
              label: effortLabel,
              options: effortLevels.map((level) => ({ id: level.id, label: level.label })),
            },
            currentEffort,
          )
        : null;
    if (glyph && !glyph.special) {
      return { kind: "glyph" as const, count: glyph.count, filled: glyph.filled, label };
    }
  }
  return { kind: "label" as const, label };
}

export function ComposerModelPicker({
  target,
  summary,
  effortDisplay = "label",
  disabled,
  onSelectModel,
}: {
  readonly target: ComposerTargetBinding;
  readonly summary: ComposerModelSummary;
  readonly effortDisplay?: ComposerEffortDisplayMode | undefined;
  readonly disabled: boolean;
  readonly onSelectModel: (selection: PiModelSelection) => void;
}) {
  const gt = useGT();
  const reducedMotion = useReducedMotion() === true;
  const [open, setOpen] = useState(false);

  const options = summary.options ?? [];
  const activeOption = options.find(
    (option) =>
      option.model === summary.selection?.model &&
      option.instanceId === summary.selection?.instanceId,
  );
  const effortLevels = activeOption?.effortLevels ?? summary.effortLevels ?? [];
  const currentEffort = summary.effortLabel ?? summary.selection?.effort ?? null;
  const effectiveEffortDisplay = summary.effortDisplay ?? effortDisplay;
  const effortLabelText = gt("Effort");
  const effortPresentation = resolveComposerEffortDisplay(
    effortLevels,
    currentEffort,
    effectiveEffortDisplay,
    effortLabelText,
  );
  const activeBrand = resolveProviderMarkId(summary.selection?.model ?? summary.modelLabel);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={gt("Choose model and effort")}
        className=""
        data-slot="composer-model-trigger"
        disabled={disabled}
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
        <div data-slot="composer-model-popover">
          {options.length > 0 ? (
            <div data-slot="composer-model-list">
              <div className="sr-only">
                <T>Model</T>
              </div>
              {options.map((option) => {
                const selected =
                  summary.selection?.model === option.model &&
                  summary.selection?.instanceId === option.instanceId;
                return (
                  <button
                    key={`${option.instanceId}:${option.model}`}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    data-slot="composer-model-option"
                    onClick={() => {
                      const next = buildComposerScopeModelSelection(summary.selection, {
                        instanceId: option.instanceId,
                        model: option.model,
                      });
                      if (next) onSelectModel(next);
                    }}
                  >
                    <span data-slot="composer-model-option-lead">
                      <ProviderMark id={resolveProviderMarkId(option.model)} size={14} />
                      <span data-slot="composer-model-option-name">{option.label}</span>
                    </span>
                    {selected ? <Check size={12.5} weight="bold" /> : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <div data-slot="composer-model-empty">
              <T>No selectable models reported by connected providers.</T>
            </div>
          )}
          <AnimatePresence initial={false}>
            {effortLevels.length > 0 ? (
              <motion.div
                key="composer-effort-tray"
                data-slot="composer-model-effort-collapse"
                initial={reducedMotion ? false : { height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
              >
                <ReasoningEffortSlider
                  levels={effortLevels}
                  value={currentEffort}
                  onValueChange={(nextEffortId) => {
                    const next = buildComposerScopeModelSelection(summary.selection, {
                      effort: nextEffortId,
                    });
                    if (next) onSelectModel(next);
                  }}
                  title={<T>Effort</T>}
                  ariaLabel={effortLabelText}
                  disabled={disabled}
                  stopRole="menuitemradio"
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
          <div data-slot="composer-model-scope">
            {target.kind === "fork" ? (
              <T>Applies only to this Fork.</T>
            ) : (
              <T>Updates Bot default model.</T>
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function ComposerStopButton({ onStop }: { readonly onStop: () => void }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-slot="composer-stop-button"
            aria-label={gt("Stop run")}
            onClick={onStop}
          >
            <Stop size={14} weight="fill" />
          </button>
        }
      />
      <TooltipPopup side="top">
        <T>Stop run</T>
      </TooltipPopup>
    </Tooltip>
  );
}
