import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
  readHtmlRenderReference,
  type HtmlRenderReference,
  type HtmlRenderShortcut,
  type HtmlRenderTheme,
} from "@exodus/shared/htmlRender";
import { T, useGT, Var } from "gt-react";
import { useRef, useState } from "react";

import type { HtmlRenderHostValue } from "~/domains/conversation/html-frame/BrowserDocumentFrame";
import { HtmlRenderDialog } from "~/domains/conversation/html-frame/HtmlRenderDialog";
import { HtmlRenderFrame } from "~/domains/conversation/html-frame/HtmlRenderFrame";
import { GenericResourceCard } from "~/space/GenericResourceCard";
import type { ViewManifest } from "~/space/viewRegistry";
import { observeResize } from "~/ui/dom/observeResize";
import { ArrowSquareOut, CornersOut, Lock, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { toastManager } from "~/ui/layout/toast";
import { Button } from "~/ui/primitives/button";

import "../registry/rich-content.css";

export type RichHtmlRenderStatus = "ready" | "loading" | "unavailable" | "blocked" | "invalidated";

export interface RichHtmlRenderView {
  readonly kind: "html_render";
  readonly viewId: string;
  readonly htmlRender: HtmlRenderReference;
  readonly src: string | null;
  readonly status?: RichHtmlRenderStatus | undefined;
  readonly failed?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly fallbackResource?: ResourceRef | undefined;
  readonly replayKey?: string | undefined;
}

export interface RichHtmlRenderCardProps {
  readonly view: RichHtmlRenderView;
  readonly onRequestExpandedSrc?: (() => Promise<string | null>) | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly onOpenInPanel?: ((view: RichHtmlRenderView) => void) | undefined;
  readonly onHeightChange?: ((height: number) => void) | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly onNotify?: HtmlRenderHostValue["onNotify"];
  readonly onOpenLink?: HtmlRenderHostValue["onOpenLink"];
  readonly onOpenImage?: HtmlRenderHostValue["onOpenImage"];
  readonly renderExpandedImage?: HtmlRenderHostValue["renderExpandedImage"];
  readonly manifest?: ViewManifest | undefined;
  readonly resourceDisabled?: boolean | undefined;
  readonly onEnableResource?: (() => void) | undefined;
}

export const EXODUS_HTML_RENDER_TOKEN_MAP = {
  "--background": "--ex-canvas",
  "--foreground": "--ex-text",
  "--muted": "--ex-surface-subtle",
  "--muted-foreground": "--ex-text-muted",
  "--card": "--ex-surface",
  "--card-foreground": "--ex-text",
  "--popover": "--ex-surface",
  "--popover-foreground": "--ex-text",
  "--secondary": "--ex-surface-subtle",
  "--secondary-foreground": "--ex-text",
  "--border": "--ex-border",
  "--input": "--ex-control-border",
  "--ring": "--ex-focus-ring",
  "--primary": "--ex-action-bg",
  "--primary-foreground": "--ex-action-fg",
  "--accent": "--ex-accent",
  "--accent-foreground": "--ex-action-fg",
  "--accent-surface": "--ex-surface-subtle",
  "--accent-surface-foreground": "--ex-text",
  "--destructive": "--ex-error",
  "--destructive-foreground": "--ex-action-fg",
  "--warning": "--ex-warning",
  "--warning-foreground": "--ex-warning-text",
  "--success": "--ex-diff-add",
  "--success-foreground": "--ex-diff-add-fg",
  "--info": "--ex-info",
  "--info-foreground": "--ex-info",
  "--code-background": "--ex-code-bg",
  "--code-foreground": "--ex-text",
  "--chart-1": "--ex-graph-1",
  "--chart-2": "--ex-graph-2",
  "--chart-3": "--ex-graph-3",
  "--chart-4": "--ex-graph-4",
  "--chart-5": "--ex-graph-5",
  "--chart-6": "--ex-graph-6",
  "--radius": "--ex-radius-card",
  "--font-sans": "--ex-font-sans",
  "--font-mono": "--ex-font-mono",
} as const satisfies Readonly<Record<string, string>>;

function readTokenValue(
  style: CSSStyleDeclaration | null,
  token: string,
  fallbackToken?: string,
): string {
  const value = style?.getPropertyValue(token).trim();
  if (value) return value;
  if (fallbackToken) {
    const fallbackValue = style?.getPropertyValue(fallbackToken).trim();
    if (fallbackValue) return fallbackValue;
  }
  return `var(${token})`;
}

function resolveShellHost(hostElement?: Element | null): Element | null {
  if (hostElement) {
    return hostElement.closest("[data-exodus-shell]") ?? hostElement;
  }
  if (typeof document === "undefined") return null;
  return document.querySelector("[data-exodus-shell]") ?? document.documentElement;
}

export function resolveExodusHtmlRenderTheme(hostElement?: Element | null): HtmlRenderTheme {
  const shell = resolveShellHost(hostElement);
  const style = shell && typeof getComputedStyle === "function" ? getComputedStyle(shell) : null;
  const themeAttr = shell?.getAttribute("data-exodus-theme");
  const isDark =
    themeAttr === "dark" ||
    style?.colorScheme === "dark" ||
    (style?.colorScheme !== "light" &&
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark"));

  const surface = readTokenValue(style, "--ex-surface");
  const errorColor = readTokenValue(style, "--ex-error");
  const warningColor = readTokenValue(style, "--ex-warning");

  const variables: Record<string, string> = {};
  for (const [cssVar, exToken] of Object.entries(EXODUS_HTML_RENDER_TOKEN_MAP)) {
    variables[cssVar] = readTokenValue(style, exToken);
  }
  variables["--input"] = readTokenValue(style, "--ex-control-border", "--ex-border");
  variables["--ring"] = readTokenValue(style, "--ex-focus-ring", "--ex-accent");
  variables["--warning-foreground"] = readTokenValue(style, "--ex-warning-text", "--ex-warning");
  variables["--success-foreground"] = readTokenValue(style, "--ex-diff-add-fg", "--ex-diff-add");
  variables["--chart-1"] = readTokenValue(style, "--ex-graph-1", "--ex-accent");
  variables["--destructive-surface"] = `color-mix(in srgb, ${errorColor} 12%, ${surface})`;
  variables["--warning-surface"] = `color-mix(in srgb, ${warningColor} 12%, ${surface})`;

  return {
    appearance: isDark ? "dark" : "light",
    variables,
  };
}

function isThemesEqual(left: HtmlRenderTheme, right: HtmlRenderTheme): boolean {
  if (left.appearance !== right.appearance) return false;
  const leftKeys = Object.keys(left.variables);
  const rightKeys = Object.keys(right.variables);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => left.variables[key] === right.variables[key]);
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

export function isAllowedHtmlRenderSrc(src: string): boolean {
  const trimmed = src.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return false;
  }
  if (trimmed === "about:blank") {
    return true;
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return true;
  }
  if (/^data:text\/html(?:;|,)/iu.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "blob:"
    );
  } catch {
    return false;
  }
}

