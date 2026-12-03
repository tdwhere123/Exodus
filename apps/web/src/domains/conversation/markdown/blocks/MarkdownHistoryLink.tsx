import type { AssistantCitation } from "@exodus/contracts/content";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { parseAssistantCitationHref } from "@exodus/shared/assistantCitations";
import { parseComposerContextHref } from "@exodus/shared/composerContextReferences";
import { parseHistoryLinkHref, type HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { parseThreadLinkHref } from "@exodus/shared/threadLinks";
import { T } from "gt-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { isMarkdownAlertKind, MarkdownAlertCallout } from "../markdownCalloutAndTemplate";
import { CITATION_ENDS_BLOCK, CITATION_LEADS_BLOCK } from "../pipeline/markdownHast.logic";
import type { MarkdownHostValue } from "../pipeline/markdownHostContext";
import { MarkdownThreadLink } from "./MarkdownThreadLink";
import { INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";

export interface ChatMarkdownContextReference {
  kind: string;
  contextId: string;
  label: string;
  leading?: boolean;
  trailing?: boolean;
}

const HOVER_OPEN_DELAY_MS = 120;
const HOVER_CLOSE_DELAY_MS = 90;

const CITATION_POPOVER_TRANSITION = {
  duration: 0.14,
  ease: [0.23, 1, 0.32, 1],
} as const;

let readingFontsRequested = false;

function ensureReadingFonts(): void {
  if (readingFontsRequested) return;
  readingFontsRequested = true;
  void import("~/fonts/reading-fonts.css");
}

function extractCitationInitial(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  const segments = trimmed.split(/[\\/]/u).filter(Boolean);
  const tail = segments[segments.length - 1] ?? trimmed;
  const match = /[\p{L}\p{N}]/u.exec(tail);
  return match ? match[0].toUpperCase() : fallback;
}

function formatCitationOffsetMeta(citation: AssistantCitation): string | null {
  if (citation.end > citation.start) {
    return `${citation.start}\u2013${citation.end}`;
  }
  return null;
}

export function MarkdownBlockquoteRenderer({ children, ...props }: ComponentProps<"blockquote">) {
  const alertKind = String((props as Record<string, unknown>)["data-alert"] ?? "");
  const isAlert = isMarkdownAlertKind(alertKind);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- lazily loads offline LXGW WenKai Lite reading face only when a literary blockquote mounts
  useEffect(() => {
    if (!isAlert) {
      ensureReadingFonts();
    }
  }, [isAlert]);

  if (isAlert) {
    return (
      <MarkdownAlertCallout alertKind={alertKind} dir={props.dir}>
        {children}
      </MarkdownAlertCallout>
    );
  }

  return (
    <blockquote {...props} data-slot="markdown-blockquote">
      {children}
    </blockquote>
  );
}

function MarkdownHistoryLink({
  link,
  label,
  onOpenHistoryLink,
}: {
  readonly link: HistoryLinkTarget;
  readonly label: string;
  readonly onOpenHistoryLink?: ((target: HistoryLinkTarget) => void) | undefined;
}) {
  const hasCustomLabel = Boolean(label && !parseHistoryLinkHref(label));
  const initial = hasCustomLabel ? extractCitationInitial(label, "H") : "H";

  if (onOpenHistoryLink) {
    return (
      <button
        data-slot="markdown-history-chip"
        onClick={() => onOpenHistoryLink(link)}
        type="button"
      >
        <span aria-hidden="true" data-slot="markdown-citation-monogram">
          {initial}
        </span>
        <span data-slot="markdown-citation-chip-label">
          {hasCustomLabel ? label : <T>Referenced history</T>}
        </span>
      </button>
    );
  }

  return (
    <span data-slot="markdown-history-chip">
      <span aria-hidden="true" data-slot="markdown-citation-monogram">
        {initial}
      </span>
      <span data-slot="markdown-citation-chip-label">
        {hasCustomLabel ? label : <T>Referenced history</T>}
      </span>
    </span>
  );
}

function MarkdownInlineCitationChip({
  citation,
  label,
}: {
  readonly citation: AssistantCitation;
  readonly label: string;
}) {
  const reducedMotion = useReducedMotion() === true;
  const [open, setOpen] = useState(false);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const trimmedLabel = label.trim();
  const hasCustomLabel =
    trimmedLabel.length > 0 &&
    !parseAssistantCitationHref(trimmedLabel) &&
    trimmedLabel !== "Assistant quote";
  const initial = extractCitationInitial(
    hasCustomLabel ? trimmedLabel : citation.comment?.trim() || citation.text,
    "Q",
  );
  const offsetMeta = formatCitationOffsetMeta(citation);

  const cancelTimers = () => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleOpen = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open || openTimerRef.current !== null) return;
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null;
      setOpen(true);
    }, HOVER_OPEN_DELAY_MS);
  };

  const scheduleClose = () => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  return (
    <Popover
      onOpenChange={(nextOpen) => {
        cancelTimers();
        setOpen(nextOpen);
      }}
      open={open}
    >
      <PopoverTrigger
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) {
            cancelTimers();
            setOpen(true);
          }
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch") return;
          scheduleOpen();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "touch") return;
          scheduleClose();
        }}
        render={<button data-slot="markdown-inline-citation-chip" type="button" />}
      >
        <span aria-hidden="true" data-slot="markdown-citation-monogram">
          {initial}
        </span>
        <span data-slot="markdown-citation-chip-label">
          {hasCustomLabel ? (
            trimmedLabel
          ) : citation.comment?.trim() ? (
            citation.comment.trim()
          ) : (
            <T>Quote</T>
          )}
        </span>
      </PopoverTrigger>

      <PopoverPopup align="start" padding="none" side="top" sideOffset={6} variant="panel">
        <motion.div
          animate={{ opacity: 1, scale: 1 }}
          data-slot="markdown-citation-preview"
          initial={reducedMotion ? false : { opacity: 0, scale: 0.97 }}
          onPointerEnter={cancelTimers}
          onPointerLeave={(event) => {
            if (event.pointerType === "touch") return;
            scheduleClose();
          }}
          transition={reducedMotion ? INSTANT_TRANSITION : CITATION_POPOVER_TRANSITION}
        >
          <div data-slot="markdown-citation-preview-header">
            <span aria-hidden="true" data-slot="markdown-citation-preview-monogram">
              {initial}
            </span>
            <span data-slot="markdown-citation-preview-source">
              {hasCustomLabel ? (
                trimmedLabel
              ) : citation.comment?.trim() ? (
                citation.comment.trim()
              ) : (
                <T>Quoted passage</T>
              )}
            </span>
            {offsetMeta !== null && (
              <span data-slot="markdown-citation-preview-meta">{offsetMeta}</span>
            )}
          </div>
          <p data-slot="markdown-citation-preview-text">{citation.text}</p>
        </motion.div>
      </PopoverPopup>
    </Popover>
  );
}

