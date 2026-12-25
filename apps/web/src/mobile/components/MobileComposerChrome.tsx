import { ArrowUp, At, CaretUp, Paperclip, Plus, Stop, X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useGT, useLocale } from "gt-react";
import { useRef, useState } from "react";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";

import type { QueueReceiptOutcome } from "~/domains/interaction/queue/queueTypes";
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
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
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
      aria-label={expanded ? gt("收起产物面板") : gt("展开产物面板")}
      onClick={onClick}
    >
      <div data-mobile-part="resource-label">
        <Paperclip size={15} weight="regular" data-mobile-part="accent-icon" />
        <span data-mobile-part="resource-text">{text}</span>
      </div>
      <span data-mobile-part="resource-toggle" data-expanded={expanded}>
        {expanded ? gt("收起") : gt("展开")}
        <CaretUp size={12} weight="bold" data-mobile-part="resource-toggle-caret" />
      </span>
    </button>
  );
}

export function MobileDynamicComposer({
  controls,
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
  const isSending = sendPhase === "sending";
  const isUnknown = sendPhase === "unknown";
  const isError = sendPhase === "error";
  const isLocked = isSending || isUnknown;
  const english = useLocale().startsWith("en");
  const fileInput = useRef<HTMLInputElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const room = controls?.room;
  const selected = room?.members.filter((member) => member.selected) ?? [];
  const submitDisabled = isLocked || !canSend || (!value.trim() && !controls?.attachments.length);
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
      <AnimatePresence initial={false}>
        {controls && controls.queues.length > 0 ? (
          <motion.div key="queue-strip" data-mobile-part="queue-strip" {...stripMotion}>
            {controls.queues.map(({ queue, name }) => (
              <MobileQueueActions
                key={JSON.stringify([
                  controls.scope,
                  queue.threadId,
                  queue.activeRun?.runId,
                  queue.activeRun?.attemptVersion,
                  queue.pausedQueue.pauseVersion,
                ])}
                queue={queue}
                name={name}
                dispatch={controls.dispatch}
              />
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {isSending ? (
        <div role="status" data-mobile-part="composer-status-bar">
          <span>{gt("发送中，等待服务端回执…")}</span>
        </div>
      ) : isUnknown ? (
        <div role="alert" data-mobile-part="composer-status-bar" data-tone="warning">
          <span>{gt("发送结果未确认，草稿已保留")}</span>
          <span data-mobile-part="composer-status-actions">
            {canRetryUnknown && onRetryUnknown ? (
              <button type="button" data-mobile-part="composer-status-btn" onClick={onRetryUnknown}>
                {gt("重试核对")}
              </button>
            ) : null}
            {onDismissRecovery ? (
              <button
                type="button"
                data-mobile-part="composer-status-btn"
                data-muted="true"
                onClick={onDismissRecovery}
              >
                {gt("稍后")}
              </button>
            ) : null}
          </span>
        </div>
      ) : isError ? (
        <div role="alert" data-mobile-part="composer-status-bar" data-tone="error">
          <span data-mobile-part="truncate">
            {sendErrorReason
              ? gt("发送未受理：{reason}", { reason: sendErrorReason })
              : gt("发送未受理，草稿已保留")}
          </span>
          {onDismissRecovery ? (
            <button
              type="button"
              data-mobile-part="composer-status-btn"
              data-muted="true"
              onClick={onDismissRecovery}
            >
              {gt("知道了")}
            </button>
          ) : null}
        </div>
      ) : roomCoordinatorHint ? (
        <div data-mobile-part="composer-status-bar">
          <span data-mobile-part="truncate">{roomCoordinatorHint}</span>
        </div>
      ) : null}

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
            aria-label={english ? gt("Room members") : gt("房间成员")}
            {...stripMotion}
          >
            {room.invalid && (
              <button type="button" disabled={isLocked} onClick={room.clearInvalid}>
                {english ? gt("Clear invalid recipients") : gt("清除无效点名")}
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
                {member.unavailable ? (english ? gt("Unavailable") : gt("已不可用")) : null}
                {member.selected && <X aria-hidden size={14} />}
              </button>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {controls && controls.attachments.length > 0 ? (
          <motion.div key="attachment-strip" data-mobile-part="chip-strip" {...stripMotion}>
            {controls.attachments.map((file) => (
              <button
                key={file.id}
                type="button"
                disabled={isUnknown}
                aria-label={
                  english
                    ? gt("Remove {name}", { name: file.name })
                    : gt("移除 {name}", { name: file.name })
                }
                onClick={file.remove}
              >
                <Paperclip aria-hidden size={16} />
                <span data-mobile-part="truncate">{file.name}</span>
                {file.status === "ready" ? null : (
                  <span role="status">
                    {file.status === "uploading"
                      ? gt("Uploading…")
                      : english
                        ? gt("Reattach file")
                        : gt("请重新添加")}
                  </span>
                )}
                <X aria-hidden size={14} />
              </button>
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
              placeholder={
                room?.recordOnly
                  ? english
                    ? gt("Save a note without notifying bots")
                    : gt("仅记录，不唤醒成员")
                  : placeholder
              }
              aria-label={placeholder}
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
            <button
              type="button"
              aria-label={gt("Attach files")}
              disabled={!controls?.attach}
              data-mobile-part="composer-icon-btn"
              onClick={() => fileInput.current?.click()}
            >
              <Plus size={20} />
            </button>
            {room ? (
              <>
                <button
                  type="button"
                  aria-label={english ? gt("Mention members") : gt("点名成员")}
                  aria-expanded={pickerOpen}
                  disabled={isLocked || room.recordOnly || !room.members.length}
                  data-mobile-part="composer-icon-btn"
                  onClick={() => setPickerOpen(!pickerOpen)}
                >
                  <At size={20} />
                </button>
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
                  {english ? gt("Record only") : gt("仅记录")}
                </button>
              </>
            ) : null}
            <button
              type="button"
              aria-label={
                room?.recordOnly ? (english ? gt("Save note") : gt("保存记录")) : gt("发送消息")
              }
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

function MobileQueueActions({
  queue,
  name,
  dispatch,
}: Controls["queues"][number] & Pick<Controls, "dispatch">) {
  const gt = useGT();
  const { activeRun, pausedQueue } = queue;
  const [feedback, setFeedback] = useState<"pending" | QueueReceiptOutcome>();
  const busy = !dispatch || feedback === "pending" || feedback?.kind === "unknown";
  const run = async (command: CommandEnvelope | null) => {
    if (!command || feedback === "pending" || !dispatch) return;
    setFeedback("pending");
    const outcome = await dispatch(command).catch(() => ({ kind: "unknown" }) as const);
    setFeedback(outcome);
  };
  return (
    <div data-mobile-part="queue-actions">
      {activeRun && (
        <button
          type="button"
          data-mobile-part="stop"
          disabled={!dispatch || feedback === "pending"}
          onClick={() => void run(stopActiveRun(queue, newExodusRequestId()))}
        >
          <Stop size={16} weight="fill" aria-hidden />
          {gt("Stop")} {name}
        </button>
      )}
      {pausedQueue.isPaused && (
        <>
          <span role="status">
            {name} <QueuePauseLabel count={pausedQueue.heldCount} />
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(resumePausedQueue(queue, newExodusRequestId(), pausedQueue.pauseVersion))
            }
          >
            {gt("Resume")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(clearPausedQueue(queue, newExodusRequestId(), pausedQueue.pauseVersion))
            }
          >
            {gt("Clear", { $context: "clear paused queue" })}
          </button>
        </>
      )}
      <QueueActionFeedback
        failure={feedback === "pending" || feedback?.kind === "success" ? undefined : feedback}
      />
    </div>
  );
}
