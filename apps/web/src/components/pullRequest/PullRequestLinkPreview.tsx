import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import { isAtomCommandInterrupted } from "@exodus/client-runtime/transport/rpc";
import { useMessages } from "gt-react";
import { parsePullRequestAnchor, pullRequestLinkCommit } from "@exodus/shared/pullRequestAnchor";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { PullRequestRef } from "@exodus/contracts/workspace";
import {
  cloneElement,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { pullRequestEnvironment, useSharedPullRequestSummary } from "~/state/pullRequests";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useEnvironmentQuery } from "~/state/query";
import { cn } from "~/ui/cn";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

export const PreviewCard = PreviewCardPrimitive.Root;

export function PreviewCardTrigger(props: PreviewCardPrimitive.Trigger.Props) {
  return <PreviewCardPrimitive.Trigger data-slot="preview-card-trigger" {...props} />;
}

export function PreviewCardPopup({
  className,
  align = "start",
  side = "top",
  sideOffset = 6,
  ...props
}: PreviewCardPrimitive.Popup.Props & {
  align?: PreviewCardPrimitive.Positioner.Props["align"];
  side?: PreviewCardPrimitive.Positioner.Props["side"];
  sideOffset?: PreviewCardPrimitive.Positioner.Props["sideOffset"];
}) {
  return (
    <PreviewCardPrimitive.Portal>
      <PreviewCardPrimitive.Positioner
        align={align}
        className="z-[140] max-w-(--available-width)"
        data-slot="preview-card-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <PreviewCardPrimitive.Popup
          className={cn(
            "origin-(--transform-origin) rounded-lg border bg-popover text-popover-foreground shadow-lg outline-none transition-[scale,opacity] data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0",
            className,
          )}
          data-slot="preview-card-popup"
          {...props}
        />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}
import { pullRequestLinkSubject, pullRequestReviewOutcome } from "./pullRequestDetail.logic";
import {
  PullRequestActorAvatar,
  PullRequestReviewOutcomeBadge,
  resolvePullRequestState,
} from "./pullRequestPresentation";

interface PullRequestLinkPreviewTarget {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestRef;
}

type PullRequestLinkElement = ReactElement<
  ComponentPropsWithoutRef<"a"> | ComponentPropsWithoutRef<"button">
>;

export function PullRequestLinkPreview({
  link,
  originalUrl,
  target,
  confirmBeforeOpen,
  onOpenPullRequest,
  onOpenFallback,
  fallback,
}: {
  link: PullRequestLinkElement;
  originalUrl: string;
  target: PullRequestLinkPreviewTarget;
  confirmBeforeOpen?: boolean;
  onOpenPullRequest?: (url: string) => boolean;
  onOpenFallback?: (url: string) => Promise<void>;
  fallback?: ReactNode;
}) {
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const previewActionsRef = useRef<PreviewCardPrimitive.Root.Actions | null>(null);
  const [resolvingClick, setResolvingClick] = useState(false);
  const previewQuery = useEnvironmentQuery(
    open
      ? pullRequestEnvironment.previewCard({
          environmentId: target.environmentId,
          input: target.input,
        })
      : null,
  );
  // A link to a comment or commit shows that, read from the activity the panel shares.
  const namesSubject =
    parsePullRequestAnchor(originalUrl)?.kind === "timeline" ||
    pullRequestLinkCommit(originalUrl) !== null;
  const activityQuery = useEnvironmentQuery(
    open && namesSubject
      ? pullRequestEnvironment.activity({
          environmentId: target.environmentId,
          input: target.input,
        })
      : null,
  );
  const subject =
    activityQuery.data === null ? null : pullRequestLinkSubject(originalUrl, activityQuery.data);
  const summary = useSharedPullRequestSummary(
    open ? target.environmentId : null,
    open ? target.input : null,
  );
  const readPreview = useAtomQueryRunner(pullRequestEnvironment.preview, {
    reportFailure: false,
    reportDefect: false,
  });
  const trigger =
    confirmBeforeOpen === true
      ? cloneElement(link, {
          onClick: (event: MouseEvent<HTMLAnchorElement | HTMLButtonElement>) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            event.stopPropagation();
            if (resolvingClick) return;
            setOpen(false);
            setResolvingClick(true);
            void readPreview(target)
              .then(async (result) => {
                if (isAtomCommandInterrupted(result)) return;
                if (result._tag === "Success" && onOpenPullRequest?.(result.value.url)) return;
                await onOpenFallback?.(originalUrl);
              })
              .catch((error: unknown) => {
                console.error("[pull-request-link-preview] failed to open link", error);
              })
              .finally(() => setResolvingClick(false));
          },
        })
      : link;
  const preview = previewQuery.data;
  const card = preview ?? summary;
  const showCard = card !== null || (previewQuery.error !== null && fallback !== undefined);
  const showUrlTooltip = open && previewQuery.error !== null && !showCard;
  const state =
    card === null
      ? null
      : resolvePullRequestState({ state: card.state, isDraft: card.isDraft ?? false }, messages);
  const authorLabel =
    card?.author === null
      ? "ghost"
      : card?.author?.name && card.author.name !== card.author.login
        ? `${card.author.name} (@${card.author.login})`
        : (card?.author?.login ?? null);

  return (
    <PreviewCard open={open} onOpenChange={setOpen} actionsRef={previewActionsRef}>
      <Tooltip
        open={showUrlTooltip}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !showCard) previewActionsRef.current?.close();
        }}
      >
        <PreviewCardTrigger
          render={<TooltipTrigger render={trigger} />}
          delay={350}
          closeDelay={120}
        />
        <TooltipPopup side="top">{originalUrl}</TooltipPopup>
      </Tooltip>
      {showCard ? (
        <PreviewCardPopup align="center" className="w-80 max-w-[calc(100vw-2rem)]">
          <div className="p-3">
            {card === null ? (
              fallback
            ) : (
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                  <span className="min-w-0 truncate">{card.repository}</span>
                  <span className="shrink-0">#{card.number}</span>
                  <span aria-hidden>·</span>
                  {state === null ? null : (
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <state.Icon aria-hidden className={`size-3 ${state.toneClassName}`} />
                      {state.label}
                    </span>
                  )}
                </div>
                {subject?.kind === "comment" ? (
                  <LinkedComment subject={subject} />
                ) : subject?.kind === "commit" ? (
                  <LinkedCommit commit={subject.commit} />
                ) : (
                  <p className="mt-1 text-sm font-medium leading-snug text-foreground text-pretty">
                    {card.title}
                  </p>
                )}
                {card.author === undefined || subject !== null ? null : (
                  <div className="mt-2 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <PullRequestActorAvatar actor={card.author} className="size-4" />
                    <span className="min-w-0 truncate">{authorLabel}</span>
                    {preview === null ? null : (
                      <>
                        <span aria-hidden>·</span>
                        <span className="shrink-0">
                          opened <RelativeTime timestamp={preview.createdAt} />
                        </span>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </PreviewCardPopup>
      ) : null}
    </PreviewCard>
  );
}

function actorLabel(actor: { readonly login: string } | null | undefined) {
  return actor?.login ?? "ghost";
}

function LinkedComment({
  subject,
}: {
  subject: Extract<ReturnType<typeof pullRequestLinkSubject>, { kind: "comment" }>;
}) {
  const outcome = pullRequestReviewOutcome(subject.reviewState);
  return (
    <div className="mt-2 min-w-0">
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <PullRequestActorAvatar actor={subject.author} className="size-4" />
        <span className="min-w-0 truncate font-medium text-foreground">
          {actorLabel(subject.author)}
        </span>
        {outcome === null ? (
          <span className="shrink-0">commented</span>
        ) : (
          <PullRequestReviewOutcomeBadge outcome={outcome} className="shrink-0" />
        )}
        <span aria-hidden>·</span>
        <span className="shrink-0">
          <RelativeTime timestamp={subject.createdAt} />
        </span>
      </div>
      {subject.excerpt === null ? null : (
        <p className="mt-1.5 line-clamp-4 text-xs leading-relaxed text-foreground text-pretty">
          {subject.excerpt}
        </p>
      )}
    </div>
  );
}

function LinkedCommit({
  commit,
}: {
  commit: Extract<ReturnType<typeof pullRequestLinkSubject>, { kind: "commit" }>["commit"];
}) {
  const author = commit.authors?.[0];
  return (
    <div className="mt-2 min-w-0">
      <p className="text-sm font-medium leading-snug text-foreground text-pretty">
        {commit.messageHeadline}
      </p>
      <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <code className="shrink-0 font-mono">{commit.oid.slice(0, 7)}</code>
        {author === undefined ? null : (
          <>
            <span aria-hidden>·</span>
            <PullRequestActorAvatar actor={author} className="size-4" />
            <span className="min-w-0 truncate">{actorLabel(author)}</span>
          </>
        )}
        <span aria-hidden>·</span>
        <span className="shrink-0">
          <RelativeTime timestamp={commit.committedDate} />
        </span>
      </div>
    </div>
  );
}