export function renderMarkdownSpecialHref(input: {
  readonly href: string | undefined;
  readonly plainLabel: string;
  readonly text: string;
  readonly before: number | undefined;
  readonly after: number | undefined;
  readonly host: MarkdownHostValue | null | undefined;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly renderContextReference:
    | ((reference: ChatMarkdownContextReference) => ReactNode)
    | undefined;
}): ReactNode | null {
  const {
    href,
    plainLabel,
    text,
    before,
    after,
    host,
    environmentId,
    threadRef,
    renderContextReference,
  } = input;
  if (!href) return null;

  const citation = parseAssistantCitationHref(href);
  if (citation) {
    const leading = before !== undefined && CITATION_LEADS_BLOCK.test(text.slice(0, before));
    const trailing = after !== undefined && CITATION_ENDS_BLOCK.test(text.slice(after));
    return host?.renderCitation ? (
      host.renderCitation({ citation, leading, trailing })
    ) : (
      <MarkdownInlineCitationChip citation={citation} label={plainLabel} />
    );
  }

  const historyLink = parseHistoryLinkHref(href);
  if (historyLink) {
    return (
      <MarkdownHistoryLink
        label={plainLabel}
        link={historyLink}
        onOpenHistoryLink={host?.onOpenHistoryLink}
      />
    );
  }

  const threadLink = parseThreadLinkHref(href);
  if (threadLink) {
    const label = plainLabel && parseThreadLinkHref(plainLabel) === null ? plainLabel : null;
    return environmentId ? (
      <MarkdownThreadLink
        environmentId={environmentId}
        label={label}
        link={threadLink}
        threadRef={threadRef}
      />
    ) : (
      <span>{label ?? <T>Thread</T>}</span>
    );
  }

  const contextReference = parseComposerContextHref(href);
  if (contextReference) {
    const leading = before !== undefined && CITATION_LEADS_BLOCK.test(text.slice(0, before));
    const trailing = after !== undefined && CITATION_ENDS_BLOCK.test(text.slice(after));
    const label = plainLabel || contextReference.contextId;
    return renderContextReference ? (
      renderContextReference({ ...contextReference, label, leading, trailing })
    ) : (
      <span>{label}</span>
    );
  }

  return null;
}
