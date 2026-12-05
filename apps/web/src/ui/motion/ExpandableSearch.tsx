import { useGT } from "gt-react";
import { motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

import { cn } from "../cn";
import { MagnifyingGlass, X } from "../icons";
import { INSTANT_TRANSITION, SPRING_SNAP, useExodusReducedMotion } from "./motionTokens";
import "./motion.css";

export interface ExpandableSearchProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string;
  readonly ariaLabel: string;
  readonly shortcutHint?: string;
  readonly expanded?: boolean;
  readonly onExpandedChange?: (expanded: boolean) => void;
  /** Skip the expand spring. The contacts search stays open and must not bounce. */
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
  const [internalExpanded, setInternalExpanded] = useState(value.length > 0);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnFocusToTriggerRef = useRef(false);

  const isExpanded = expanded ?? (internalExpanded || value.length > 0);
  const resolvedPlaceholder = placeholder ?? gt("Search");
  const transition = still || reducedMotion ? INSTANT_TRANSITION : SPRING_SNAP;

  const setExpanded = (nextExpanded: boolean) => {
    if (expanded === undefined) setInternalExpanded(nextExpanded);
    onExpandedChange?.(nextExpanded);
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the conversation shortcut asks this field to take focus
  useLayoutEffect(() => {
    if (focusRequestId === 0 || holdFocus) return;
    if (expanded === undefined) setInternalExpanded(true);
    onExpandedChange?.(true);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [expanded, focusRequestId, holdFocus, isExpanded, onExpandedChange]);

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
    <motion.div
      data-slot="expandable-search"
      data-expanded={isExpanded ? "" : undefined}
      className={cn(className)}
      layout={!reducedMotion && !still}
      transition={transition}
      onBlur={handleContainerBlur}
    >
      {isExpanded ? (
        <motion.div
          key="field"
          data-slot="expandable-search-field"
          initial={still || reducedMotion ? false : { opacity: 0, scaleX: 0.92 }}
          animate={{ opacity: 1, scaleX: 1 }}
          transition={transition}
          style={{ transformOrigin: "left center" }}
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
    </motion.div>
  );
}
