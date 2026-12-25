import { ArrowUp, CaretDown, CaretUp, Microphone, Paperclip, Plus } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import type { MobileComposerSendPhase } from "../mobileState";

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
      <span data-mobile-part="resource-toggle">
        {expanded ? gt("收起") : gt("展开")}
        {expanded ? <CaretDown size={12} weight="bold" /> : <CaretUp size={12} weight="bold" />}
      </span>
    </button>
  );
}

export function MobileDynamicComposer({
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
  const isTyping = value.trim().length > 0 || value.includes("\n");
  const mode = isTyping ? "typing" : "idle";
  const isSending = sendPhase === "sending";
  const isUnknown = sendPhase === "unknown";
  const isError = sendPhase === "error";
  const isLocked = isSending || isUnknown;
  const submitDisabled = isLocked || !canSend || value.trim().length === 0;

  return (
    <div data-mobile-slot="dynamic-composer" data-mode={mode} data-send-phase={sendPhase}>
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

      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          {mode === "idle" ? (
            <div data-mobile-part="composer-idle-row">
              <button
                type="button"
                aria-label={gt("添加附件")}
                data-mobile-part="composer-icon-btn"
              >
                <Plus size={19} weight="regular" />
              </button>
              <input
                type="text"
                value={value}
                disabled={isUnknown}
                placeholder={placeholder}
                aria-label={placeholder}
                data-mobile-part="composer-input"
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !submitDisabled) {
                    event.preventDefault();
                    onSend();
                  }
                }}
              />
              <button
                type="button"
                aria-label={gt("语音输入")}
                data-mobile-part="composer-icon-btn"
              >
                <Microphone size={18} weight="regular" />
              </button>
              <button
                type="button"
                aria-label={gt("发送消息")}
                disabled={submitDisabled}
                data-mobile-part="composer-send-btn"
                onClick={onSend}
              >
                <ArrowUp size={18} weight="bold" />
              </button>
            </div>
          ) : (
            <div data-mobile-part="composer-typing-wrap">
              <textarea
                value={value}
                disabled={isUnknown}
                rows={Math.min(4, Math.max(2, value.split("\n").length))}
                placeholder={placeholder}
                aria-label={placeholder}
                data-mobile-part="composer-textarea"
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.metaKey || event.ctrlKey) &&
                    !submitDisabled
                  ) {
                    event.preventDefault();
                    onSend();
                  }
                }}
              />
              <div data-mobile-part="row-between">
                <button
                  type="button"
                  aria-label={gt("添加附件")}
                  data-mobile-part="composer-icon-btn"
                >
                  <Plus size={19} weight="regular" />
                </button>
                <button
                  type="button"
                  aria-label={gt("发送消息")}
                  disabled={submitDisabled}
                  data-mobile-part="composer-send-btn"
                  onClick={onSend}
                >
                  <ArrowUp size={18} weight="bold" />
                </button>
              </div>
            </div>
          )}
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}
