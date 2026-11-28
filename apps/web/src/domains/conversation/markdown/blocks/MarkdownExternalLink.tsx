import { mediaKindFromPath } from "@exodus/shared/mediaPreview";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { faviconUrlForOrigin } from "@exodus/shared/favicon";
import type { Element as HastElement } from "hast";
import {
  Children,
  memo,
  use,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { cn } from "~/ui/cn";
import { Globe } from "~/ui/icons";

import { SharedTooltipTrigger } from "../sharedTooltip";

import { handleMarkdownFragmentClick } from "../pipeline/markdownFragments";
import { hastHasText, plainHastText } from "../pipeline/markdownHast.logic";
import { MarkdownHostContext } from "../pipeline/markdownHostContext";
import { resolveExternalHttpHost } from "../pipeline/markdownImageGallery";
import { MarkdownLinkContext } from "./ChatMarkdownMedia";

// Inline-level and selectable: triple-click selection stops at block-level and select-none boxes.
const MARKDOWN_LINK_FAVICON_CLASS_NAME = "inline-block size-[14px] [vertical-align:-0.125em]";

const failedFaviconHosts = new Set<string>();

const MarkdownLinkFavicon = memo(function MarkdownLinkFavicon({
  host,
  renderHostIcon,
}: {
  host: string;
  renderHostIcon?: ((host: string, className: string) => ReactNode) | undefined;
}) {
  const [failedHost, setFailedHost] = useState<string | null>(null);
  const brandIcon = renderHostIcon?.(host, MARKDOWN_LINK_FAVICON_CLASS_NAME) ?? null;
  const faviconUrl = brandIcon ? null : faviconUrlForOrigin(`https://${host}`);
  return (
    <span className="ms-[0.25em] me-[0.2em]" aria-hidden>
      {brandIcon ? (
        brandIcon
      ) : faviconUrl === null || failedHost === host || failedFaviconHosts.has(host) ? (
        <Globe className={MARKDOWN_LINK_FAVICON_CLASS_NAME} />
      ) : (
        <img
          src={faviconUrl}
          alt=""
          loading="lazy"
          draggable={false}
          className={cn(MARKDOWN_LINK_FAVICON_CLASS_NAME, "rounded-sm")}
          onError={() => {
            failedFaviconHosts.add(host);
            setFailedHost(host);
          }}
        />
      )}
    </span>
  );
});

function leadingExternalLinkTextLength(text: string): number {
  const protocol = /^(?:https?:\/\/)/i.exec(text)?.[0];
  if (protocol) return protocol.length;
  // A whole code point, so a surrogate pair is not split across elements.
  return Array.from(text.slice(0, 2))[0]?.length ?? 0;
}

// Keep short labels such as PR numbers intact in narrow table columns.
function breakableExternalLinkText(text: string): ReactNode[] {
  return Array.from(text.matchAll(/\s+|\S+/g), ({ 0: word, index: start }) =>
    word.length <= 16 ? (
      word
    ) : (
      <span key={start} className="[overflow-wrap:anywhere]">
        {word}
      </span>
    ),
  );
}

export function MarkdownExternalLinkContent({
  host,
  plainText,
  renderHostIcon,
  children,
}: {
  host: string;
  plainText: string | null;
  renderHostIcon?: ((host: string, className: string) => ReactNode) | undefined;
  children: ReactNode;
}) {
  const hostContext = use(MarkdownHostContext);
  const hostIcon = renderHostIcon ?? hostContext?.renderExternalHostIcon;
  if (plainText) {
    const leadingLength = leadingExternalLinkTextLength(plainText);
    return (
      <>
        <span className="whitespace-nowrap">
          <MarkdownLinkFavicon host={host} renderHostIcon={hostIcon} />
          {plainText.slice(0, leadingLength)}
        </span>
        {breakableExternalLinkText(plainText.slice(leadingLength))}
      </>
    );
  }

  const childNodes = Children.toArray(children);
  const firstChild = childNodes[0];

  if (typeof firstChild === "string" && firstChild.length > 0) {
    const leadingLength = leadingExternalLinkTextLength(firstChild);
    return (
      <>
        <span className="whitespace-nowrap">
          <MarkdownLinkFavicon host={host} renderHostIcon={hostIcon} />
          {firstChild.slice(0, leadingLength)}
        </span>
        {breakableExternalLinkText(firstChild.slice(leadingLength))}
        {childNodes.slice(1)}
      </>
    );
  }

  return (
    <>
      <span className="[overflow-wrap:anywhere]">
        <MarkdownLinkFavicon host={host} renderHostIcon={hostIcon} />
        {firstChild}
      </span>
      {childNodes.slice(1)}
    </>
  );
}

export function MarkdownExternalAnchor({
  node,
  href,
  children,
  environmentId,
  threadRef,
  pullRequestPanelRef,
  textHasIssueHint,
  openMarkdownMedia,
  ...props
}: Omit<ComponentProps<"a">, "title"> & {
  readonly node?: HastElement | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly pullRequestPanelRef?: ScopedThreadRef | undefined;
  readonly textHasIssueHint: boolean;
  readonly openMarkdownMedia: (
    source: string,
    resolvedFilePath?: string,
    clickedImage?: HTMLImageElement | null,
  ) => void;
}) {
  const host = use(MarkdownHostContext);
  const faviconHost = resolveExternalHttpHost(href);
  const hasText = hastHasText(node);
  const pullRequestAutolink = String(
    (props as Record<string, unknown>)["data-pull-request-autolink"] ?? "",
  );
  const pullRequestCopy =
    pullRequestAutolink === "commit"
      ? /\/commit\/([0-9a-f]{7,40})$/iu.exec(href ?? "")?.[1]
      : pullRequestAutolink === "reference" || pullRequestAutolink === "mention"
        ? plainHastText(node)
        : undefined;
  const isPullRequestAutolink = pullRequestCopy !== undefined;
  const isSameDocumentLink = href?.startsWith("#") ?? false;
  const resolvedHref = href || undefined;
  const onClick = props.onClick;
  const linkChildren = <MarkdownLinkContext value>{children}</MarkdownLinkContext>;
  const renderAnchor = (handlers?: {
    readonly onClick?: ((event: ReactMouseEvent<HTMLAnchorElement>) => void) | undefined;
    readonly onContextMenu?: ((event: ReactMouseEvent<HTMLAnchorElement>) => void) | undefined;
  }) => (
    <a
      {...props}
      className={cn(props.className, pullRequestAutolink === "commit" && "font-mono")}
      data-markdown-copy={pullRequestCopy}
      data-markdown-image-link={!hasText || undefined}
      href={resolvedHref}
      target={resolvedHref && !isSameDocumentLink ? "_blank" : undefined}
      rel={resolvedHref && !isSameDocumentLink ? "noopener noreferrer" : undefined}
      onClick={(event) => {
        onClick?.(event);
        if (isSameDocumentLink && href) {
          handleMarkdownFragmentClick(event, href);
          return;
        }
        if (
          href &&
          faviconHost !== null &&
          mediaKindFromPath(href) !== null &&
          mediaKindFromPath(href) !== "audio" &&
          !event.defaultPrevented &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          openMarkdownMedia(
            href,
            undefined,
            event.target instanceof HTMLImageElement
              ? event.target
              : event.currentTarget.querySelector("img"),
          );
          return;
        }
        if (!href) return;
        if (handlers?.onClick) {
          handlers.onClick(event);
          return;
        }
        host?.handleExternalLinkClick?.({ event, href, threadRef, environmentId });
      }}
      onContextMenu={(event) => {
        if (handlers?.onContextMenu) {
          handlers.onContextMenu(event);
          return;
        }
        if (!href || !faviconHost || !host?.showExternalLinkContextMenu) return;
        event.preventDefault();
        event.stopPropagation();
        host.showExternalLinkContextMenu({ event, href, host: faviconHost, threadRef });
      }}
    >
      {faviconHost && hasText && !isPullRequestAutolink ? (
        <MarkdownExternalLinkContent host={faviconHost} plainText={plainHastText(node)}>
          {linkChildren}
        </MarkdownExternalLinkContent>
      ) : (
        linkChildren
      )}
    </a>
  );
  if (!faviconHost || !href) return renderAnchor();
  if (host?.renderExternalAnchor) {
    return host.renderExternalAnchor({
      href,
      host: faviconHost,
      pullRequestAutolink,
      environmentId,
      threadRef,
      pullRequestPanelRef,
      hasIssueTriggerHint: textHasIssueHint,
      renderAnchor,
    });
  }
  const link = renderAnchor();
  const customLink = host?.renderExternalLink?.({
    href,
    host: faviconHost,
    pullRequestAutolink,
    link,
    environmentId,
    threadRef,
    hasIssueTriggerHint: textHasIssueHint,
  });
  if (customLink) return customLink;
  return <SharedTooltipTrigger render={link} label={href} />;
}
