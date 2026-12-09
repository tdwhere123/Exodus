import { useGT } from "gt-react";
import { motion } from "motion/react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";

import { cn } from "../cn";
import { MagnifyingGlass, X } from "../icons";
import { CARD_TRANSITION, useExodusReducedMotion } from "./motionTokens";
import "./motion.css";
import "./expandable-search.css";

export interface ExpandableSearchProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string;
  readonly ariaLabel: string;
  readonly shortcutHint?: string;
  readonly expanded?: boolean;
  readonly onExpandedChange?: (expanded: boolean) => void;
  /** Skip the reveal motion. The contacts search stays open. */
  readonly still?: boolean;
  /** Bumped by the conversation shortcut so this field receives focus. */
  readonly focusRequestId?: number;
  /** The collapsed rail hides this field. Hold focus until that rail is open. */
  readonly holdFocus?: boolean;
  readonly className?: string;
}

export interface ExpandableSearchEscapeOutcome {
  readonly clearValue: boolean;
  readonly collapse: boolean;
}

export function resolveExpandableSearchEscape(value: string): ExpandableSearchEscapeOutcome {
  return {
    clearValue: value.length > 0,
    collapse: true,
  };
}

export function ExpandableSearch({
  value,
  onValueChange,
  placeholder,
  ariaLabel,
  shortcutHint,
  expanded,
  onExpandedChange,
  still = false,
  focusRequestId = 0,
  holdFocus = false,
  className,
}: ExpandableSearchProps) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const [internal, setInternal] = useState({
    open: value.length > 0,
    focusRequestId: 0,
    notifyRequestId: 0,
  });
  if (
    expanded === undefined &&
    !holdFocus &&
    focusRequestId !== 0 &&
    focusRequestId !== internal.focusRequestId
  ) {
    setInternal({
      open: true,
      focusRequestId,
      notifyRequestId: !internal.open && value.length === 0 ? focusRequestId : 0,
    });
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnFocusToTriggerRef = useRef(false);
  const handledFocusRequestRef = useRef(0);

  const isExpanded = expanded ?? (internal.open || value.length > 0);
  const resolvedPlaceholder = placeholder ?? gt("Search");
  const animateReveal = !still && !reducedMotion;

  const setExpanded = (nextExpanded: boolean) => {
    if (expanded === undefined) setInternal((previous) => ({ ...previous, open: nextExpanded }));
    onExpandedChange?.(nextExpanded);
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the conversation shortcut asks this field to take focus
  useLayoutEffect(() => {
    if (focusRequestId === 0 || handledFocusRequestRef.current === focusRequestId || holdFocus)
      return;
    if (!isExpanded) {
      onExpandedChange?.(true);
      return;
    }
    const input = inputRef.current;
    if (!input) return;
    handledFocusRequestRef.current = focusRequestId;
    if (expanded === undefined && internal.notifyRequestId === focusRequestId) {
      onExpandedChange?.(true);
    }
    input.focus();
    input.select();
  }, [expanded, focusRequestId, holdFocus, internal.notifyRequestId, isExpanded, onExpandedChange]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- focuses the newly revealed search input or restores trigger focus on Escape collapse
  useEffect(() => {
    if (holdFocus) return;
    if (isExpanded) {
      inputRef.current?.focus();
      return;
    }
    if (returnFocusToTriggerRef.current) {
      returnFocusToTriggerRef.current = false;
      triggerRef.current?.focus();
    }
  }, [holdFocus, isExpanded]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    const outcome = resolveExpandableSearchEscape(value);
    if (outcome.clearValue) onValueChange("");
    if (outcome.collapse) {
      returnFocusToTriggerRef.current = true;
      setExpanded(false);
    }
  };

  const handleContainerBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!isExpanded || value.length > 0) return;
    const nextFocused = event.relatedTarget;
    if (nextFocused instanceof Node && event.currentTarget.contains(nextFocused)) return;
    setExpanded(false);
  };

  return (
    <div
      data-slot="expandable-search"
      data-expanded={isExpanded ? "" : undefined}
      className={cn(className)}
      onBlur={handleContainerBlur}
    >
      {isExpanded ? (
        <motion.div
          key="field"
          data-slot="expandable-search-field"
          // Reveal the full-size field without scaling its glyphs or text.
          initial={animateReveal ? { opacity: 0, clipPath: "inset(-4px 75% -4px -4px)" } : false}
          animate={
            animateReveal
              ? {
                  opacity: 1,
                  clipPath: "inset(-4px -2% -4px -4px)",
                  transitionEnd: { clipPath: "none" },
                }
              : { opacity: 1, clipPath: "none" }
          }
          transition={animateReveal ? CARD_TRANSITION : { duration: 0 }}
        >
          <span data-slot="expandable-search-icon" aria-hidden="true">
            <MagnifyingGlass size={14} weight="regular" />
          </span>
          <input
            ref={inputRef}
            type="search"
            data-slot="expandable-search-input"
            aria-label={ariaLabel}
            placeholder={resolvedPlaceholder}
            value={value}
            spellCheck={false}
            onChange={(event) => onValueChange(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
          />
          {value.length > 0 ? (
            <button
              type="button"
              data-slot="expandable-search-clear"
              aria-label={gt("Clear search")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onValueChange("");
                inputRef.current?.focus();
              }}
            >
              <X size={12} weight="regular" aria-hidden="true" />
            </button>
          ) : shortcutHint ? (
            <kbd data-slot="expandable-search-shortcut">{shortcutHint}</kbd>
          ) : null}
        </motion.div>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          data-slot="expandable-search-trigger"
          aria-label={ariaLabel}
          aria-expanded={false}
          onClick={() => setExpanded(true)}
        >
          <MagnifyingGlass size={15} weight="regular" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
