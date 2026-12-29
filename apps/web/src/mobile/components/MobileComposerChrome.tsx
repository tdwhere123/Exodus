import {
  ArrowUp,
  At,
  CaretUp,
  Paperclip,
  Plus,
  Stop,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { T, useGT, useLocale } from "gt-react";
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
  const thinking = controls?.queues.filter((entry) => entry.thinking) ?? [];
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
      {controls?.main && (
        <div className="flex min-w-0 items-center gap-1">
          <MainMatterMenu key={controls.main.target.conversationId} {...controls.main} />
          <span className="truncate">{controls.main.target.projectName ?? gt("No folder")}</span>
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
          {english ? gt("Review unconfirmed message") : gt("查看待核对消息")}
        </button>
      ) : isUnknown ? (
        <div role="alert" data-mobile-part="composer-status-bar" data-tone="warning">
          <span>
            {english
              ? gt("The original may already have been sent. A new message may duplicate it.")
              : gt("原消息可能已发出，另发可能重复。")}
          </span>
          <span data-mobile-part="composer-status-actions">
            {canRetryUnknown && onRetryUnknown && (
              <button type="button" data-mobile-part="composer-status-btn" onClick={onRetryUnknown}>
                {english ? gt("Check and retry original message") : gt("核对并重试原消息")}
              </button>
            )}
            {controls && (
              <button
                type="button"
                data-mobile-part="composer-status-btn"
                onClick={controls.editAsNew}
              >
                {english ? gt("Edit as a new message") : gt("编辑后另发一条")}
              </button>
            )}
            {onDismissRecovery && (
              <button
                type="button"
                data-mobile-part="composer-status-btn"
                data-muted="true"
                onClick={onDismissRecovery}
              >
                {english ? gt("Later") : gt("稍后")}
              </button>
            )}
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

      {controls?.model && (
        <div role="status" data-mobile-part="composer-status-bar">
          {controls.model.state?.phase === "sending" ? (
            english ? (
              gt("Confirming Bot defaults…")
            ) : (
              gt("正在确认 Bot 默认配置…")
            )
          ) : controls.model.state?.phase === "unknown" ? (
            <button
              type="button"
              data-mobile-part="composer-status-btn"
              disabled={!controls.model.retry}
              onClick={controls.model.retry}
            >
              {english ? gt("Check original model change") : gt("核对原模型变更")}
            </button>
          ) : (
            <>
              {controls.model.state?.phase === "error" && (
                <span>{english ? gt("Change rejected") : gt("变更未受理")}</span>
              )}
              {controls.model.selection ? (
                <span>
                  {english ? gt("Bot default") : gt("Bot 默认")} · {controls.model.selection.model}{" "}
                  · {controls.model.selection.effort ?? (english ? gt("Auto") : gt("自动"))}
                </span>
              ) : english ? (
                gt("No default model")
              ) : (
                gt("未配置默认模型")
              )}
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
            {english
              ? gt("Remove delivery items to save a note, or switch to send.")
              : gt("仅记录需移除投递项，也可改为发送。")}{" "}
            {[...selected.map((member) => member.name), ...room.materials].join(" · ")}
          </span>
          <button
            type="button"
            data-mobile-part="composer-status-btn"
            disabled={isLocked}
            onClick={room.clearDelivery}
          >
            {english ? gt("Remove delivery items") : gt("清除投递项")}
          </button>
          <button
            type="button"
            data-mobile-part="composer-status-btn"
            disabled={isLocked}
            onClick={room.toggleRecordOnly}
          >
            {english ? gt("Switch to send") : gt("改为发送")}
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
      {thinking.length > 0 && (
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
                  <span role="status">{english ? gt("Reattach file") : gt("请重新添加")}</span>
                ) : null}
                <button
                  type="button"
                  disabled={isLocked}
                  aria-label={
                    english
                      ? gt("Remove {name}", { name: file.name })
                      : gt("移除 {name}", { name: file.name })
                  }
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

function MobileQueueActions({ controls, botId }: { controls: Controls; botId: BotId }) {
  const gt = useGT();
  const english = useLocale().startsWith("en");
  const queue = controls.queues.find(
    ({ queue }) => queue.scope.kind !== "fork" && queue.scope.botId === botId,
  )?.queue;
  const name = controls.botNames.get(botId) ?? botId;
  const stop = useMobileComposerControl(controls.controlOwner, botId, "stop");
  const hold = useMobileComposerControl(controls.controlOwner, botId, "queue");
  if (!queue && !stop.pending && !hold.pending) return null;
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
              {english ? gt("Waiting for receipt…") : gt("等待回执…")}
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
            {english ? gt("Check original action") : gt("核对原操作")} · {name} · {action}
          </button>
        );
      })}
    </div>
  );
}
