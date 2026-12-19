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
import { use, useEffect, useState } from "react";

import { GenericResourceCard } from "~/space/GenericResourceCard";
import type { ViewManifest } from "~/space/viewRegistry";
import { observeResize } from "~/ui/dom/observeResize";
import { ArrowSquareOut, ArrowsOutSimple, CornersOut, Lock, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { toastManager } from "~/ui/layout/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import "../rich-content/rich-content.css";
import {
  HtmlRenderDocument,
  HtmlRenderHostContext,
  type HtmlRenderHostValue,
} from "./BrowserDocumentFrame";
import { HtmlRenderDialog } from "./HtmlRenderDialog";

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

interface HtmlRenderSharedProps {
  readonly onRequestExpandedSrc?: (() => Promise<string | null>) | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly onNotify?: HtmlRenderHostValue["onNotify"];
  readonly onOpenLink?: HtmlRenderHostValue["onOpenLink"];
  readonly onOpenImage?: HtmlRenderHostValue["onOpenImage"];
  readonly renderExpandedImage?: HtmlRenderHostValue["renderExpandedImage"];
}

export interface RichHtmlRenderCardProps extends HtmlRenderSharedProps {
  readonly view: RichHtmlRenderView;
  readonly onOpenInPanel?: ((view: RichHtmlRenderView) => void) | undefined;
  readonly onHeightChange?: ((height: number) => void) | undefined;
  readonly manifest?: ViewManifest | undefined;
  readonly resourceDisabled?: boolean | undefined;
  readonly onEnableResource?: (() => void) | undefined;
}

export interface HtmlRenderFrameFlatProps extends HtmlRenderSharedProps {
  readonly view?: undefined;
  readonly htmlRender: HtmlRenderReference;
  readonly src: string | null;
  readonly failed?: boolean | undefined;
  readonly theme?: HtmlRenderTheme | undefined;
}

export type HtmlRenderFrameProps = RichHtmlRenderCardProps | HtmlRenderFrameFlatProps;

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
  if (hostElement) return hostElement.closest("[data-exodus-shell]") ?? hostElement;
  if (typeof document === "undefined") return null;
  return document.querySelector("[data-exodus-shell]") ?? document.documentElement;
}

export function resolveExodusHtmlRenderTheme(hostElement?: Element | null): HtmlRenderTheme {
  const shell = resolveShellHost(hostElement);
  const colorHost = hostElement ?? shell;
  const style =
    colorHost && typeof getComputedStyle === "function" ? getComputedStyle(colorHost) : null;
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

  return { appearance: isDark ? "dark" : "light", variables };
}

function isThemesEqual(left: HtmlRenderTheme, right: HtmlRenderTheme): boolean {
  if (left.appearance !== right.appearance) return false;
  const leftKeys = Object.keys(left.variables);
  return (
    leftKeys.length === Object.keys(right.variables).length &&
    leftKeys.every((key) => left.variables[key] === right.variables[key])
  );
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

export function isAllowedHtmlRenderSrc(src: string): boolean {
  const trimmed = src.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) return false;
  if (trimmed === "about:blank") return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (/^data:text\/html(?:;|,)/iu.test(trimmed)) return true;
  try {
    const { protocol } = new URL(trimmed);
    return protocol === "https:" || protocol === "http:" || protocol === "blob:";
  } catch {
    return false;
  }
}

