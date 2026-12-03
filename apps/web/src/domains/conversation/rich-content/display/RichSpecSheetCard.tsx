import type {
  RichSpecItem,
  RichSpecItemValue,
  RichSpecSheetComponent,
} from "@exodus/contracts/content";
import { msg, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/ui/cn";
import { Check, Copy } from "~/ui/icons";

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
      itemKey: seen === 1 ? base : `${base}#${seen}`,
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

function writeClipboardText(text: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {});
  }
}

export function RichSpecSheetCard({ component, className }: RichSpecSheetCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const headingTitle = component.title ?? gt("Specifications");
  const showHeader = component.title !== undefined || component.subtitle !== undefined;
  const entries = buildKeyedSpecItems(component.items);

  const handleCopy = (itemKey: string, copyText: string) => {
    writeClipboardText(copyText);
    setCopiedKey(itemKey);
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = setTimeout(() => {
      setCopiedKey((current) => (current === itemKey ? null : current));
      resetTimerRef.current = null;
    }, 1500);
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
          const isCopyable = item.copyable === true && formatted.copyText !== null;
          const isCopied = copiedKey === itemKey;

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
                {isCopyable && formatted.copyText !== null && (
                  <button
                    aria-label={
                      isCopied
                        ? gt("Copied {label}", { label: item.label })
                        : gt("Copy {label}", { label: item.label })
                    }
                    data-copied={isCopied ? "true" : undefined}
                    data-slot="rich-spec-copy"
                    onClick={() => handleCopy(itemKey, formatted.copyText!)}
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
