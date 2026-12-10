import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ClipboardEvent,
  type CompositionEvent,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from "react";
import { observeResize } from "~/ui/dom/observeResize";
import type { BotMention } from "../../controls/botMention";
import {
  applyDisplayEditToSerialized,
  buildDisplayMentions,
  displayOffsetToRawOffset,
  insertBotMentionAtSelection,
  rawOffsetToDisplayOffset,
  resolveAtomicMentionRemoval,
} from "./botMentionMapper";

export interface ComposerMentionHandle {
  focus: () => void;
  insertBotMention: (mention: BotMention) => void;
}

export interface ComposerTextareaCommandKeyEvent {
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  readonly which: number;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly preventDefault: () => void;
}

export interface ComposerMentionTextareaProps {
  readonly id?: string | undefined;
  readonly value: string;
  readonly cursor?: number | undefined;
  readonly mentionOpen?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly ariaLabel: string;
  readonly ariaExpanded?: boolean | undefined;
  readonly placeholder?: string | undefined;
  readonly rows?: number | undefined;
  readonly className?: string | undefined;
  readonly textareaRef?: Ref<HTMLTextAreaElement | null> | undefined;
  readonly mentionHandleRef?: RefObject<ComposerMentionHandle | null> | undefined;
  readonly onPaste?: ((event: ClipboardEvent<HTMLTextAreaElement>) => void) | undefined;
  readonly onValueChange: (nextValue: string, nextCursor: number) => void;
  readonly onCursorChange?: ((nextCursor: number) => void) | undefined;
  readonly onCommandKeyDown?: ((event: ComposerTextareaCommandKeyEvent) => void) | undefined;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T): void {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
    return;
  }
  ref.current = value;
}

function syncBackdropMetrics(
  input: HTMLTextAreaElement | null,
  backdrop: HTMLElement | null,
): void {
  if (!input || !backdrop) return;
  backdrop.scrollTop = input.scrollTop;
  backdrop.style.width = `${input.clientWidth}px`;
}