export function resolveSafeExternalLinkUrl(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) return null;
  try {
    const base = typeof window !== "undefined" ? window.location.href : "https://exodus.local/";
    const parsed = new URL(trimmed, base);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function hasActiveUserActivation(): boolean {
  if (typeof navigator === "undefined" || navigator.userActivation === undefined) return true;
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
  const fail = (
    reason: "malformed" | "blocked" | "invalidated" | "unavailable",
  ): ValidatedRichHtmlRender => ({
    kind: "degraded",
    reason,
    title,
    detail: view.reason,
    fallbackResource: view.fallbackResource,
  });

  if (view.kind !== "html_render" || htmlRender === undefined || viewId === null) {
    return fail("malformed");
  }
  if (view.status === "blocked") return fail("blocked");
  if (view.status === "invalidated") return fail("invalidated");
  if (view.status === "unavailable" || view.failed) return fail("unavailable");
  if (view.src !== null && (typeof view.src !== "string" || !isAllowedHtmlRenderSrc(view.src))) {
    return fail("blocked");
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
  const tone = reason === "invalidated" || reason === "unavailable" ? "warning" : "error";
  const IconComponent = reason === "blocked" ? Lock : WarningCircle;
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
            {detail ??
              (reason === "blocked" ? (
                <T>This preview cannot be rendered because its source or policy check failed.</T>
              ) : reason === "invalidated" ? (
                <T>This saved preview is no longer available under current access permissions.</T>
              ) : reason === "unavailable" ? (
                <T>The HTML attachment could not be loaded.</T>
              ) : (
                <T>The HTML preview metadata is invalid and was isolated from the conversation.</T>
              ))}
          </p>
        </div>
      </div>
    </div>
  );
}

const MAX_MEASURED_CONTENT_HEIGHTS = 200;
const measuredContentHeights = new Map<string, number>();

function rememberContentHeight(attachmentId: string, height: number) {
  measuredContentHeights.delete(attachmentId);
  measuredContentHeights.set(attachmentId, height);
  if (measuredContentHeights.size > MAX_MEASURED_CONTENT_HEIGHTS) {
    const oldest = measuredContentHeights.keys().next().value;
    if (oldest !== undefined) measuredContentHeights.delete(oldest);
  }
}

function InnerHtmlRenderBox({
  htmlRender,
  src,
  failed,
  theme,
  shortcuts,
  blockedShortcuts,
  onOpenLink,
  onOpenImage,
  renderExpandedImage,
  onFullscreenChange,
  onBoxHeightChange,
  showFloatingFullscreen,
  onOpenFullscreen,
}: {
  readonly htmlRender: HtmlRenderReference;
  readonly src: string | null;
  readonly failed?: boolean | undefined;
  readonly theme?: HtmlRenderTheme | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly onOpenLink?: HtmlRenderHostValue["onOpenLink"];
  readonly onOpenImage?: HtmlRenderHostValue["onOpenImage"];
  readonly renderExpandedImage?: HtmlRenderHostValue["renderExpandedImage"];
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly onBoxHeightChange?: ((height: number) => void) | undefined;
  readonly showFloatingFullscreen: boolean;
  readonly onOpenFullscreen: (loadedSrc: string | null) => void;
}) {
  const gt = useGT();
  const { attachmentId, title } = htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const [contentHeight, setContentHeight] = useState(() =>
    measuredContentHeights.get(attachmentId),
  );
  // Keep the first resolved URL while mounted so token renewals do not reload the frame.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(() => src);
  if (loadedSrc === null && src !== null) setLoadedSrc(src);
  const [unavailable, setUnavailable] = useState(false);

  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (!entry) return;
      setWidth(entry.contentRect.width);
      const nextHeight = Math.round(entry.contentRect.height);
      if (nextHeight > 0) onBoxHeightChange?.(nextHeight);
    });
  };

  const height = htmlRenderFrameHeight(htmlRender, width, contentHeight);

  return (
    <div
      ref={observeBox}
      className="group/html-render relative"
      style={unavailable ? undefined : { height }}
    >
      {loadedSrc !== null ? (
        <>
          <HtmlRenderDocument
            src={loadedSrc}
            title={title}
            className="block size-full"
            layoutHeight={height}
            containScroll
            theme={theme}
            shortcuts={shortcuts}
            blockedShortcuts={blockedShortcuts}
            onOpenLink={onOpenLink}
            onOpenImage={onOpenImage}
            renderExpandedImage={renderExpandedImage}
            onContentHeight={(measuredHeight) => {
              rememberContentHeight(attachmentId, measuredHeight);
              setContentHeight(measuredHeight);
            }}
            onFullscreenChange={onFullscreenChange}
            onUnavailable={setUnavailable}
          />
          {showFloatingFullscreen ? (
            <div
              className={
                unavailable
                  ? "absolute end-2 top-2 z-10 flex gap-1 opacity-100"
                  : "pointer-coarse:opacity-100 absolute end-2 top-2 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100"
              }
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      aria-label={gt("Open full screen")}
                      size="icon-xs"
                      variant="glass"
                      onClick={() => onOpenFullscreen(loadedSrc)}
                    />
                  }
                >
                  <ArrowsOutSimple className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup side="left">
                  <T>Open full screen</T>
                </TooltipPopup>
              </Tooltip>
            </div>
          ) : null}
        </>
      ) : failed ? (
        <p className="flex size-full items-center justify-center text-xs text-(color:--ex-text-muted)">
          <T>
            Unable to load <Var>{title}</Var>
          </T>
        </p>
      ) : null}
    </div>
  );
}

