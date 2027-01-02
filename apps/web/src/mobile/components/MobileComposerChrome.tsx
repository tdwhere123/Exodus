import {
  ArrowUp,
  At,
  CaretUp,
  Image,
  Paperclip,
  Plus,
  Stop,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { RoomRoutePreview } from "~/domains/conversation/room/delivery/ConnectedRoomRecipientBar";
import { MainMatterMenu } from "~/domains/interaction/composer/ExodusComposer";
import { useMobileComposerControl } from "./mobileComposerControl";

import { QueueActionFeedback, QueuePauseLabel } from "~/domains/interaction/queue/PausedQueueBar";
import {
  stopActiveRun,
  resumePausedQueue,
  clearPausedQueue,
} from "~/domains/interaction/queue/queueController";
import { newExodusRequestId } from "~/environments/exodus";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { ComposerImageThumbnail } from "~/ui/surfaces/ComposerImageThumbnail";
import { Spinner } from "~/ui/layout/spinner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "~/ui/overlays/menu";
import type { MobileComposerSendPhase } from "../mobileState";

import type { MobileWorkspaceActions } from "../useMobileWorkspaceData";

type Controls = NonNullable<MobileWorkspaceActions["composerControls"]>;

export function MobilePureTextResourceBar({
  text,
  expanded = false,
  onClick,
}: {
  readonly text: string;
  readonly expanded?: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-mobile-slot="pure-resource-line"
      aria-label={expanded ? gt("Collapse deliverables panel") : gt("Expand deliverables panel")}
      onClick={onClick}
    >
      <div data-mobile-part="resource-label">
        <Paperclip size={15} weight="regular" data-mobile-part="accent-icon" />
        <span data-mobile-part="resource-text">{text}</span>
      </div>
      <span data-mobile-part="resource-toggle" data-expanded={expanded}>
        {expanded ? gt("Collapse") : gt("Expand")}
        <CaretUp size={12} weight="bold" data-mobile-part="resource-toggle-caret" />
      </span>
    </button>
  );
}

export function MobileDynamicComposer({
  controls,
  timelineOwnsThinking = false,
  value,
  placeholder,
  sendPhase = "idle",
  sendErrorReason,
  canSend = true,
  canRetryUnknown = false,
  roomCoordinatorHint,
  onChange,
  onSend,
  onRetryUnknown,
  onDismissRecovery,
}: {
  readonly value: string;
  readonly controls?: Controls | undefined;
  readonly timelineOwnsThinking?: boolean;
  readonly placeholder: string;
  readonly sendPhase?: MobileComposerSendPhase | undefined;
  readonly sendErrorReason?: string | null | undefined;
  readonly canSend?: boolean | undefined;
  readonly canRetryUnknown?: boolean | undefined;
  readonly roomCoordinatorHint?: string | null | undefined;
  readonly onChange: (next: string) => void;
  readonly onSend: () => void;
  readonly onRetryUnknown?: (() => void) | undefined;
  readonly onDismissRecovery?: (() => void) | undefined;
}) {
  const gt = useGT();
  const reduced = useExodusReducedMotion();
  const isTyping = value.trim().length > 0 || value.includes("\n");
  const mode = isTyping ? "typing" : "idle";
  const thinking = controls?.queues.filter((entry) => entry.thinking) ?? [];
  const isSending = sendPhase === "sending";
  const isUnknown = sendPhase === "unknown";
  const isError = sendPhase === "error";
  const isLocked = isSending || isUnknown;
  const fileInput = useRef<HTMLInputElement>(null);
  const chooseFiles = (accept: string) => {
    if (!fileInput.current || !controls?.attach || isLocked) return;
    fileInput.current.accept = accept;
    fileInput.current.click();
  };
  const [pickerOpen, setPickerOpen] = useState(false);
  const room = controls?.room;
  const selected = room?.members.filter((member) => member.selected) ?? [];
  const submitDisabled = isLocked || !canSend || (!value.trim() && !controls?.attachments.length);
  const model = controls?.model;
  const showModelStatus =
    model !== null &&
    model !== undefined &&
    (model.state?.phase === "sending" ||
      model.state?.phase === "unknown" ||
      model.state?.phase === "error" ||
      Boolean(model.availabilityLabel));
  const stripMotion = reduced
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: INSTANT_TRANSITION,
      }
    : {
        initial: { opacity: 0, y: 4 },
        animate: { opacity: 1, y: 0 },
        exit: { opacity: 0, y: 4 },
        transition: CRISP_TRANSITION,
      };

  return (
    <div data-mobile-slot="dynamic-composer" data-mode={mode} data-send-phase={sendPhase}>
      {controls?.main && (
        <div data-mobile-part="composer-context">
          <MainMatterMenu key={controls.main.target.conversationId} {...controls.main} />
          {controls.main.target.projectName && (
            <span className="truncate">{controls.main.target.projectName}</span>
          )}
        </div>
      )}
      <AnimatePresence initial={false}>
        {controls && (
          <motion.div key="queue-strip" data-mobile-part="queue-strip" {...stripMotion}>
            {controls.queueTargets.map((botId) => (
              <MobileQueueActions
                key={JSON.stringify([controls.scope, botId])}
                controls={controls}
                botId={botId}
              />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      {isSending ? (
        <div role="status" data-mobile-part="composer-status-bar">
          <span className="inline-flex items-center gap-1.5">
            <Spinner size="sm" aria-hidden="true" />
            {gt("Sending…")}
          </span>
        </div>
      ) : isUnknown && controls?.collapsed ? (
        <button type="button" data-mobile-part="composer-status-btn" onClick={controls.expand}>
          {gt("Review unconfirmed message")}
        </button>
      ) : isUnknown ? (
        <div role="alert" data-mobile-part="composer-status-bar" data-tone="warning">
          <span>
            {gt("The original may already have been sent. A new message may duplicate it.")}
          </span>
          <span data-mobile-part="composer-status-actions">
            {canRetryUnknown && onRetryUnknown && (
              <button type="button" data-mobile-part="composer-status-btn" onClick={onRetryUnknown}>
                {gt("Check and retry original message")}
              </button>
            )}
            {controls && (
              <button
                type="button"
                data-mobile-part="composer-status-btn"
                onClick={controls.editAsNew}
              >
                {gt("Edit as a new message")}
              </button>
            )}
            {onDismissRecovery && (
              <button
                type="button"
                data-mobile-part="composer-status-btn"
                data-muted="true"
                onClick={onDismissRecovery}
              >
                {gt("Later")}
              </button>
            )}
          </span>
        </div>
      ) : isError ? (
        <div role="alert" data-mobile-part="composer-status-bar" data-tone="error">
          <span data-mobile-part="truncate">
            {sendErrorReason
              ? gt("Message not accepted: {reason}", { reason: sendErrorReason })
              : gt("Message not accepted; draft preserved")}
          </span>
          {onDismissRecovery ? (
            <button
              type="button"
              data-mobile-part="composer-status-btn"
              data-muted="true"
              onClick={onDismissRecovery}
            >
              {gt("Got it")}
            </button>
          ) : null}
        </div>
      ) : null}
      {(room || roomCoordinatorHint) && (
        <div data-mobile-part="composer-status-bar room-routing">
          {roomCoordinatorHint && !isSending && !isUnknown && !isError ? (
            <span data-mobile-part="truncate">{roomCoordinatorHint}</span>
          ) : null}
          {room ? (
            <button
              type="button"
              data-mobile-part="record-toggle"
              aria-pressed={room.recordOnly}
              disabled={isLocked || (!room.recordOnly && room.conflict)}
              onClick={() => {
                setPickerOpen(false);
                room.toggleRecordOnly();
              }}
            >
              {gt("Record only")}
            </button>
          ) : null}
        </div>
      )}

      {model && showModelStatus && (
        <div role="status" data-mobile-part="composer-status-bar">
          {model.state?.phase === "sending" ? (
            gt("Confirming Bot defaults…")
          ) : model.state?.phase === "unknown" ? (
            <button
              type="button"
              data-mobile-part="composer-status-btn"
              disabled={!model.retry}
              onClick={model.retry}
            >
              {gt("Check original model change")}
            </button>
          ) : (
            <>
              {model.state?.phase === "error" && <span>{gt("Change rejected")}</span>}
              {model.availabilityLabel && <span>{model.availabilityLabel}</span>}
            </>
          )}
        </div>
      )}
      {room &&
        controls &&
        !room.recordOnly &&
        (value.trim() || selected.length > 0 || controls.attachments.length > 0) && (
          <RoomRoutePreview
            key={controls.scope}
            environmentId={controls.controlOwner.environmentId}
            target={room.target}
            recipients={room.recipients}
            names={controls.botNames}
          />
        )}
      {room?.recordOnly && room.conflict && (
        <div role="alert" data-mobile-part="composer-status-bar" data-tone="warning">
          <span>
            {gt("Remove delivery items to save a note, or switch to send.")}{" "}
            {[...selected.map((member) => member.name), ...room.materials].join(" · ")}
          </span>
          <button
            type="button"
            data-mobile-part="composer-status-btn"
            disabled={isLocked}
            onClick={room.clearDelivery}
          >
            {gt("Remove delivery items")}
          </button>
          <button
            type="button"
            data-mobile-part="composer-status-btn"
            disabled={isLocked}
            onClick={room.toggleRecordOnly}
          >
            {gt("Switch to send")}
          </button>
        </div>
      )}
      {controls?.queueUnavailable && !isLocked ? (
        <div role="status" data-mobile-part="composer-status-bar">
          {gt("Conversation state unavailable. Queue actions are paused.")}
        </div>
      ) : null}
      <AnimatePresence initial={false}>
        {room && (pickerOpen || selected.length > 0 || room.invalid) ? (
          <motion.div
            key="room-member-strip"
            data-mobile-part="chip-strip"
            role="group"
            aria-label={gt("Room members")}
            {...stripMotion}
          >
            {room.invalid && (
              <button type="button" disabled={isLocked} onClick={room.clearInvalid}>
                {gt("Clear invalid recipients")}
              </button>
            )}
            {(pickerOpen ? room.members : selected).map((member) => (
              <button
                key={member.id}
                type="button"
                aria-pressed={member.selected}
                disabled={isLocked || room.recordOnly}
                onClick={() => room.toggleMember(member.id)}
              >
                <span data-mobile-part="truncate">@{member.name}</span>
                {member.unavailable ? gt("Unavailable") : null}
                {member.selected && <X aria-hidden size={14} />}
              </button>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {!timelineOwnsThinking && thinking.length > 0 && (
        <ComposerSurface.Activity names={thinking.flatMap(({ name }) => (name ? [name] : []))} />
      )}
      <AnimatePresence initial={false}>
        {controls && controls.attachments.length > 0 ? (
          <motion.div
            key="attachment-strip"
            data-mobile-part="chip-strip attachments"
            {...stripMotion}
          >
            {controls.attachments.map((file) => (
              <div key={file.id} data-mobile-part="attachment-chip">
                {file.image ? (
                  <span className="size-5 shrink-0 overflow-hidden rounded">
                    <ComposerImageThumbnail
                      file={file.image}
                      alt=""
                      className="size-full object-cover"
                      fallback={<Paperclip aria-hidden size={16} />}
                    />
                  </span>
                ) : (
                  <Paperclip aria-hidden size={16} />
                )}
                <span data-mobile-part="truncate">{file.name}</span>
                {file.status === "failed" ? (
                  <button
                    type="button"
                    data-mobile-part="retry-upload"
                    disabled={!file.retry}
                    onClick={file.retry}
                  >
                    <WarningCircle size={16} aria-hidden />
                    <T>Retry upload</T>
                    <span className="sr-only"> {file.name}</span>
                  </button>
                ) : file.status === "uploading" ? (
                  <span
                    role="status"
                    className="inline-flex items-center gap-1 text-(color:--ex-text-muted)"
                  >
                    <Spinner size="xs" aria-hidden="true" />
                    {gt("Uploading…")}
                  </span>
                ) : file.status === "missing" ? (
                  <span role="status">{gt("Reattach file")}</span>
                ) : null}
                <button
                  type="button"
                  disabled={isLocked}
                  aria-label={gt("Remove {name}", { name: file.name })}
                  onClick={file.remove}
                >
                  <X aria-hidden size={14} />
                </button>
              </div>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <div data-mobile-part="composer-editor">
            <textarea
              value={value}
              disabled={isUnknown}
              rows={Math.min(4, Math.max(1, value.split("\n").length))}
              placeholder={room?.recordOnly ? gt("Save note") : gt("Message…")}
              aria-label={room?.recordOnly ? gt("Save a note without notifying bots") : placeholder}
              data-mobile-part="composer-textarea"
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  (event.metaKey || event.ctrlKey) &&
                  !submitDisabled
                ) {
                  event.preventDefault();
                  onSend();
                }
              }}
            />
            <input
              hidden
              type="file"
              multiple
              ref={fileInput}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (files.length) controls?.attach?.(files);
              }}
            />
            <Menu>
              <MenuTrigger
                render={<button type="button" data-mobile-part="composer-icon-btn" />}
                aria-label={gt("Add")}
                disabled={!controls?.attach || isLocked}
              >
                <Plus size={20} />
              </MenuTrigger>
              <MenuPopup side="top" align="start" width="content">
                <MenuItem density="touch" onClick={() => chooseFiles("image/*")}>
                  <Image />
                  {gt("Upload image")}
                </MenuItem>
                <MenuItem density="touch" onClick={() => chooseFiles("")}>
                  <Paperclip />
                  {gt("Attach files")}
                </MenuItem>
              </MenuPopup>
            </Menu>
            {room ? (
              <>
                <button
                  type="button"
                  aria-label={gt("Mention members")}
                  aria-expanded={pickerOpen}
                  disabled={isLocked || room.recordOnly || !room.members.length}
                  data-mobile-part="composer-icon-btn"
                  onClick={() => setPickerOpen(!pickerOpen)}
                >
                  <At size={20} />
                </button>
              </>
            ) : null}
            <button
              type="button"
              aria-label={room?.recordOnly ? gt("Save note") : gt("Send message")}
              disabled={submitDisabled}
              data-mobile-part="composer-send-btn"
              onClick={onSend}
            >
              <ArrowUp size={18} weight="bold" />
            </button>
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}

function MobileQueueActions({ controls, botId }: { controls: Controls; botId: BotId }) {
  const gt = useGT();
  const queue = controls.queues.find(
    ({ queue }) => queue.scope.kind !== "fork" && queue.scope.botId === botId,
  )?.queue;
  const name = controls.botNames.get(botId) ?? botId;
  const stop = useMobileComposerControl(controls.controlOwner, botId, "stop");
  const hold = useMobileComposerControl(controls.controlOwner, botId, "queue");
  const hasFeedback = [stop, hold].some(({ state }) => state && state.phase !== "idle");
  if (!queue?.activeRun && !queue?.pausedQueue.isPaused && !hasFeedback) return null;
  return (
    <div data-mobile-part="queue-actions">
      {queue?.activeRun && (
        <button
          type="button"
          data-mobile-part="stop"
          disabled={!stop.run}
          onClick={() => void stop.run?.(stopActiveRun(queue, newExodusRequestId()))}
        >
          <Stop size={16} weight="fill" aria-hidden />
          {gt("Stop")} {name}
        </button>
      )}
      {queue?.pausedQueue.isPaused && (
        <>
          <span role="status">
            {name} <QueuePauseLabel count={queue.pausedQueue.heldCount} />
          </span>
          <button
            type="button"
            disabled={!hold.run}
            onClick={() =>
              void hold.run?.(
                resumePausedQueue(queue, newExodusRequestId(), queue.pausedQueue.pauseVersion),
              )
            }
          >
            {gt("Resume")}
          </button>
          <button
            type="button"
            disabled={!hold.run}
            onClick={() =>
              void hold.run?.(
                clearPausedQueue(queue, newExodusRequestId(), queue.pausedQueue.pauseVersion),
              )
            }
          >
            {gt("Clear", { $context: "clear paused queue" })}
          </button>
        </>
      )}
      {[stop, hold].map(({ state, retry }) => {
        if (state?.phase === "error") {
          const { reason } = state;
          return (
            <QueueActionFeedback
              key={state.requestId}
              failure={
                reason === "version_conflict" || reason === "target_invalidated"
                  ? { kind: "conflict", reason }
                  : { kind: "error" }
              }
            />
          );
        }
        if (state?.phase === "sending")
          return (
            <span key={state.requestId} role="status">
              {gt("Waiting for receipt…")}
            </span>
          );
        if (state?.phase !== "unknown") return null;
        const command = state.submission.envelope.command;
        const action =
          command === "main.stopRun" || command === "room.stopMemberRun"
            ? gt("Stop")
            : command === "main.clearQueue" || command === "room.clearMemberQueue"
              ? gt("Clear", { $context: "clear paused queue" })
              : gt("Resume");
        return (
          <button type="button" key={state.requestId} disabled={!retry} onClick={retry}>
            {gt("Check original action")} · {name} · {action}
          </button>
        );
      })}
    </div>
  );
}