export function ComposerMentionTextarea({
  id,
  value,
  cursor,
  mentionOpen = false,
  disabled = false,
  readOnly = false,
  ariaLabel,
  ariaExpanded,
  placeholder,
  rows = 2,
  className,
  textareaRef,
  mentionHandleRef,
  onPaste,
  onValueChange,
  onCursorChange,
  onCommandKeyDown,
}: ComposerMentionTextareaProps) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const lastDomRef = useRef<{ value: string; rawCursor: number | undefined }>({
    value,
    rawCursor: cursor,
  });
  const pendingDisplayCursorRef = useRef<number | null>(null);

  const display = buildDisplayMentions(value);
  const hasMentions = display.spans.length > 0;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes ResizeObserver so the mention backdrop wrapping width tracks textarea.clientWidth
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    syncBackdropMetrics(input, backdropRef.current);
    return observeResize(input, () => syncBackdropMetrics(input, backdropRef.current));
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps backdrop scrollTop/width and the native textarea caret synchronized with controlled serialized mentions
  useLayoutEffect(() => {
    const input = inputRef.current;
    syncBackdropMetrics(input, backdropRef.current);
    if (!input || composingRef.current) {
      lastDomRef.current = { value, rawCursor: cursor };
      return;
    }

    const pendingDisplay = pendingDisplayCursorRef.current;
    pendingDisplayCursorRef.current = null;
    const prev = lastDomRef.current;
    const propChangedExternally =
      prev.value !== value || (cursor !== undefined && cursor !== prev.rawCursor);
    lastDomRef.current = { value, rawCursor: cursor };

    if (pendingDisplay !== null) {
      input.setSelectionRange(pendingDisplay, pendingDisplay);
      return;
    }

    if (
      propChangedExternally &&
      cursor !== undefined &&
      typeof document !== "undefined" &&
      document.activeElement === input
    ) {
      const targetDisplayCursor = rawOffsetToDisplayOffset(value, cursor);
      if (
        input.selectionStart !== targetDisplayCursor ||
        input.selectionEnd !== targetDisplayCursor
      ) {
        input.setSelectionRange(targetDisplayCursor, targetDisplayCursor);
      }
    }
  }, [value, cursor]);

  useImperativeHandle(mentionHandleRef, () => ({
    focus: () => inputRef.current?.focus({ preventScroll: true }),
    insertBotMention: (mention) => {
      if (disabled || readOnly) return;
      const input = inputRef.current;
      const defaultEnd = rawOffsetToDisplayOffset(value, cursor ?? value.length);
      const selectionStart = input?.selectionStart ?? defaultEnd;
      const selectionEnd = input?.selectionEnd ?? selectionStart;
      const next = insertBotMentionAtSelection({
        serialized: value,
        selectionStart,
        selectionEnd,
        mention,
      });
      pendingDisplayCursorRef.current = next.displayCursor;
      lastDomRef.current = { value: next.text, rawCursor: next.rawCursor };
      onValueChange(next.text, next.rawCursor);
      input?.focus({ preventScroll: true });
    },
  }));

  const handleChange = (nextDisplayValue: string, nextDisplayEnd: number) => {
    const next = applyDisplayEditToSerialized(value, nextDisplayValue, nextDisplayEnd);
    const snappedDisplay = hasMentions
      ? rawOffsetToDisplayOffset(next.text, next.cursor)
      : next.cursor;
    if (hasMentions && !composingRef.current && snappedDisplay !== nextDisplayEnd) {
      pendingDisplayCursorRef.current = snappedDisplay;
    }
    lastDomRef.current = { value: next.text, rawCursor: next.cursor };
    onValueChange(next.text, next.cursor);
  };

  const handleSelect = (selectionStart: number) => {
    if (composingRef.current) return;
    const rawCursor = hasMentions
      ? displayOffsetToRawOffset(value, selectionStart, display)
      : selectionStart;
    if (lastDomRef.current.rawCursor === rawCursor) return;
    lastDomRef.current = { value, rawCursor };
    onCursorChange?.(rawCursor);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const nativeComposing =
      composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;

    if (
      !nativeComposing &&
      !mentionOpen &&
      !readOnly &&
      !disabled &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.key === "Backspace" || event.key === "Delete")
    ) {
      const removed = resolveAtomicMentionRemoval({
        serialized: value,
        key: event.key,
        selectionStart: event.currentTarget.selectionStart ?? 0,
        selectionEnd: event.currentTarget.selectionEnd ?? 0,
      });
      if (removed !== null) {
        event.preventDefault();
        pendingDisplayCursorRef.current = removed.displayCursor;
        lastDomRef.current = { value: removed.text, rawCursor: removed.rawCursor };
        onValueChange(removed.text, removed.rawCursor);
        return;
      }
    }

    onCommandKeyDown?.({
      key: event.key,
      isComposing: event.nativeEvent.isComposing,
      keyCode: event.nativeEvent.keyCode,
      which: event.nativeEvent.which,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      preventDefault: () => event.preventDefault(),
    });
  };

  const handleCompositionEnd = (event: CompositionEvent<HTMLTextAreaElement>) => {
    composingRef.current = false;
    const domValue = event.currentTarget.value;
    const domEnd = event.currentTarget.selectionEnd ?? domValue.length;
    if (domValue !== display.displayText) {
      handleChange(domValue, domEnd);
    } else {
      handleSelect(domEnd);
    }
  };

  const renderBackdropSegments = () => {
    if (!hasMentions) return null;
    const parts: Array<
      string | { readonly botId: string; readonly label: string; readonly key: number }
    > = [];
    let pos = 0;
    for (const span of display.spans) {
      if (span.displayStart > pos) {
        parts.push(display.displayText.slice(pos, span.displayStart));
      }
      parts.push({ botId: span.botId, label: span.label, key: span.displayStart });
      pos = span.displayEnd;
    }
    if (pos < display.displayText.length) {
      parts.push(display.displayText.slice(pos));
    }
    // Trailing empty line mirrors textarea intrinsic height when text ends with a newline.
    if (display.displayText.endsWith("\n")) {
      parts.push("\u200b");
    }

    return parts.map((part) =>
      typeof part === "string" ? (
        part
      ) : (
        <span
          key={part.key}
          data-slot="composer-bot-mention"
          data-bot-id={part.botId}
          data-bot-label={part.label}
        >
          @{part.label}
        </span>
      ),
    );
  };

  return (
    <div data-slot="composer-mention-editor">
      {hasMentions ? (
        <div ref={backdropRef} data-slot="composer-mention-backdrop" aria-hidden="true">
          {renderBackdropSegments()}
        </div>
      ) : null}
      <textarea
        ref={(node) => {
          inputRef.current = node;
          assignRef(textareaRef, node);
          syncBackdropMetrics(node, backdropRef.current);
        }}
        id={id}
        data-slot="composer-input"
        data-has-mentions={hasMentions ? "true" : undefined}
        aria-label={ariaLabel}
        aria-expanded={ariaExpanded}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        value={display.displayText}
        rows={rows}
        className={className}
        onPaste={onPaste}
        onScroll={(event) => syncBackdropMetrics(event.currentTarget, backdropRef.current)}
        onChange={(event) =>
          handleChange(
            event.currentTarget.value,
            event.currentTarget.selectionEnd ?? event.currentTarget.value.length,
          )
        }
        onSelect={(event) => handleSelect(event.currentTarget.selectionStart ?? 0)}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={handleCompositionEnd}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
}
