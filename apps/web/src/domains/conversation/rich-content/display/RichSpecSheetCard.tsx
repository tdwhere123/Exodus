import type {
  RichSpecItem,
  RichSpecItemValue,
  RichSpecSheetComponent,
} from "@exodus/contracts/content";
import { msg, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/ui/cn";
import { writeTextToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { Check, Copy } from "~/ui/icons";
import { toastManager } from "~/ui/layout/toast";

import { UNKNOWN_DISPLAY_VALUE } from "./richDisplayFormat";
import "./rich-display.css";
import "./rich-structured.css";

export interface RichSpecSheetCardProps {
  readonly component: RichSpecSheetComponent;
  readonly className?: string | undefined;
}

interface KeyedSpecEntry {
  readonly item: RichSpecItem;
  readonly itemKey: string;
}

function buildKeyedSpecItems(items: ReadonlyArray<RichSpecItem>): ReadonlyArray<KeyedSpecEntry> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = item.itemId ?? item.label;
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return {
      item,
      itemKey: JSON.stringify([base, seen]),
    };
  });
}

function formatSpecItemValue(
  value: RichSpecItemValue | undefined,
  resolve: MessageResolver,
): {
  readonly text: string;
  readonly copyText: string | null;
  readonly unknown: boolean;
  readonly numeric: boolean;
} {
  if (value === null || value === undefined) {
    return { text: UNKNOWN_DISPLAY_VALUE, copyText: null, unknown: true, numeric: false };
  }
  if (typeof value === "boolean") {
    const text = value ? resolve(msg("Yes")) : resolve(msg("No"));
    return { text, copyText: String(value), unknown: false, numeric: false };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return { text: UNKNOWN_DISPLAY_VALUE, copyText: null, unknown: true, numeric: false };
    }
    const text = String(value);
    return { text, copyText: text, unknown: false, numeric: true };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { text: UNKNOWN_DISPLAY_VALUE, copyText: null, unknown: true, numeric: false };
  }
  return { text: trimmed, copyText: trimmed, unknown: false, numeric: false };
}

export function RichSpecSheetCard({ component, className }: RichSpecSheetCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const [copiedItem, setCopiedItem] = useState<{ itemKey: string; text: string } | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const copyAttemptRef = useRef<symbol | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- releases the copy timer and ignores completions after unmount
  useEffect(() => {
    return () => {
      copyAttemptRef.current = null;
      if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current);
    };
  }, []);

  const headingTitle = component.title ?? gt("Specifications");
  const showHeader = component.title !== undefined || component.subtitle !== undefined;
  const entries = buildKeyedSpecItems(component.items);

  const handleCopy = async (itemKey: string, copyText: string) => {
    // Clipboard writes cannot be cancelled or safely reordered.
    if (copyAttemptRef.current !== null) return;
    const attempt = Symbol();
    copyAttemptRef.current = attempt;
    setPendingKey(itemKey);
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    setCopiedItem(null);

    let didCopy = false;
    try {
      didCopy = await writeTextToClipboard(copyText);
    } catch {
      // Do not surface browser error details or the copied value in a notice.
    }
    if (copyAttemptRef.current !== attempt) return;
    copyAttemptRef.current = null;
    setPendingKey(null);
    if (!didCopy) {
      toastManager.add({ type: "error", title: gt("Failed to copy text to the clipboard.") });
      return;
    }

    setCopiedItem({ itemKey, text: copyText });
    const resetTimer = setTimeout(() => {
      if (resetTimerRef.current !== resetTimer) return;
      resetTimerRef.current = null;
      setCopiedItem(null);
    }, 1500);
    resetTimerRef.current = resetTimer;
  };

  return (
    <section
      aria-label={headingTitle}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="spec_sheet"
      data-slot="rich-spec-sheet-card"
    >
      {showHeader && (
        <div data-slot="rich-spec-header">
          <div data-slot="rich-spec-heading-stack">
            {component.title !== undefined && (
              <h4 data-slot="rich-card-title">{component.title}</h4>
            )}
            {component.subtitle !== undefined && (
              <p data-slot="rich-spec-subtitle">{component.subtitle}</p>
            )}
          </div>
        </div>
      )}

      <dl data-slot="rich-spec-list">
        {entries.map(({ item, itemKey }) => {
          const formatted = formatSpecItemValue(item.value, messages);
          const useMono = !formatted.unknown && (item.mono === true || formatted.numeric);
          const copyText = item.copyable === true ? formatted.copyText : null;
          const isCopied =
            copyText !== null && copiedItem?.itemKey === itemKey && copiedItem.text === copyText;

          return (
            <div data-slot="rich-spec-row" key={itemKey}>
              <dt data-slot="rich-spec-label">{item.label}</dt>
              <dd data-slot="rich-spec-value-cell">
                <span
                  data-ex-tabular={useMono ? "" : undefined}
                  data-mono={useMono ? "true" : undefined}
                  data-slot="rich-spec-value"
                  data-unknown={formatted.unknown ? "true" : undefined}
                >
                  {formatted.text}
                </span>
                {copyText !== null && (
                  <button
                    aria-busy={pendingKey === itemKey || undefined}
                    aria-disabled={pendingKey !== null || undefined}
                    aria-label={
                      isCopied
                        ? gt("Copied {label}", { label: item.label })
                        : gt("Copy {label}", { label: item.label })
                    }
                    data-copied={isCopied ? "true" : undefined}
                    data-slot="rich-spec-copy"
                    onClick={() => void handleCopy(itemKey, copyText)}
                    type="button"
                  >
                    {isCopied ? <Check aria-hidden size={12} /> : <Copy aria-hidden size={12} />}
                  </button>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
