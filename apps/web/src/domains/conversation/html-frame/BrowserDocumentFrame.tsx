import type { ToastNotice } from "~/ui/layout/toast";
import {
  HTML_RENDER_DEFAULT_FONTS,
  HTML_RENDER_CONTAIN_SCROLL_FRAGMENT,
  filePreviewRestoreScrollMessage,
  htmlRenderResult,
  htmlRenderShortcutsMessage,
  htmlRenderTheme,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  isFilePreviewScrollRestored,
  readFilePreviewScroll,
  readHtmlRenderContentHeight,
  readHtmlRenderEmpty,
  readHtmlRenderPresent,
  readHtmlRenderImageRequest,
  readHtmlRenderKeyDown,
  readHtmlRenderLinkRequest,
  type FilePreviewScroll,
  type HtmlRenderShortcut,
  type HtmlRenderTheme,
} from "@exodus/shared/htmlRender";
import {
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type KeybindingCommand,
} from "@exodus/contracts/content";
import { matchesKeybindingShortcut, normalizeEventKey } from "@exodus/shared/keybindings";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
} from "@exodus/shared/themePalettes";
import { T, useGT, Var } from "gt-react";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { cn } from "~/ui/cn";
import { CaretLeft, CaretRight, X } from "~/ui/icons";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { Spinner } from "~/ui/layout/spinner";
import { Dialog, DialogPopup, DialogTitle } from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";

export interface HtmlRenderExpandedImage {
  readonly images: ReadonlyArray<{
    readonly src: string | null;
    readonly name: string;
    readonly mimeType?: string | undefined;
  }>;
  readonly index: number;
}

export interface PdfDocumentViewState {
  readonly page: number;
  readonly offset: number;
  readonly zoom: number | null;
  readonly left: number;
}

export interface HtmlRenderHostValue {
  readonly onNotify?: ((notice: ToastNotice) => void) | undefined;
  readonly theme?: HtmlRenderTheme | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly isElectron?: boolean | undefined;
  readonly pdfLoadingFallback?: ReactNode;
  readonly onOpenLink?:
    | ((url: string, modifiers: { metaKey: boolean; ctrlKey: boolean }) => void)
    | undefined;
  readonly onOpenImage?: ((preview: HtmlRenderExpandedImage) => void) | undefined;
  readonly renderExpandedImage?:
    | ((props: { preview: HtmlRenderExpandedImage; onClose: () => void }) => ReactNode)
    | undefined;
  readonly renderPdf?:
    | ((props: {
        readonly src: string;
        readonly title: string;
        readonly positionKey: string;
        readonly initialView?: PdfDocumentViewState | undefined;
        readonly onViewChange?: ((view: PdfDocumentViewState) => void) | undefined;
        readonly actions?: ReactNode;
      }) => ReactNode)
    | undefined;
}

/** Optional host runtime capabilities supplied by the enclosing shell or route. */
export const HtmlRenderHostContext = createContext<HtmlRenderHostValue | null>(null);

/**
 * The page reports the keys, and a page script can report any key it likes,
 * so only read-only UI navigation/layout commands are here, never one that
 * mutates a thread or opens a backend browser preview session.
 */
export const HTML_RENDER_SHORTCUT_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "commandPalette.toggle",
  "filePicker.toggle",
  "projectSearch.toggle",
  "chat.find",
  "sidebar.toggle",
  "rightPanel.toggle",
  "rightPanel.toggleMaximized",
  "threadPanel.toggle",
  "navigation.back",
  "navigation.forward",
  "thread.previous",
  "thread.next",
  ...THREAD_JUMP_KEYBINDING_COMMANDS,
  ...MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
]);

const EMPTY_SHORTCUTS: ReadonlyArray<HtmlRenderShortcut> = [];

