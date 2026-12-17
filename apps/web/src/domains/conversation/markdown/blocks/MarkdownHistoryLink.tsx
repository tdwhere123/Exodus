import type { AssistantCitation } from "@exodus/contracts/content";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { parseAssistantCitationHref } from "@exodus/shared/assistantCitations";
import { parseComposerContextHref } from "@exodus/shared/composerContextReferences";
import { parseHistoryLinkHref, type HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { parseThreadLinkHref } from "@exodus/shared/threadLinks";
import { T, useLocale } from "gt-react";
import { motion, useReducedMotion } from "motion/react";
import { use, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { isMarkdownAlertKind, MarkdownAlertCallout } from "../markdownCalloutAndTemplate";
import { CITATION_ENDS_BLOCK, CITATION_LEADS_BLOCK } from "../pipeline/markdownHast.logic";
import { HistoryCitationOrigin, type MarkdownHostValue } from "../pipeline/markdownHostContext";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type {
  HistoryExcerpt,
  HistoryPreview,
  ReadHistoryPreview,
} from "../../history/historyCitation";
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

function InlineCitation({
  marker,
  label,
  children,
}: {
  readonly marker: ReactNode;
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        openOnHover
        delay={HOVER_OPEN_DELAY_MS}
        closeDelay={HOVER_CLOSE_DELAY_MS}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) setOpen(true);
        }}
        render={<button data-slot="markdown-inline-citation-chip" type="button" />}
      >
        <span aria-hidden="true" data-slot="markdown-citation-monogram">
          {marker}
        </span>
        <span data-slot="markdown-citation-chip-label">{label}</span>
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        padding="none"
        side="top"
        sideOffset={6}
        variant="panel"
        initialFocus={false}
      >
        <motion.div
          animate={{ opacity: 1, scale: 1 }}
          data-slot="markdown-citation-preview"
          initial={reducedMotion ? false : { opacity: 0, scale: 0.97 }}
          transition={reducedMotion ? INSTANT_TRANSITION : CITATION_POPOVER_TRANSITION}
        >
          {children}
        </motion.div>
      </PopoverPopup>
    </Popover>
  );
}

function HistoryPassage({
  entry,
  original,
}: {
  readonly entry: HistoryExcerpt;
  readonly original?: boolean;
}) {
  const author =
    entry.name ||
    { user: <T>You</T>, bot: <T>Bot</T>, worker: <T>Worker</T>, system: <T>System</T> }[
      entry.author
    ];
  return (
    <div data-slot="markdown-history-passage" data-original={original}>
      <span>{author}</span>
      <p data-slot="markdown-citation-preview-text">{entry.text || <T>No text</T>}</p>
    </div>
  );
}

function HistoryCitationPreview({
  link,
  read,
  hourCycle,
}: {
  readonly link: HistoryLinkTarget;
  readonly read: ReadHistoryPreview;
  readonly hourCycle: MarkdownHostValue["historyHourCycle"];
}) {
  const locale = useLocale();
  const [preview, setPreview] = useState<HistoryPreview | null>();
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- fetch only for the mounted citation and discard late replies on dismissal
  useEffect(() => {
    const request = new AbortController();
    const finish = (result: HistoryPreview | null) => {
      if (!request.signal.aborted) setPreview(result);
    };
    void read(link, request.signal).then(finish, () => finish(null));
    return () => request.abort();
  }, [read, link]);
  if (preview === undefined)
    return (
      <span role="status">
        <T>Loading…</T>
      </span>
    );
  if (!preview)
    return (
      <span role="status">
        <T>Referenced message unavailable.</T>
      </span>
    );
  const time = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle,
  });
  return (
    <>
      <div data-slot="markdown-citation-preview-header">
        <span data-slot="markdown-citation-preview-source">
          {preview.source || <T>Referenced history</T>}
        </span>
        <time data-slot="markdown-citation-preview-meta" dateTime={preview.original.createdAt}>
          {time.format(new Date(preview.original.createdAt))}
        </time>
      </div>
      {preview.before?.text && <HistoryPassage entry={preview.before} />}
      <HistoryPassage entry={preview.original} original />
      {preview.after?.text && <HistoryPassage entry={preview.after} />}
    </>
  );
}

function MarkdownHistoryLink({
  link,
  label,
  host,
}: {
  readonly link: HistoryLinkTarget;
  readonly label: string;
  readonly host: MarkdownHostValue | null | undefined;
}) {
  const origin = use(HistoryCitationOrigin);
  const trigger = useRef<HTMLButtonElement>(null);
  // Follow the quoted line vertically, but soften whole lines across this response.
  const previewAnchor = () => {
    const element = trigger.current;
    const prose = element?.closest(".chat-markdown");
    if (!element || !prose) return element;
    return {
      contextElement: element,
      getBoundingClientRect() {
        const line = element.getBoundingClientRect();
        const column = prose.getBoundingClientRect();
        return new DOMRect(column.left, line.top, column.width, line.height);
      },
    };
  };
  const open = host?.onOpenHistoryLink;
  const read = host?.readHistoryPreview;
  const title = label && !parseHistoryLinkHref(label) ? label : <T>Referenced history</T>;
  if (!open) return <span>{title}</span>;
  if (!read || !(link.turnItemId || link.messageId || link.roomSeq)) {
    return (
      <button data-slot="markdown-history-link" type="button" onClick={() => open(link)}>
        {title}
      </button>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        delay={HOVER_OPEN_DELAY_MS}
        closeDelay={HOVER_CLOSE_DELAY_MS}
        render={<button ref={trigger} type="button" />}
        data-slot="markdown-history-link"
        onClick={() => (origin ? open(link, origin) : open(link))}
      >
        {title}
      </TooltipTrigger>
      <TooltipPopup variant="unframed" side="bottom" sideOffset={2} anchor={previewAnchor}>
        <div data-slot="markdown-memory-preview">
          <HistoryCitationPreview link={link} read={read} hourCycle={host?.historyHourCycle} />
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function MarkdownInlineCitationChip({
  citation,
  label,
}: {
  readonly citation: AssistantCitation;
  readonly label: string;
}) {
  const trimmed = label.trim();
  const title =
    trimmed && !parseAssistantCitationHref(trimmed) && trimmed !== "Assistant quote"
      ? trimmed
      : citation.comment?.trim();
  const initial = extractCitationInitial(title || citation.text, "Q");
  const offsetMeta = formatCitationOffsetMeta(citation);
  return (
    <InlineCitation marker={initial} label={title || <T>Quote</T>}>
      <div data-slot="markdown-citation-preview-header">
        <span aria-hidden="true" data-slot="markdown-citation-preview-monogram">
          {initial}
        </span>
        <span data-slot="markdown-citation-preview-source">{title || <T>Quoted passage</T>}</span>
        {offsetMeta !== null && (
          <span data-slot="markdown-citation-preview-meta">{offsetMeta}</span>
        )}
      </div>
      <p data-slot="markdown-citation-preview-text">{citation.text}</p>
    </InlineCitation>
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
    return <MarkdownHistoryLink label={plainLabel} link={historyLink} key={href} host={host} />;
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