export function resolveSafeExternalLinkUrl(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null;
  }
  try {
    const base = typeof window !== "undefined" ? window.location.href : "https://exodus.local/";
    const parsed = new URL(trimmed, base);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function hasActiveUserActivation(): boolean {
  if (typeof navigator === "undefined") return true;
  if (navigator.userActivation === undefined) return true;
  return navigator.userActivation.isActive;
}

export type ValidatedRichHtmlRender =
  | {
      readonly kind: "ready";
      readonly viewId: string;
      readonly replayKey: string;
      readonly htmlRender: HtmlRenderReference;
      readonly src: string | null;
      readonly status: "ready" | "loading";
    }
  | {
      readonly kind: "degraded";
      readonly reason: "malformed" | "blocked" | "invalidated" | "unavailable";
      readonly title: string | null;
      readonly detail: string | undefined;
      readonly fallbackResource: ResourceRef | undefined;
    };

export function validateRichHtmlRenderView(rawView: unknown): ValidatedRichHtmlRender {
  if (typeof rawView !== "object" || rawView === null || Array.isArray(rawView)) {
    return {
      kind: "degraded",
      reason: "malformed",
      title: null,
      detail: undefined,
      fallbackResource: undefined,
    };
  }
  const view = rawView as Partial<RichHtmlRenderView>;
  const htmlRender = readHtmlRenderReference(view.htmlRender);
  const title = htmlRender?.title ?? null;
  const viewId = typeof view.viewId === "string" && view.viewId.trim() ? view.viewId.trim() : null;

  if (view.kind !== "html_render" || htmlRender === undefined || viewId === null) {
    return {
      kind: "degraded",
      reason: "malformed",
      title,
      detail: view.reason,
      fallbackResource: view.fallbackResource,
    };
  }

  if (view.status === "blocked") {
    return {
      kind: "degraded",
      reason: "blocked",
      title,
      detail: view.reason,
      fallbackResource: view.fallbackResource,
    };
  }
  if (view.status === "invalidated") {
    return {
      kind: "degraded",
      reason: "invalidated",
      title,
      detail: view.reason,
      fallbackResource: view.fallbackResource,
    };
  }
  if (view.status === "unavailable" || view.failed) {
    return {
      kind: "degraded",
      reason: "unavailable",
      title,
      detail: view.reason,
      fallbackResource: view.fallbackResource,
    };
  }

  if (view.src !== null) {
    if (typeof view.src !== "string" || !isAllowedHtmlRenderSrc(view.src)) {
      return {
        kind: "degraded",
        reason: "blocked",
        title,
        detail: view.reason,
        fallbackResource: view.fallbackResource,
      };
    }
  }

  return {
    kind: "ready",
    viewId,
    replayKey: view.replayKey ?? `${viewId}:${htmlRender.attachmentId}`,
    htmlRender,
    src: view.src,
    status: view.status === "loading" || view.src === null ? "loading" : "ready",
  };
}

function DegradedHtmlRenderNotice({
  reason,
  title,
  detail,
}: {
  readonly reason: "malformed" | "blocked" | "invalidated" | "unavailable";
  readonly title: string | null;
  readonly detail: string | undefined;
}) {
  const gt = useGT();
  const isBlocked = reason === "blocked";
  const tone = reason === "invalidated" || reason === "unavailable" ? "warning" : "error";
  const IconComponent = isBlocked ? Lock : WarningCircle;
  const heading =
    reason === "blocked"
      ? title
        ? gt("Blocked HTML preview: {title}", { title })
        : gt("Blocked HTML preview")
      : reason === "invalidated"
        ? title
          ? gt("Outdated HTML preview: {title}", { title })
          : gt("Outdated HTML preview")
        : reason === "unavailable"
          ? title
            ? gt("Unavailable HTML preview: {title}", { title })
            : gt("Unavailable HTML preview")
          : gt("Malformed HTML preview");

  return (
    <div
      data-slot="rich-html-render-fallback"
      data-reason={reason}
      data-tone={tone}
      role="status"
      aria-label={heading}
    >
      <div data-slot="rich-fallback-main">
        <IconComponent
          size={15}
          weight="regular"
          aria-hidden="true"
          data-slot="rich-fallback-icon"
        />
        <div data-slot="rich-fallback-copy">
          <p data-slot="rich-fallback-title">{heading}</p>
          <p data-slot="rich-fallback-detail">
            {detail ? (
              detail
            ) : reason === "blocked" ? (
              <T>This preview cannot be rendered because its source or policy check failed.</T>
            ) : reason === "invalidated" ? (
              <T>This saved preview is no longer available under current access permissions.</T>
            ) : reason === "unavailable" ? (
              <T>The HTML attachment could not be loaded.</T>
            ) : (
              <T>The HTML preview metadata is invalid and was isolated from the conversation.</T>
            )}
          </p>
        </div>
      </div>
    </div>
  );
}

export function RichHtmlRenderCard({
  view,
  onRequestExpandedSrc,
  onFullscreenChange,
  onOpenInPanel,
  onHeightChange,
  shortcuts,
  blockedShortcuts,
  onNotify,
  onOpenLink,
  onOpenImage,
  renderExpandedImage,
  manifest,
  resourceDisabled = false,
  onEnableResource,
}: RichHtmlRenderCardProps) {
  const gt = useGT();
  const validated = validateRichHtmlRenderView(view);
  const [theme, setTheme] = useState<HtmlRenderTheme>(() => resolveExodusHtmlRenderTheme());
  const initialHeight =
    validated.kind === "ready"
      ? htmlRenderFrameHeight(validated.htmlRender, HTML_RENDER_COLUMN_WIDTH)
      : 0;
  const [observedHeight, setObservedHeight] = useState<number>(initialHeight);
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const expandedRef = useRef(false);

  const attachHost = (element: HTMLDivElement | null) => {
    if (!element) return;
    const syncTheme = () => {
      const next = resolveExodusHtmlRenderTheme(element);
      setTheme((current) => (isThemesEqual(current, next) ? current : next));
    };
    syncTheme();

    const observer = new MutationObserver(syncTheme);
    const attrOptions = {
      attributes: true,
      attributeFilter: ["class", "style", "data-exodus-theme", "data-theme-id"],
    };
    observer.observe(document.documentElement, attrOptions);
    const shell = element.closest("[data-exodus-shell]");
    if (shell) observer.observe(shell, attrOptions);

    return () => {
      observer.disconnect();
      if (expandedRef.current) {
        expandedRef.current = false;
        onFullscreenChange?.(false);
      }
    };
  };

  const attachFrameBox = (element: HTMLDivElement | null) => {
    if (!element) return;
    return observeResize(element, ([entry]) => {
      if (!entry) return;
      const nextHeight = Math.round(entry.contentRect.height);
      if (nextHeight <= 0) return;
      setObservedHeight((current) => {
        if (current === nextHeight) return current;
        onHeightChange?.(nextHeight);
        return nextHeight;
      });
    });
  };

  if (resourceDisabled && view.fallbackResource) {
    return (
      <GenericResourceCard
        resource={view.fallbackResource}
        manifest={manifest}
        reason="disabled"
        onEnable={onEnableResource}
      />
    );
  }

  if (validated.kind === "degraded") {
    if (validated.reason === "unavailable" && validated.fallbackResource) {
      return (
        <GenericResourceCard
          resource={validated.fallbackResource}
          manifest={manifest}
          reason="unimplemented"
        />
      );
    }
    return (
      <DegradedHtmlRenderNotice
        reason={validated.reason}
        title={validated.title}
        detail={validated.detail}
      />
    );
  }

  const handleOpenLink: NonNullable<HtmlRenderHostValue["onOpenLink"]> = (url, modifiers) => {
    if (!hasActiveUserActivation()) return;
    const safeUrl = resolveSafeExternalLinkUrl(url);
    if (safeUrl === null) return;
    if (onOpenLink) {
      onOpenLink(safeUrl, modifiers);
      return;
    }
    if (typeof window !== "undefined") {
      window.open(safeUrl, "_blank", "noopener,noreferrer");
    }
  };

  const handleRequestExpandedSrc = async (): Promise<string | null> => {
    if (!hasActiveUserActivation()) return null;
    if (onRequestExpandedSrc) {
      const nextSrc = await onRequestExpandedSrc();
      return nextSrc !== null && isAllowedHtmlRenderSrc(nextSrc) ? nextSrc : null;
    }
    return validated.src;
  };

  const handleOpenFullscreen = async () => {
    if (validated.src === null) return;
    const nextUrl = await handleRequestExpandedSrc().catch(() => null);
    if (nextUrl !== null) {
      expandedRef.current = true;
      setExpandedSrc(nextUrl);
      onFullscreenChange?.(true);
      return;
    }
    const notify = onNotify ?? toastManager.add;
    notify({
      type: "error",
      title: gt("Page unavailable"),
      description: gt("Reconnect to the environment and try again."),
    });
  };

  const handleCloseFullscreen = () => {
    if (expandedRef.current) {
      expandedRef.current = false;
      onFullscreenChange?.(false);
    }
    setExpandedSrc(null);
  };

  const displayHeight = observedHeight > 0 ? observedHeight : initialHeight;

  return (
    <div
      ref={attachHost}
      data-slot="rich-html-render-card"
      data-view-id={validated.viewId}
      data-attachment-id={validated.htmlRender.attachmentId}
      data-status={validated.status}
      data-frame-height={String(displayHeight)}
    >
      <div data-slot="rich-html-render-topbar">
        <div data-slot="rich-html-render-heading">
          <span data-slot="rich-html-render-title">{validated.htmlRender.title}</span>
        </div>
        <div data-slot="rich-html-render-actions">
          {onOpenInPanel !== undefined && (
            <Button
              aria-label={gt("Open preview")}
              data-slot="rich-html-render-open-panel"
              onClick={() => onOpenInPanel(view)}
              size="icon-xs"
              variant="ghost-muted"
            >
              <ArrowSquareOut aria-hidden size={14} />
            </Button>
          )}
          <Button
            aria-label={gt("Open full screen")}
            data-slot="rich-html-render-fullscreen"
            disabled={validated.src === null}
            onClick={() => void handleOpenFullscreen()}
            size="icon-xs"
            variant="ghost-muted"
          >
            <CornersOut aria-hidden size={14} />
          </Button>
        </div>
      </div>

      <div ref={attachFrameBox} data-slot="rich-html-render-body">
        {validated.src === null ? (
          <div data-slot="rich-html-render-loading" role="status">
            <Spinner size="xs" />
            <span>
              <T>
                Loading <Var>{validated.htmlRender.title}</Var>…
              </T>
            </span>
          </div>
        ) : (
          <HtmlRenderFrame
            key={validated.replayKey}
            htmlRender={validated.htmlRender}
            src={validated.src}
            theme={theme}
            shortcuts={shortcuts}
            blockedShortcuts={blockedShortcuts}
            onNotify={onNotify}
            onOpenLink={handleOpenLink}
            onOpenImage={onOpenImage}
            renderExpandedImage={renderExpandedImage}
            onRequestExpandedSrc={handleRequestExpandedSrc}
            onFullscreenChange={onFullscreenChange}
          />
        )}
      </div>

      {expandedSrc !== null && (
        <HtmlRenderDialog
          src={expandedSrc}
          htmlRender={validated.htmlRender}
          onClose={handleCloseFullscreen}
          theme={theme}
          shortcuts={shortcuts}
          blockedShortcuts={blockedShortcuts}
          onOpenLink={handleOpenLink}
          onOpenImage={onOpenImage}
          renderExpandedImage={renderExpandedImage}
        />
      )}
    </div>
  );
}
