import { useGT } from "gt-react";
import { useIsPresent } from "motion/react";
import {
  useEffect,
  useLayoutEffect,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { observeResize } from "../dom/observeResize";
import { cn } from "../cn";
import { X } from "../icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../overlays/tooltip";
import {
  computeHorizontalOverflowState,
  isSameOverflowState,
  NO_HORIZONTAL_OVERFLOW,
  resolveRovingIndex,
} from "./tabOverflow";
import "./navigation.css";

export interface TabStripWriter {
  readonly name: string;
  readonly avatarSrc?: string;
}

export interface TabStripItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly dirty?: boolean;
  readonly closable?: boolean;
  readonly activeWriter?: TabStripWriter | null;
  readonly tooltip?: string;
}

export interface TabStripProps {
  readonly items: ReadonlyArray<TabStripItem>;
  readonly activeId: string | null;
  readonly onActivate: (id: string) => void;
  readonly onClose?: (id: string) => void;
  /** Opt in only when the host can restore focus after a tab or its entire strip disappears. */
  readonly onKeyboardClose?: (id: string, trigger: HTMLButtonElement) => void;
  readonly ariaLabel: string;
  readonly trailing?: ReactNode;
  readonly className?: string;
}

/** Third-tier flat document strip: underline for the active file, dot for unsaved edits. */
export function TabStrip({
  items,
  activeId,
  onActivate,
  onClose,
  onKeyboardClose,
  ariaLabel,
  trailing,
  className,
}: TabStripProps) {
  const present = useIsPresent();
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const overflow = useHorizontalOverflow(scroller);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- imperatively reveals the newly active tab inside the horizontal scroller; no React state is written
  useEffect(() => {
    if (!scroller || activeId === null) return;
    for (const tab of scroller.querySelectorAll<HTMLElement>('[data-slot="tab-strip-tab"]')) {
      if (tab.dataset.tabId === activeId)
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [scroller, activeId]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = items.findIndex((item) => item.id === activeId);
    const next = resolveRovingIndex(event.key, items.length, current);
    const target = next === null ? undefined : items[next];
    if (!target) return;
    event.preventDefault();
    onActivate(target.id);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next ?? 0]?.focus();
  };

  return (
    <div
      data-slot="tab-strip"
      inert={onKeyboardClose && !present ? true : undefined}
      className={cn(className)}
    >
      <div
        ref={setScroller}
        data-slot="tab-strip-scroller"
        data-overflow={overflow.hasOverflow ? "" : undefined}
        data-overflow-start={overflow.canScrollStart ? "" : undefined}
        data-overflow-end={overflow.canScrollEnd ? "" : undefined}
      >
        <div
          role="tablist"
          aria-label={ariaLabel}
          aria-orientation="horizontal"
          data-slot="tab-strip-list"
          onKeyDown={handleKeyDown}
        >
          {items.map((item) => (
            <TabStripTab
              key={item.id}
              item={item}
              active={item.id === activeId}
              onActivate={onActivate}
              onClose={onClose}
              onKeyboardClose={onKeyboardClose}
            />
          ))}
        </div>
      </div>
      {trailing ? <div data-slot="tab-strip-trailing">{trailing}</div> : null}
    </div>
  );
}

function useHorizontalOverflow(scroller: HTMLDivElement | null) {
  const [overflow, setOverflow] = useState(NO_HORIZONTAL_OVERFLOW);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors scroll geometry (scroll + resize of scroller and track) into edge-fade state before paint
  useLayoutEffect(() => {
    if (!scroller) return;
    const measure = () => {
      const next = computeHorizontalOverflowState(scroller);
      setOverflow((current) => (isSameOverflowState(current, next) ? current : next));
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    const track = scroller.firstElementChild;
    const stopObserving = observeResize(track ? [scroller, track] : scroller, measure);
    return () => {
      scroller.removeEventListener("scroll", measure);
      stopObserving();
    };
  }, [scroller]);
  return overflow;
}

function TabStripTab({
  item,
  active,
  onActivate,
  onClose,
  onKeyboardClose,
}: {
  readonly item: TabStripItem;
  readonly active: boolean;
  readonly onActivate: (id: string) => void;
  readonly onClose: TabStripProps["onClose"];
  readonly onKeyboardClose: TabStripProps["onKeyboardClose"];
}) {
  const gt = useGT();
  const close = item.closable && onClose ? () => onClose(item.id) : null;
  const handleAuxClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 1 || !close) return;
    event.preventDefault();
    close();
  };
  const trigger = (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-slot="tab-strip-trigger"
      onClick={() => onActivate(item.id)}
      onKeyDown={(event) => {
        if (!close || !onKeyboardClose || (event.key !== "Delete" && event.key !== "Backspace"))
          return;
        if (
          event.target !== event.currentTarget ||
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onKeyboardClose(item.id, event.currentTarget);
      }}
    >
      {item.icon ? (
        <span data-slot="tab-strip-icon" aria-hidden="true">
          {item.icon}
        </span>
      ) : null}
      <span data-slot="tab-strip-label">{item.label}</span>
      {item.dirty ? <span className="sr-only">{gt("Unsaved changes")}</span> : null}
      {item.activeWriter ? <TabStripWriterAvatar writer={item.activeWriter} /> : null}
    </button>
  );
  return (
    <div
      role="presentation"
      data-slot="tab-strip-tab"
      data-tab-id={item.id}
      data-active={active ? "" : undefined}
      data-dirty={item.dirty ? "" : undefined}
      onMouseDown={preventMiddleClickAutoscroll}
      onAuxClick={handleAuxClick}
    >
      {item.tooltip ? (
        <Tooltip>
          <TooltipTrigger render={trigger} />
          <TooltipPopup>{item.tooltip}</TooltipPopup>
        </Tooltip>
      ) : (
        trigger
      )}
      {close ? (
        <button
          type="button"
          tabIndex={-1}
          data-slot="tab-strip-close"
          aria-label={gt("Close {label}", { label: item.label })}
          onClick={close}
        >
          {item.dirty ? <span data-slot="tab-strip-dirty" aria-hidden="true" /> : null}
          <X aria-hidden="true" data-slot="tab-strip-close-icon" />
        </button>
      ) : item.dirty ? (
        <span data-slot="tab-strip-dirty" aria-hidden="true" />
      ) : null}
    </div>
  );
}

function preventMiddleClickAutoscroll(event: MouseEvent<HTMLDivElement>) {
  if (event.button === 1) event.preventDefault();
}

function TabStripWriterAvatar({ writer }: { readonly writer: TabStripWriter }) {
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt("Being edited by {name}", { name: writer.name })}
      data-slot="tab-strip-writer"
    >
      {writer.avatarSrc ? (
        <img src={writer.avatarSrc} alt="" draggable={false} />
      ) : (
        <span aria-hidden="true">{writer.name.slice(0, 1)}</span>
      )}
    </span>
  );
}