function resolveFallbackHtmlRenderTheme(): HtmlRenderTheme {
  const isDark =
    typeof document !== "undefined" &&
    (document.documentElement.classList.contains("dark") ||
      Boolean(document.querySelector('[data-exodus-shell][data-exodus-theme="dark"]')));
  return isDark
    ? htmlRenderTheme(T3_CODE_DARK_THEME_COLORS, "dark", HTML_RENDER_DEFAULT_FONTS)
    : htmlRenderTheme(T3_CODE_LIGHT_THEME_COLORS, "light", HTML_RENDER_DEFAULT_FONTS);
}

function DefaultExpandedImageViewer(props: {
  readonly preview: HtmlRenderExpandedImage;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [index, setIndex] = useState(props.preview.index);
  const current = props.preview.images[index] ?? props.preview.images[0];
  if (!current || current.src === null) return null;
  const count = props.preview.images.length;

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1"
      >
        <DialogTitle className="sr-only">{gt("Expanded image preview")}</DialogTitle>
        <div className="relative flex flex-col items-center gap-3">
          <div className="flex w-full items-center justify-end">
            <Button aria-label={gt("Close")} size="icon-xs" variant="glass" onClick={props.onClose}>
              <X />
            </Button>
          </div>
          <img
            src={current.src}
            alt={current.name}
            className="max-h-[80vh] max-w-[90vw] rounded-(--ex-radius-card) object-contain"
          />
          {count > 1 ? (
            <div className="flex items-center gap-2 rounded-(--ex-radius-pill) border border-(--ex-border) bg-(--ex-surface) px-2 py-1 text-xs text-(color:--ex-text)">
              <Button
                aria-label={gt("Previous media")}
                size="icon-xs"
                variant="ghost"
                disabled={index <= 0}
                onClick={() => setIndex((value) => Math.max(0, value - 1))}
              >
                <CaretLeft />
              </Button>
              <span className="tabular-nums">
                {index + 1} / {count}
              </span>
              <Button
                aria-label={gt("Next media")}
                size="icon-xs"
                variant="ghost"
                disabled={index >= count - 1}
                onClick={() => setIndex((value) => Math.min(count - 1, value + 1))}
              >
                <CaretRight />
              </Button>
            </div>
          ) : null}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

// The document stays mounted while each revision gets a fresh viewer instance and retains view state.
function PdfDocument(props: {
  readonly src: string;
  readonly title: string;
  readonly documentKey: string;
  readonly isElectron?: boolean | undefined;
  readonly pdfLoadingFallback?: ReactNode;
  readonly renderPdf?: HtmlRenderHostValue["renderPdf"];
  readonly actions?: ReactNode;
}) {
  const [view, setView] = useState<PdfDocumentViewState>({
    page: 0,
    offset: 0,
    zoom: null,
    left: 0,
  });
  return (
    <PdfDocumentRevision
      key={props.documentKey}
      src={props.src}
      title={props.title}
      positionKey={props.documentKey}
      initialView={view}
      onViewChange={setView}
      isElectron={props.isElectron}
      pdfLoadingFallback={props.pdfLoadingFallback}
      renderPdf={props.renderPdf}
      actions={props.actions}
    />
  );
}

// Keep signed URL renewals from reloading the same PDF revision.
function PdfDocumentRevision(props: {
  src: string;
  title: string;
  positionKey: string;
  initialView: PdfDocumentViewState;
  onViewChange: (view: PdfDocumentViewState) => void;
  isElectron?: boolean | undefined;
  pdfLoadingFallback?: ReactNode;
  renderPdf?: HtmlRenderHostValue["renderPdf"];
  actions?: ReactNode;
}) {
  const [src] = useState(props.src);
  const native =
    !props.isElectron &&
    navigator.pdfViewerEnabled &&
    !/iPad|iPhone|iPod/.test(navigator.userAgent) &&
    !(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (native) {
    return (
      // oxlint-disable-next-line react/iframe-missing-sandbox -- Chromium's PDF plugin requires an unsandboxed frame; src is an exact-file asset grant.
      <iframe
        src={`${src.split("#", 1)[0]}#navpanes=0&view=FitH`}
        title={props.title}
        className="block h-full min-h-0 w-full flex-1 border-0 bg-(--ex-surface)"
      />
    );
  }
  if (props.renderPdf) {
    return props.renderPdf({
      src,
      title: props.title,
      positionKey: props.positionKey,
      initialView: props.initialView,
      onViewChange: props.onViewChange,
      actions: props.actions,
    });
  }
  return (
    <div className="flex flex-1 items-center justify-center p-4">
      {props.pdfLoadingFallback ?? (
        <Alert className="max-w-md">
          <Spinner size="sm" tone="muted" />
          <AlertDescription>
            <T>Embedded PDF viewer is not configured for this environment.</T>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/**
 * HTML runs in a sandboxed frame with an opaque origin, so a page cannot reach
 * the app's session or storage. PDFs use a native viewer or the caller-provided PDF renderer.
 */
export function BrowserDocumentFrame(props: {
  readonly src: string;
  readonly title: string;
  readonly pdf: boolean;
  readonly htmlRender?: boolean | undefined;
  /** Stable resource identity and revision; defaults to src for callers that reload on URL changes. */
  readonly documentKey?: string | undefined;
  /** Resource identity without its revision, so PDF reloads can retain the reading position. */
  readonly documentId?: string | undefined;
  /** Toolbar actions for the in-app PDF viewer; Chromium's own viewer brings its own. */
  readonly pdfActions?: ReactNode;
  readonly isElectron?: boolean | undefined;
  readonly pdfLoadingFallback?: ReactNode;
  readonly renderPdf?: HtmlRenderHostValue["renderPdf"];
  readonly theme?: HtmlRenderTheme | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly onOpenLink?: HtmlRenderHostValue["onOpenLink"];
  readonly onOpenImage?: HtmlRenderHostValue["onOpenImage"];
  readonly renderExpandedImage?: HtmlRenderHostValue["renderExpandedImage"];
}) {
  const host = use(HtmlRenderHostContext);
  const key = props.documentKey ?? props.src;
  if (props.pdf) {
    return (
      <PdfDocument
        key={props.documentId ?? key}
        documentKey={key}
        src={props.src}
        title={props.title}
        isElectron={props.isElectron ?? host?.isElectron}
        pdfLoadingFallback={props.pdfLoadingFallback ?? host?.pdfLoadingFallback}
        renderPdf={props.renderPdf ?? host?.renderPdf}
        actions={props.pdfActions}
      />
    );
  }
  if (props.htmlRender) {
    return (
      <HtmlRenderDocument
        key={key}
        src={props.src}
        title={props.title}
        className="min-h-0 flex-1"
        theme={props.theme}
        shortcuts={props.shortcuts}
        blockedShortcuts={props.blockedShortcuts}
        onOpenLink={props.onOpenLink}
        onOpenImage={props.onOpenImage}
        renderExpandedImage={props.renderExpandedImage}
      />
    );
  }
  return (
    <FileDocument
      key={props.documentId ?? key}
      documentKey={key}
      src={props.src}
      title={props.title}
    />
  );
}

interface FileDocumentRevision {
  readonly key: string;
  readonly src: string;
}

interface FileDocumentFrames {
  readonly shown: FileDocumentRevision;
  readonly next: FileDocumentRevision | null;
}

// Identity, not key, so a late load from a replaced frame cannot uncover a newer unloaded one.
const showRevision =
  (next: FileDocumentRevision) =>
  (current: FileDocumentFrames): FileDocumentFrames =>
    current.next === next ? { shown: next, next: null } : current;

// A page whose load never fires (a stalled subresource) must not pin the previous revision.
const FILE_DOCUMENT_SWAP_TIMEOUT_MS = 5_000;

// URL renewals keep a revision's first URL, so they do not discard form input or scroll. A new
// revision loads beneath the page on screen, takes its scroll position and replaces it once
// painted, so no blank frame shows and the reader keeps their place.
function FileDocument(props: {
  readonly documentKey: string;
  readonly src: string;
  readonly title: string;
}) {
  const [frames, setFrames] = useState<FileDocumentFrames>(() => ({
    shown: { key: props.documentKey, src: props.src },
    next: null,
  }));
  if ((frames.next ?? frames.shown).key !== props.documentKey) {
    setFrames({
      shown: frames.shown,
      next:
        frames.shown.key === props.documentKey ? null : { key: props.documentKey, src: props.src },
    });
  }
  const { next } = frames;
  const shownFrame = useRef<HTMLIFrameElement>(null);
  const nextFrame = useRef<HTMLIFrameElement>(null);
  // The page reports its scroll position (see FILE_PREVIEW_SCROLL_SCRIPT); the next revision
  // scrolls there before it is uncovered.
  const scroll = useRef<FilePreviewScroll | null>(null);
  // Two frames let the browser paint the incoming page before it is uncovered.
  const reveal = (revision: FileDocumentRevision) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setFrames(showRevision(revision))));
  const onFrameMessage = useEffectEvent((event: MessageEvent) => {
    const position = readFilePreviewScroll(event.data);
    if (position !== undefined) {
      if (event.source === shownFrame.current?.contentWindow) scroll.current = position;
    } else if (
      next !== null &&
      event.source === nextFrame.current?.contentWindow &&
      isFilePreviewScrollRestored(event.data)
    ) {
      reveal(next);
    }
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- listens for the frames' scroll reports
  useEffect(() => {
    const onMessage = (event: MessageEvent) => onFrameMessage(event);
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- swaps in a revision whose load event never arrives
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => setFrames(showRevision(next)), FILE_DOCUMENT_SWAP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [next]);
  // The shown frame stays last so it paints on top and is never moved, which would reload it.
  return (
    <div className="relative min-h-0 flex-1">
      {[next, frames.shown].map((revision) =>
        revision === null ? null : (
          <iframe
            key={revision.key}
            ref={revision === next ? nextFrame : shownFrame}
            src={revision.src}
            title={props.title}
            className="absolute inset-0 size-full border-0"
            style={{ backgroundColor: "Canvas" }}
            sandbox="allow-scripts allow-forms allow-popups allow-downloads"
            inert={revision === next}
            aria-hidden={revision === next ? true : undefined}
            onLoad={
              revision === next
                ? (event) => {
                    if (scroll.current === null) {
                      reveal(revision);
                      return;
                    }
                    event.currentTarget.contentWindow?.postMessage(
                      filePreviewRestoreScrollMessage(scroll.current),
                      "*",
                    );
                  }
                : undefined
            }
          />
        ),
      )}
    </div>
  );
}

/** Keep the initial URL while mounted; re-signing must not reload the page. */
export function HtmlRenderDocument(props: {
  readonly src: string;
  readonly title: string;
  readonly className?: string | undefined;
  readonly onContentHeight?: ((height: number) => void) | undefined;
  /** Keeps the page's scrollIntoView calls from scrolling the host, for frames inline in the chat. */
  readonly containScroll?: boolean | undefined;
  /** Reports fullscreen changes so virtualized rows can stay mounted. */
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  /** A hard failure, or a page that still looks empty after load. False clears an empty notice. */
  readonly onUnavailable?: ((unavailable: boolean) => void) | undefined;
  /**
   * Viewport height while an empty notice is showing. The iframe keeps this height and the
   * parent's width, so a responsive page is not measured in a 1px frame.
   */
  readonly layoutHeight?: number | undefined;
  readonly theme?: HtmlRenderTheme | undefined;
  readonly shortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly blockedShortcuts?: ReadonlyArray<HtmlRenderShortcut> | undefined;
  readonly onOpenLink?: HtmlRenderHostValue["onOpenLink"];
  readonly onOpenImage?: HtmlRenderHostValue["onOpenImage"];
  readonly renderExpandedImage?: HtmlRenderHostValue["renderExpandedImage"];
}) {
  const host = use(HtmlRenderHostContext);
  const theme = props.theme ?? host?.theme ?? resolveFallbackHtmlRenderTheme();
  const shortcuts = props.shortcuts ?? host?.shortcuts ?? EMPTY_SHORTCUTS;
  const blockedShortcuts = props.blockedShortcuts ?? host?.blockedShortcuts ?? EMPTY_SHORTCUTS;
  const onOpenLink = props.onOpenLink ?? host?.onOpenLink;
  const onOpenImage = props.onOpenImage ?? host?.onOpenImage;
  const renderExpandedImage = props.renderExpandedImage ?? host?.renderExpandedImage;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [src] = useState(
    () =>
      `${props.src.split("#", 1)[0]}${htmlRenderThemeFragment(theme)}${props.containScroll ? HTML_RENDER_CONTAIN_SCROLL_FRAGMENT : ""}`,
  );
  const [loaded, setLoaded] = useState(false);
  const [failure, setFailure] = useState<"empty" | "failed" | null>(null);
  const hasLoadedInitialRef = useRef(false);
  const [expandedImage, setExpandedImage] = useState<HtmlRenderExpandedImage | null>(null);
  const postTheme = () => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  };
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- posts the current theme to the sandboxed iframe's window
  useEffect(postTheme, [theme]);
  const postShortcuts = () => {
    frameRef.current?.contentWindow?.postMessage(
      htmlRenderShortcutsMessage([...shortcuts], [...blockedShortcuts]),
      "*",
    );
  };
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- posts allowed and blocked shortcuts to the sandboxed iframe's window
  useEffect(postShortcuts, [blockedShortcuts, shortcuts]);
  // Pages can forge key/code pairs; reject pairs matching other bindings and require named keys to match the shortcut.
  const isShortcut = useEffectEvent(
    (key: NonNullable<ReturnType<typeof readHtmlRenderKeyDown>>) => {
      const matches = (shortcut: HtmlRenderShortcut) =>
        matchesKeybindingShortcut(key, { ...shortcut, modKey: false }, navigator.platform);
      const allowed = shortcuts.filter(matches);
      return (
        allowed.length > 0 &&
        !blockedShortcuts.some(matches) &&
        (key.key.length === 1 ||
          key.key === "Dead" ||
          allowed.some((shortcut) => shortcut.key === normalizeEventKey(key.key)))
      );
    },
  );
  const open = useEffectEvent((url: string, modifiers: { metaKey: boolean; ctrlKey: boolean }) => {
    if (onOpenLink) {
      onOpenLink(url, modifiers);
      return;
    }
    try {
      const parsed = new URL(url, window.location.href);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        window.open(parsed.href, "_blank", "noopener,noreferrer");
      }
    } catch {
      // Ignore malformed link requests from sandboxed frames.
    }
  });
  const { onFullscreenChange } = props;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reports fullscreen to the parent while the image viewer is open, and clears it on unmount
  useEffect(() => {
    if (expandedImage === null) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expandedImage, onFullscreenChange]);
  // Links, keys and images require frame focus and recent reader activity: a page can take
  // focus by script, so this blocks opens on load, though not a page that waits for the
  // reader's next input.
  const onFrameMessage = useEffectEvent((frame: HTMLIFrameElement, event: MessageEvent) => {
    if (readHtmlRenderPresent(event.data)) {
      if (failure === "failed") return;
      setFailure(null);
      props.onUnavailable?.(false);
      return;
    }
    if (readHtmlRenderEmpty(event.data)) {
      setFailure("empty");
      props.onUnavailable?.(true);
      return;
    }
    const height = readHtmlRenderContentHeight(event.data);
    if (height !== undefined) {
      props.onContentHeight?.(height);
      return;
    }
    if (document.activeElement !== frame || navigator.userActivation?.isActive === false) return;
    const linkRequest = readHtmlRenderLinkRequest(event.data);
    if (linkRequest !== undefined) {
      open(linkRequest.url, linkRequest);
      frame.contentWindow?.postMessage(htmlRenderResult(linkRequest.id), "*");
      return;
    }
    const key = readHtmlRenderKeyDown(event.data);
    if (key !== undefined) {
      if (isShortcut(key)) {
        frame.dispatchEvent(
          new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true }),
        );
      }
      return;
    }
    const imageRequest = readHtmlRenderImageRequest(event.data);
    if (imageRequest !== undefined) {
      const preview: HtmlRenderExpandedImage = {
        images: [...imageRequest.images],
        index: imageRequest.index,
      };
      if (onOpenImage) {
        onOpenImage(preview);
      } else {
        setExpandedImage(preview);
      }
    }
  });
  const onFrameLoadError = useEffectEvent(() => {
    setFailure("failed");
    props.onUnavailable?.(true);
  });
  // Attach at commit because a fast page may post its initial height before passive effects run.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- attaches a window message listener for the iframe at commit, before its first height post
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source === frame.contentWindow) onFrameMessage(frame, event);
    };
    // React listens for load on an iframe, but not for error.
    const onError = () => onFrameLoadError();
    frame.addEventListener("error", onError);
    window.addEventListener("message", onMessage);
    return () => {
      frame.removeEventListener("error", onError);
      window.removeEventListener("message", onMessage);
    };
  }, []);
  const parked = failure === "empty";
  return (
    <>
      {failure === "failed" ? (
        <p
          role="status"
          data-slot="html-render-unavailable"
          data-reason="failed"
          className="px-4 py-6 text-center text-xs text-(color:--ex-text-muted)"
        >
          <T>
            Unable to load <Var>{props.title}</Var>
          </T>
        </p>
      ) : (
        <>
          <iframe
            ref={frameRef}
            src={src}
            title={props.title}
            // Never allow-same-origin, allow-popups, allow-top-navigation, or allow-top-navigation-by-user-activation.
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            // Lets a page's video or image viewer take the screen.
            allow="fullscreen"
            aria-hidden={parked || undefined}
            onLoad={() => {
              if (!hasLoadedInitialRef.current) {
                hasLoadedInitialRef.current = true;
                setLoaded(true);
              }
              // A later load is the document settling. Keep the page that already painted.
              postTheme();
              postShortcuts();
            }}
            // Match the blank document's scheme to avoid dark-mode white flashes, then follow the app after load.
            // The empty notice hides the frame visually but leaves its viewport at the preview size.
            className={cn(
              "border-0 scheme-light",
              parked ? "pointer-events-none absolute inset-x-0 top-0 w-full" : props.className,
            )}
            style={{
              ...(loaded ? { colorScheme: theme.appearance } : {}),
              ...(parked
                ? { height: props.layoutHeight ?? 320, visibility: "hidden" as const }
                : {}),
            }}
          />
          {parked ? (
            <p
              role="status"
              data-slot="html-render-unavailable"
              data-reason="empty"
              className="px-4 py-6 text-center text-xs text-(color:--ex-text-muted)"
            >
              <T>This page has nothing to show.</T>
            </p>
          ) : null}
        </>
      )}
      {expandedImage !== null ? (
        renderExpandedImage ? (
          renderExpandedImage({
            preview: expandedImage,
            onClose: () => setExpandedImage(null),
          })
        ) : (
          <DefaultExpandedImageViewer
            preview={expandedImage}
            onClose={() => setExpandedImage(null)}
          />
        )
      ) : null}
    </>
  );
}
