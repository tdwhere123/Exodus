import { useState } from "react";
import { ContextRing } from "~/domains/relations/companion/CompanionCard";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";

// Isolated sample data. Only the conversation portion changes in this preview.
const limitTokens = 200_000;
const segments = [
  { title: { zh: "对话", en: "Chat" }, tokens: 31_800, compact: 9_640, color: "var(--ex-accent)" },
  { title: { zh: "文件", en: "Files" }, tokens: 12_500, color: "var(--ex-info)" },
  { title: { zh: "工具", en: "Tools" }, tokens: 7_320, color: "var(--ex-warning)" },
  { title: { zh: "系统", en: "System" }, tokens: 4_800, color: "var(--ex-text-muted)" },
];

export function ContextMeter({
  locale,
  compact,
  onChange,
}: {
  locale: SpecimenLocale;
  compact: boolean;
  onChange: (value: boolean) => void;
}) {
  const [highlight, setHighlight] = useState<number | null>(null);
  const parts = segments.map((part) => ({
    ...part,
    tokens: compact ? (part.compact ?? part.tokens) : part.tokens,
  }));
  const usedTokens = parts.reduce((sum, part) => sum + part.tokens, 0);
  const percent = Math.round((100 * usedTokens) / limitTokens);
  const current = highlight === null ? undefined : parts[highlight];
  const title = pick({ zh: "上下文", en: "Context" }, locale);
  const format = (n: number) => n.toLocaleString("en-US");
  return (
    <Popover onOpenChange={() => setHighlight(null)}>
      <PopoverTrigger data-meter-toggle="" aria-label={title + " " + percent + "%"}>
        <ContextRing usage={{ usedTokens, limitTokens }} size={12} showLabel={false} />
        {title} {percent}%
      </PopoverTrigger>
      <PopoverPopup
        data-context-meter=""
        side="top"
        align="start"
        width="md"
        sideOffset={8}
        data-ex-glass="dropdown"
      >
        <header>
          <PopoverTitle>{title}</PopoverTitle>
          {/* Production must request compaction for the active binding and wait for the
              backend projection before updating usage or showing a completed marker. */}
          <button type="button" onClick={() => onChange(!compact)}>
            {compact
              ? pick({ zh: "重置预览", en: "Reset preview" }, locale)
              : pick({ zh: "压缩上下文", en: "Compact context" }, locale)}
          </button>
        </header>
        <div data-meter-count="" aria-live="polite">
          <strong>{format(usedTokens)}</strong> / {format(limitTokens)} tokens
        </div>
        <div data-meter-bar="" aria-hidden="true">
          {parts.map((part, i) => (
            <span
              key={part.title.en}
              style={{ width: (part.tokens / limitTokens) * 100 + "%", background: part.color }}
              data-muted={(current && current !== part) || undefined}
              onPointerEnter={() => setHighlight(i)}
              onPointerLeave={() => setHighlight(null)}
            />
          ))}
        </div>
        <div data-meter-parts="">
          {parts.map((part, i) => (
            <button
              key={part.title.en}
              type="button"
              aria-pressed={highlight === i}
              onPointerEnter={(e) => {
                if (e.pointerType === "mouse") setHighlight(i);
              }}
              onPointerLeave={() => setHighlight(null)}
              onFocus={() => setHighlight(i)}
              onBlur={() => setHighlight(null)}
              onClick={() => setHighlight(i)}
            >
              <i style={{ background: part.color }} />
              {pick(part.title, locale)}
            </button>
          ))}
        </div>
        <small>
          {current ? pick(current.title, locale) : pick({ zh: "剩余", en: "Remaining" }, locale)}{" "}
          {format(current?.tokens ?? limitTokens - usedTokens)} tokens
        </small>
        <small data-meter-note="">
          {pick(
            {
              zh: "实验室预览，不影响实际会话。",
              en: "Lab preview only. Your session stays unchanged.",
            },
            locale,
          )}
        </small>
      </PopoverPopup>
    </Popover>
  );
}
