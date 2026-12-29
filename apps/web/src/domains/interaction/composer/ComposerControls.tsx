import { T, useGT } from "gt-react";
import { type RefObject } from "react";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  ChatCircleDots,
  File,
  FolderSimple,
  GitFork,
  GitPullRequest,
  Lightning,
  ComposerStop,
  TerminalWindow,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Popover, PopoverPopup } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { ComposerTriggerCandidate } from "./composerTriggers";
import type { ComposerSendState, ComposerTargetBinding } from "./composerTypes";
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
        <Spinner size="sm" tone="muted" aria-hidden="true" />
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
      ) : state.reason === "version_conflict" ? (
        <T>Conversation segment changed elsewhere. Refresh and try again.</T>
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
  showProject = true,
}: {
  readonly showProject?: boolean;
  readonly target: ComposerTargetBinding | null;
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