function HtmlRenderFrameStage({
  htmlRender,
  src,
  replayKey,
  failed,
  theme,
  shortcuts,
  blockedShortcuts,
  onRequestExpandedSrc,
  onFullscreenChange,
  onNotify,
  onOpenLink,
  onOpenImage,
  renderExpandedImage,
  requireUserActivation,
  onBoxHeightChange,
  onMountCardHost,
  card,
}: {
  readonly htmlRender: HtmlRenderReference;
  readonly src: string | null;
  readonly replayKey?: string | undefined;
  readonly failed?: boolean | undefined;
  readonly theme?: HtmlRenderTheme | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly onRequestExpandedSrc?: (() => Promise<string | null>) | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly onNotify?: HtmlRenderHostValue["onNotify"];
  readonly onOpenLink?: HtmlRenderHostValue["onOpenLink"];
  readonly onOpenImage?: HtmlRenderHostValue["onOpenImage"];
  readonly renderExpandedImage?: HtmlRenderHostValue["renderExpandedImage"];
  readonly requireUserActivation: boolean;
  readonly onBoxHeightChange?: ((height: number) => void) | undefined;
  readonly onMountCardHost?:
    | ((element: HTMLDivElement | null) => (() => void) | undefined)
    | undefined;
  readonly card?:
    | {
        readonly view: RichHtmlRenderView;
        readonly viewId: string;
        readonly status: "ready" | "loading";
        readonly displayHeight: number;
        readonly onOpenInPanel?: ((view: RichHtmlRenderView) => void) | undefined;
      }
    | undefined;
}) {
  const gt = useGT();
  const host = use(HtmlRenderHostContext);
  const notify = onNotify ?? host?.onNotify ?? toastManager.add;
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const expanded = expandedSrc !== null;
  // Tied to the viewer's lifetime: unmounting while expanded releases any fullscreen scroll lock.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- holds the parent's fullscreen pin while expanded and releases it on collapse or unmount
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);

  const openFullscreen = async (fallbackSrc: string | null) => {
    let url: string | null = fallbackSrc;
    if (requireUserActivation) {
      if (!hasActiveUserActivation()) {
        url = null;
      } else if (onRequestExpandedSrc) {
        const nextSrc = await onRequestExpandedSrc().catch(() => null);
        url = nextSrc !== null && isAllowedHtmlRenderSrc(nextSrc) ? nextSrc : null;
      }
    } else if (onRequestExpandedSrc) {
      url = await onRequestExpandedSrc().catch(() => null);
    }
    if (url !== null) {
      setExpandedSrc(url);
      return;
    }
    notify({
      type: "error",
      title: gt("Page unavailable"),
      description: gt("Reconnect to the environment and try again."),
    });
  };

  const frameBody =
    card && src === null ? (
      <div data-slot="rich-html-render-loading" role="status">
        <Spinner size="xs" />
        <span>
          <T>
            Loading <Var>{htmlRender.title}</Var>…
          </T>
        </span>
      </div>
    ) : (
      <InnerHtmlRenderBox
        key={replayKey}
        htmlRender={htmlRender}
        src={src}
        failed={failed}
        theme={theme}
        shortcuts={shortcuts}
        blockedShortcuts={blockedShortcuts}
        onOpenLink={onOpenLink}
        onOpenImage={onOpenImage}
        renderExpandedImage={renderExpandedImage}
        onFullscreenChange={onFullscreenChange}
        onBoxHeightChange={onBoxHeightChange}
        showFloatingFullscreen={card === undefined}
        onOpenFullscreen={(currentSrc) => void openFullscreen(currentSrc)}
      />
    );

  const dialog =
    expandedSrc !== null ? (
      <HtmlRenderDialog
        src={expandedSrc}
        htmlRender={htmlRender}
        onClose={() => setExpandedSrc(null)}
        theme={theme}
        shortcuts={shortcuts}
        blockedShortcuts={blockedShortcuts}
        onOpenLink={onOpenLink}
        onOpenImage={onOpenImage}
        renderExpandedImage={renderExpandedImage}
      />
    ) : null;

  if (!card) {
    return (
      <>
        {frameBody}
        {dialog}
      </>
    );
  }

  return (
    <div
      ref={onMountCardHost}
      data-slot="rich-html-render-card"
      data-view-id={card.viewId}
      data-attachment-id={htmlRender.attachmentId}
      data-status={card.status}
      data-frame-height={String(card.displayHeight)}
    >
      <div data-slot="rich-html-render-topbar">
        <div data-slot="rich-html-render-heading">
          <span data-slot="rich-html-render-title">{htmlRender.title}</span>
        </div>
        <div data-slot="rich-html-render-actions">
          {card.onOpenInPanel !== undefined ? (
            <Button
              aria-label={gt("Open preview")}
              data-slot="rich-html-render-open-panel"
              onClick={() => card.onOpenInPanel?.(card.view)}
              size="icon-xs"
              variant="ghost-muted"
            >
              <ArrowSquareOut aria-hidden size={14} />
            </Button>
          ) : null}
          <Button
            aria-label={gt("Open full screen")}
            data-slot="rich-html-render-fullscreen"
            disabled={src === null}
            onClick={() => void openFullscreen(src)}
            size="icon-xs"
            variant="ghost-muted"
          >
            <CornersOut aria-hidden size={14} />
          </Button>
        </div>
      </div>
      <div data-slot="rich-html-render-body">{frameBody}</div>
      {dialog}
    </div>
  );
}

