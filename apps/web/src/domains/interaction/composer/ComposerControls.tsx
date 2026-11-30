import type { ConversationId, PiModelSelection } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";

import {
  CaretDown,
  ChatCircleDots,
  Check,
  Code,
  File,
  FolderSimple,
  GitFork,
  Image,
  Robot,
  Stop,
  UsersThree,
  WarningCircle,
  X,
} from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import type { UnifiedMentionCandidate } from "../controls/composerMentions";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type { DraftAttachmentRef, SelectionReference } from "../target/interactionTargetTypes";
import { buildComposerScopeModelSelection, formatSelectionChipLabel } from "./composerSendState";
import type {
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

function SendStatusPill({ state }: { readonly state: ComposerSendState }) {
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
        <T>Outcome uncertain. Verify before retrying.</T>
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

export function ComposerDraftChips({
  conversationId,
  selection,
  attachments,
  store,
}: {
  readonly conversationId: ConversationId | null;
  readonly selection: SelectionReference | null;
  readonly attachments: readonly DraftAttachmentRef[];
  readonly store: InteractionTargetStore;
}) {
  const gt = useGT();
  if (conversationId === null || (selection === null && attachments.length === 0)) {
    return null;
  }

  return (
    <div data-slot="composer-chips">
      {selection !== null ? (
        <button
          type="button"
          data-slot="composer-selection-chip"
          aria-label={gt("Remove selection {label}", {
            label: formatSelectionChipLabel(selection),
          })}
          onClick={() => store.setDraftSelection(conversationId, null)}
        >
          <Code size={12} />
          <span data-slot="composer-chip-text">{formatSelectionChipLabel(selection)}</span>
          <X size={11} />
        </button>
      ) : null}
      {attachments.map((attachment) => (
        <button
          key={attachment.id}
          type="button"
          data-slot="composer-attachment-chip"
          aria-label={gt("Remove attachment {name}", { name: attachment.name })}
          onClick={() => store.removeDraftAttachment(conversationId, attachment.id)}
        >
          {/^image\//i.test(attachment.mimeType) ? <Image size={12} /> : <File size={12} />}
          <span data-slot="composer-chip-text">{attachment.name}</span>
          <X size={11} />
        </button>
      ))}
    </div>
  );
}

export function ComposerMentionPopover({
  candidates,
  highlightedIndex,
  onSelectMention,
}: {
  readonly candidates: readonly UnifiedMentionCandidate[];
  readonly highlightedIndex: number;
  readonly onSelectMention: (index: number) => void;
}) {
  const gt = useGT();
  return (
    <div data-slot="composer-mention-popover" role="listbox" aria-label={gt("Mentions")}>
      {candidates.map((candidate, index) => (
        <button
          key={candidate.kind === "bot" ? `bot:${candidate.botId}` : `file:${candidate.path}`}
          type="button"
          role="option"
          aria-selected={index === highlightedIndex}
          data-slot="composer-mention-item"
          data-highlighted={index === highlightedIndex ? "true" : "false"}
          onMouseDown={(event) => {
            event.preventDefault();
            onSelectMention(index);
          }}
        >
          <span data-slot="composer-target-identity">
            {candidate.kind === "bot" ? <Robot size={13} /> : <File size={13} />}
            <span>{candidate.kind === "bot" ? candidate.name : candidate.path}</span>
          </span>
          <span data-slot="composer-mention-meta">
            {candidate.kind === "bot" ? <T>Bot</T> : <T>File</T>}
          </span>
        </button>
      ))}
    </div>
  );
}

export function ComposerModelPicker({
  target,
  summary,
  disabled,
  onSelectModel,
}: {
  readonly target: ComposerTargetBinding;
  readonly summary: ComposerModelSummary;
  readonly disabled: boolean;
  readonly onSelectModel: (selection: PiModelSelection) => void;
}) {
  const gt = useGT();
  const options = summary.options ?? [];
  const activeOption = options.find(
    (option) =>
      option.model === summary.selection?.model &&
      option.instanceId === summary.selection?.instanceId,
  );
  const effortLevels = activeOption?.effortLevels ?? summary.effortLevels ?? [];
  const currentEffort = summary.effortLabel ?? summary.selection?.effort ?? null;

  return (
    <Popover>
      <PopoverTrigger
        aria-label={gt("Choose model and effort")}
        className=""
        data-slot="composer-model-trigger"
        disabled={disabled}
      >
        <span>{summary.modelLabel}</span>
        {currentEffort ? <span data-slot="composer-model-effort">{currentEffort}</span> : null}
        <CaretDown size={12} />
      </PopoverTrigger>
      <PopoverPopup align="end" padding="compact" side="top">
        <div data-slot="composer-model-popover">
          {options.length > 0 ? (
            <div>
              <div data-slot="composer-model-section-title">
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
                    <span>{option.label}</span>
                    {selected ? <Check size={12} /> : null}
                  </button>
                );
              })}
            </div>
          ) : null}
          {effortLevels.length > 0 ? (
            <div>
              <div data-slot="composer-model-section-title">
                <T>Effort</T>
              </div>
              {effortLevels.map((level) => {
                const selected = currentEffort === level.id;
                return (
                  <button
                    key={level.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    data-slot="composer-model-option"
                    onClick={() => {
                      const next = buildComposerScopeModelSelection(summary.selection, {
                        effort: level.id,
                      });
                      if (next) onSelectModel(next);
                    }}
                  >
                    <span>{level.label}</span>
                    {selected ? <Check size={12} /> : null}
                  </button>
                );
              })}
            </div>
          ) : null}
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