function HtmlRenderCardFrame(props: RichHtmlRenderCardProps) {
  const { view, manifest, resourceDisabled = false, onEnableResource, onHeightChange } = props;
  const validated = validateRichHtmlRenderView(view);
  const [theme, setTheme] = useState<HtmlRenderTheme>(() => resolveExodusHtmlRenderTheme());
  const initialHeight =
    validated.kind === "ready"
      ? htmlRenderFrameHeight(validated.htmlRender, HTML_RENDER_COLUMN_WIDTH)
      : 0;
  const [observedHeight, setObservedHeight] = useState(initialHeight);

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

  const attachHost = (element: HTMLDivElement | null) => {
    if (!element) return undefined;
    const syncTheme = () => {
      const next = resolveExodusHtmlRenderTheme(element);
      setTheme((current) => (isThemesEqual(current, next) ? current : next));
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    const attrOptions = {
      attributes: true,
      attributeFilter: [
        "class",
        "style",
        "data-exodus-theme",
        "data-theme-id",
        "data-desk-palette",
        "data-variant",
      ],
    };
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, attrOptions);
    }
    return () => observer.disconnect();
  };

  const handleOpenLink: NonNullable<HtmlRenderHostValue["onOpenLink"]> = (url, modifiers) => {
    if (!hasActiveUserActivation()) return;
    const safeUrl = resolveSafeExternalLinkUrl(url);
    if (safeUrl === null) return;
    if (props.onOpenLink) {
      props.onOpenLink(safeUrl, modifiers);
      return;
    }
    if (typeof window !== "undefined") window.open(safeUrl, "_blank", "noopener,noreferrer");
  };

  const handleBoxHeightChange = (nextHeight: number) => {
    setObservedHeight((current) => {
      if (current === nextHeight) return current;
      onHeightChange?.(nextHeight);
      return nextHeight;
    });
  };

  return (
    <HtmlRenderFrameStage
      htmlRender={validated.htmlRender}
      src={validated.src}
      replayKey={validated.replayKey}
      theme={theme}
      shortcuts={props.shortcuts}
      blockedShortcuts={props.blockedShortcuts}
      onRequestExpandedSrc={props.onRequestExpandedSrc}
      onFullscreenChange={props.onFullscreenChange}
      onNotify={props.onNotify}
      onOpenLink={handleOpenLink}
      onOpenImage={props.onOpenImage}
      renderExpandedImage={props.renderExpandedImage}
      requireUserActivation
      onBoxHeightChange={handleBoxHeightChange}
      onMountCardHost={attachHost}
      card={{
        view,
        viewId: validated.viewId,
        status: validated.status,
        displayHeight: observedHeight > 0 ? observedHeight : initialHeight,
        onOpenInPanel: props.onOpenInPanel,
      }}
    />
  );
}

function isCardFrameProps(props: HtmlRenderFrameProps): props is RichHtmlRenderCardProps {
  return "view" in props && props.view !== undefined;
}

export function HtmlRenderFrame(props: HtmlRenderFrameProps) {
  if (isCardFrameProps(props)) {
    return <HtmlRenderCardFrame {...props} />;
  }
  return (
    <HtmlRenderFrameStage
      htmlRender={props.htmlRender}
      src={props.src}
      failed={props.failed}
      theme={props.theme}
      shortcuts={props.shortcuts}
      blockedShortcuts={props.blockedShortcuts}
      onRequestExpandedSrc={props.onRequestExpandedSrc}
      onFullscreenChange={props.onFullscreenChange}
      onNotify={props.onNotify}
      onOpenLink={props.onOpenLink}
      onOpenImage={props.onOpenImage}
      renderExpandedImage={props.renderExpandedImage}
      requireUserActivation={false}
    />
  );
}
