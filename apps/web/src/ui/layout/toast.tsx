import { Toast, type ToastManagerAddOptions } from "@base-ui/react/toast";
import { useGT } from "gt-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cn } from "../cn";
import {
  CaretDown,
  CaretUp,
  Check,
  CheckCircle,
  Copy,
  Info,
  Warning,
  WarningCircle,
  X,
} from "../icons";
import { RevealDisclosure } from "../motion/RevealDisclosure";
import { Button, buttonVariants, type ButtonVariant } from "../primitives/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../overlays/tooltip";
import { Spinner } from "./spinner";

export type ToastNotice = {
  type: "success" | "error" | "info" | "warning";
  title: string;
  description?: string;
};

export type ThreadToastData = {
  leadingIcon?: ReactNode;
  tooltipStyle?: boolean;
  onClose?: (() => void) | undefined;
  dismissAfterVisibleMs?: number;
  hideCopyButton?: boolean;
  additionalActions?: ReadonlyArray<{
    id: string;
    props: ComponentPropsWithoutRef<"button">;
  }>;
  secondaryActionProps?: ComponentPropsWithoutRef<"button">;
  secondaryActionVariant?: ButtonVariant;
  expandableContent?: ReactNode;
  expandableLabels?: { expand?: string; collapse?: string };
  expandableDescriptionTrigger?: boolean;
  actionLayout?: "inline" | "stacked-end";
  actionVariant?: ButtonVariant;
  scopeKey?: string | null;
  /** Keep long-running workbench status cards clear of the header actions. */
  avoidWorkspaceHeader?: boolean;
};

export type StackedThreadToastOptions = {
  type: "error" | "warning" | "success" | "info" | "loading";
  title: ReactNode;
  description?: ReactNode;
  timeout?: number;
  priority?: "low" | "high";
  actionProps?: ComponentPropsWithoutRef<"button">;
  actionVariant?: ThreadToastData["actionVariant"];
  data?: Omit<ThreadToastData, "actionLayout">;
};

export function stackedThreadToast(
  options: StackedThreadToastOptions,
): ToastManagerAddOptions<ThreadToastData> {
  const { type, title, description, timeout, priority, actionProps, actionVariant, data } = options;
  const mergedData: ThreadToastData = {
    ...data,
    actionLayout: "stacked-end",
    ...(actionVariant !== undefined ? { actionVariant } : {}),
  };
  return {
    type,
    title,
    data: mergedData,
    ...(description !== undefined ? { description } : {}),
    ...(timeout !== undefined ? { timeout } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(actionProps !== undefined ? { actionProps } : {}),
  };
}

export function hasVisibleToastAction(actionProps: unknown): boolean {
  if (actionProps == null || typeof actionProps !== "object" || !("children" in actionProps)) {
    return false;
  }
  const { children } = actionProps;
  return children != null && children !== false && children !== "";
}

export function shouldHideCollapsedToastContent(
  visibleToastIndex: number,
  visibleToastCount: number,
): boolean {
  return visibleToastCount > 1 && visibleToastIndex > 0;
}

type ToastWithLayoutProps = {
  height?: number | null | undefined;
  transitionStatus?: "starting" | "ending" | undefined;
};

type VisibleToastLayoutItem<TToast extends object> = {
  toast: TToast;
  visibleIndex: number;
  offsetY: number;
};

function normalizeToastHeight(height: number | null | undefined): number {
  return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : 0;
}

export function buildVisibleToastLayout<TToast extends object>(
  visibleToasts: readonly (TToast & ToastWithLayoutProps)[],
): {
  frontmostHeight: number;
  items: VisibleToastLayoutItem<TToast & ToastWithLayoutProps>[];
} {
  let fullIndex = 0;
  let fullOffsetY = 0;
  let liveIndex = 0;
  let liveOffsetY = 0;

  const items = visibleToasts.map((toast) => {
    const height = normalizeToastHeight(toast.height);
    const ending = toast.transitionStatus === "ending";
    const item = {
      toast,
      visibleIndex: ending ? fullIndex : liveIndex,
      offsetY: ending ? fullOffsetY : liveOffsetY,
    };
    fullOffsetY += height;
    fullIndex += 1;
    if (!ending) {
      liveOffsetY += height;
      liveIndex += 1;
    }
    return item;
  });

  const frontmostLiveToast = visibleToasts.find((toast) => toast.transitionStatus !== "ending");
  return {
    frontmostHeight: normalizeToastHeight(frontmostLiveToast?.height),
    items,
  };
}

type BaseToastManager = ReturnType<typeof Toast.createToastManager<ThreadToastData>>;
type ToastManagerListener = Parameters<BaseToastManager[" subscribe"]>[0];
type ToastManagerEvent = Parameters<ToastManagerListener>[0];

// Hold toasts queued before any provider mounts and replay them on subscription.
function createBufferedToastManager(): BaseToastManager {
  const manager = Toast.createToastManager<ThreadToastData>();
  const listeners = new Set<ToastManagerListener>();
  const pending: ToastManagerEvent[] = [];
  manager[" subscribe"]((event) => {
    if (listeners.size === 0) {
      pending.push(event);
      return;
    }
    for (const listener of listeners) listener(event);
  });
  return {
    ...manager,
    " subscribe"(listener) {
      listeners.add(listener);
      for (const event of pending.splice(0)) listener(event);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const toastManager = createBufferedToastManager();
const anchoredToastManager = createBufferedToastManager();
type ToastId = ReturnType<typeof toastManager.add>;
const threadToastVisibleTimeoutRemainingMs = new Map<ToastId, number>();

const TOAST_ICONS = {
  error: WarningCircle,
  info: Info,
  loading: Spinner,
  success: CheckCircle,
  warning: Warning,
} as const;

const ERROR_DESCRIPTION_CLAMP_MIN_CHARS = 180;
function errorDescriptionClampClass(type: unknown, description: unknown): string | undefined {
  if (type !== "error" || typeof description !== "string") return undefined;
  if (description.length < ERROR_DESCRIPTION_CLAMP_MIN_CHARS) return undefined;
  return "line-clamp-4";
}

const toastCornerDismissClass = "absolute z-20 -top-1.5 -right-1.5";
const toastCornerOrbClass = cn(
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-(--ex-border) bg-(--ex-surface) text-(color:--ex-text-muted) shadow-(--ex-shadow-subtle) outline-none",
  "transition-colors hover:bg-(--ex-surface-subtle) hover:text-(color:--ex-text)",
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring)",
);

function handleToastDismissClick(
  manager: typeof toastManager | typeof anchoredToastManager,
  toastId: ToastId,
  onClose: (() => void) | undefined,
) {
  onClose?.();
  manager.close(toastId);
}

function ExpandCaret({ open, className }: { open: boolean; className: string }) {
  const Icon = open ? CaretUp : CaretDown;
  return <Icon aria-hidden className={className} />;
}

function CopyErrorButton({ text }: { text: string }) {
  const [isCopied, setIsCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const gt = useGT();
  const label = isCopied ? gt("Copied error") : gt("Copy error");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- clears temporary copied-feedback timeout on unmount
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const handleCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setIsCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setIsCopied(false), 1800);
    });
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button size="icon-micro" variant="ghost-muted" aria-label={label} onClick={handleCopy} />
        }
      >
        {isCopied ? (
          <Check aria-hidden className="size-3 text-(color:--ex-diff-add)" />
        ) : (
          <Copy aria-hidden className="size-3" />
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

const toastExpandablePanelClassName =
  "mt-2 max-h-40 min-h-0 overflow-y-auto overscroll-contain pr-0.5 select-text";

function ToastDescriptionAndExpandable({
  toastData,
  toastDescription,
  toastType,
}: {
  toastData: ThreadToastData | undefined;
  toastDescription: unknown;
  toastType: unknown;
}) {
  const expandableContent = toastData?.expandableContent;
  const labels = toastData?.expandableLabels ?? {};
  const descriptionTrigger = toastData?.expandableDescriptionTrigger ?? false;
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const clampClass = errorDescriptionClampClass(toastType, toastDescription);
  const expandLabel = labels.expand ?? gt("Show details");
  const collapseLabel = labels.collapse ?? gt("Hide details");

  if (!expandableContent) {
    return (
      <Toast.Description
        className={cn(
          "min-w-0 select-text wrap-break-word text-(color:--ex-text-muted)",
          clampClass,
        )}
        data-slot="toast-description"
      />
    );
  }

  const toggle = () => setOpen((v) => !v);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    }
  };

  return (
    <>
      {descriptionTrigger ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <div
                aria-label={open ? collapseLabel : expandLabel}
                aria-expanded={open}
                className="group flex min-w-0 w-full cursor-pointer select-none items-start gap-1.5 rounded-(--ex-radius-control) text-left outline-none transition-colors hover:bg-(--ex-hover-fill) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring)"
                onClick={toggle}
                onKeyDown={onKeyDown}
                role="button"
                tabIndex={0}
              />
            }
          >
            <div className="min-w-0 flex-1">
              <Toast.Description
                className={cn(
                  "min-w-0 select-none wrap-break-word text-(color:--ex-text-muted) underline-offset-2 group-hover:underline",
                  clampClass,
                )}
                data-slot="toast-description"
              />
            </div>
            <ExpandCaret
              open={open}
              className="size-3.5 h-lh shrink-0 text-(color:--ex-text-muted)"
            />
          </TooltipTrigger>
          <TooltipPopup side="top">{open ? collapseLabel : expandLabel}</TooltipPopup>
        </Tooltip>
      ) : (
        <>
          <Toast.Description
            className={cn(
              "min-w-0 select-text wrap-break-word text-(color:--ex-text-muted)",
              clampClass,
            )}
            data-slot="toast-description"
          />
          <button
            aria-expanded={open}
            className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-(--ex-radius-control) py-0.5 text-left text-xs font-medium text-(color:--ex-text-muted) transition-colors hover:text-(color:--ex-text)"
            onClick={toggle}
            type="button"
          >
            <ExpandCaret open={open} className="size-3.5 shrink-0 opacity-80" />
            {open ? collapseLabel : expandLabel}
          </button>
        </>
      )}
      <RevealDisclosure open={open}>
        <div className={toastExpandablePanelClassName}>{expandableContent}</div>
      </RevealDisclosure>
    </>
  );
}

type ToastPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

interface ToastProviderProps extends Toast.Provider.Props {
  position?: ToastPosition;
  filterToast?: (data: ThreadToastData | undefined) => boolean;
}

function ThreadToastVisibleAutoDismiss({
  toastId,
  dismissAfterVisibleMs,
}: {
  toastId: ToastId;
  dismissAfterVisibleMs: number | undefined;
}) {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- pauses/resumes visible dismiss timer against page focus & visibility
  useEffect(() => {
    if (!dismissAfterVisibleMs || dismissAfterVisibleMs <= 0) return;
    if (typeof window === "undefined" || typeof document === "undefined") return;

    let remainingMs = threadToastVisibleTimeoutRemainingMs.get(toastId) ?? dismissAfterVisibleMs;
    let startedAtMs: number | null = null;
    let timeoutId: number | null = null;
    let closed = false;

    const clearTimer = () => {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
    };
    const closeToast = () => {
      if (closed) return;
      closed = true;
      threadToastVisibleTimeoutRemainingMs.delete(toastId);
      toastManager.close(toastId);
    };
    const pause = () => {
      if (startedAtMs === null) return;
      remainingMs = Math.max(0, remainingMs - (Date.now() - startedAtMs));
      startedAtMs = null;
      clearTimer();
      threadToastVisibleTimeoutRemainingMs.set(toastId, remainingMs);
    };
    const start = () => {
      if (closed || startedAtMs !== null) return;
      if (remainingMs <= 0) {
        closeToast();
        return;
      }
      startedAtMs = Date.now();
      clearTimer();
      timeoutId = window.setTimeout(() => {
        remainingMs = 0;
        startedAtMs = null;
        closeToast();
      }, remainingMs);
    };
    const syncTimer = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) start();
      else pause();
    };

    syncTimer();
    document.addEventListener("visibilitychange", syncTimer);
    window.addEventListener("focus", syncTimer);
    window.addEventListener("blur", syncTimer);

    return () => {
      document.removeEventListener("visibilitychange", syncTimer);
      window.removeEventListener("focus", syncTimer);
      window.removeEventListener("blur", syncTimer);
      pause();
      clearTimer();
    };
  }, [dismissAfterVisibleMs, toastId]);

  return null;
}

function ToastProvider({
  children,
  position = "top-right",
  filterToast,
  ...props
}: ToastProviderProps) {
  return (
    <Toast.Provider toastManager={toastManager} {...props}>
      {children}
      <Toasts position={position} filterToast={filterToast} />
    </Toast.Provider>
  );
}

interface ToastCardSlotProps {
  readonly manager: typeof toastManager | typeof anchoredToastManager;
  readonly toast: {
    readonly id: ToastId;
    readonly type?: string | undefined;
    readonly description?: unknown;
    readonly actionProps?: unknown;
    readonly data?: ThreadToastData | undefined;
  };
  readonly hideCollapsedContent?: boolean;
}

function ToastCardSlot({ manager, toast, hideCollapsedContent = false }: ToastCardSlotProps) {
  const gt = useGT();
  const toastData = toast.data;
  const Icon = toast.type ? TOAST_ICONS[toast.type as keyof typeof TOAST_ICONS] : null;
  const leadingIcon = toastData?.leadingIcon;
  const actionProps = toast.actionProps as { readonly children?: ReactNode } | undefined;
  const hasAction = hasVisibleToastAction(actionProps);
  const stackedActionLayout = hasAction && toastData?.actionLayout === "stacked-end";
  const copyErrorText =
    toast.type === "error" && typeof toast.description === "string" && !toastData?.hideCopyButton
      ? toast.description
      : null;
  const extraActions = [
    ...(toastData?.additionalActions ?? []),
    ...(toastData?.secondaryActionProps
      ? [{ id: "__secondary__", props: toastData.secondaryActionProps }]
      : []),
  ];
  const hasTrailingControls = copyErrorText !== null || hasAction || extraActions.length > 0;
  const actionVariant: ButtonVariant = toastData?.actionVariant ?? "default";
  const secondaryActionVariant: ButtonVariant = toastData?.secondaryActionVariant ?? "outline";

  return (
    <>
      <div className={toastCornerDismissClass}>
        <button
          aria-label={gt("Dismiss notification")}
          className={toastCornerOrbClass}
          data-slot="toast-close"
          onClick={() => handleToastDismissClick(manager, toast.id, toastData?.onClose)}
          type="button"
        >
          <X aria-hidden className="size-3" />
        </button>
      </div>
      <Toast.Content
        className={cn(
          "pointer-events-auto min-h-0 overflow-x-clip overflow-y-visible pl-3.5 text-sm transition-opacity data-expanded:opacity-100",
          stackedActionLayout
            ? "flex flex-col gap-2 py-2.5 pr-3.5"
            : cn(
                "flex items-center justify-between gap-1.5 py-3",
                hasTrailingControls ? "pr-6" : "pr-3.5",
              ),
          hideCollapsedContent &&
            "not-data-expanded:pointer-events-none not-data-expanded:opacity-0",
        )}
      >
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-col gap-0.5",
            stackedActionLayout ? "pr-5" : "flex-1",
          )}
        >
          <div
            className={cn(
              "flex min-w-0 gap-2",
              !stackedActionLayout && !hasTrailingControls && "pr-6",
            )}
          >
            {leadingIcon ? (
              <div
                className="flex h-lh w-4 shrink-0 items-center justify-center"
                data-slot="toast-icon"
              >
                {leadingIcon}
              </div>
            ) : Icon ? (
              <div
                className="[&>svg]:h-lh [&>svg]:w-4 [&_svg]:pointer-events-none [&_svg]:shrink-0"
                data-slot="toast-icon"
              >
                <Icon className="in-data-[type=error]:text-(color:--ex-error) in-data-[type=info]:text-(color:--ex-accent) in-data-[type=success]:text-(color:--ex-diff-add) in-data-[type=warning]:text-(color:--ex-warning) in-data-[type=loading]:opacity-80" />
              </div>
            ) : null}
            <Toast.Title
              className="min-w-0 wrap-break-word font-medium text-(color:--ex-text)"
              data-slot="toast-title"
            />
          </div>
          <ToastDescriptionAndExpandable
            toastData={toastData}
            toastDescription={toast.description}
            toastType={toast.type}
          />
        </div>
        {hasTrailingControls ? (
          <div
            className={cn(
              "flex items-center gap-1.5",
              stackedActionLayout ? "w-full justify-end" : "shrink-0",
            )}
          >
            {copyErrorText !== null ? <CopyErrorButton text={copyErrorText} /> : null}
            {extraActions.map(({ id, props: { className, ...props } }) => (
              <button
                {...props}
                className={cn(
                  buttonVariants({ size: "xs", variant: secondaryActionVariant }),
                  className,
                )}
                data-slot="button"
                key={id}
                type="button"
              />
            ))}
            {hasAction ? (
              <Toast.Action
                className={cn(buttonVariants({ size: "xs", variant: actionVariant }), "shrink-0")}
                data-slot="toast-action"
              >
                {actionProps?.children}
              </Toast.Action>
            ) : null}
          </div>
        ) : null}
      </Toast.Content>
    </>
  );
}

function Toasts({
  position,
  filterToast,
}: {
  position: ToastPosition;
  filterToast: ((data: ThreadToastData | undefined) => boolean) | undefined;
}) {
  const { toasts } = Toast.useToastManager<ThreadToastData>();
  const gt = useGT();
  const isTop = position.startsWith("top");
  const visibleToasts = filterToast ? toasts.filter((toast) => filterToast(toast.data)) : toasts;
  const visibleToastLayout = buildVisibleToastLayout(visibleToasts);
  const clearWorkspaceHeader =
    position === "top-right" && visibleToasts.some((toast) => toast.data?.avoidWorkspaceHeader);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- prunes the module-level remaining-time map of dropped toasts
  useEffect(() => {
    const activeToastIds = new Set(toasts.map((toast) => toast.id));
    for (const toastId of threadToastVisibleTimeoutRemainingMs.keys()) {
      if (!activeToastIds.has(toastId)) {
        threadToastVisibleTimeoutRemainingMs.delete(toastId);
      }
    }
  }, [toasts]);

  return (
    <Toast.Portal data-slot="toast-portal">
      <Toast.Viewport
        aria-label={gt("Notifications", { $context: "screen reader name of the toast area" })}
        className={cn(
          "fixed z-50 mx-auto flex w-88 max-w-full",
          "data-[position*=bottom]:bottom-4",
          isTop &&
            (clearWorkspaceHeader
              ? [
                  "top-[max(7.5rem,calc(var(--native-titlebar-height,0px)+5.125rem),calc(var(--macos-titlebar-min-height,0px)+5.125rem))]",
                  "[#root:has([data-ex-sheet-panel])~[data-slot=toast-portal]_&]:top-[max(3rem,calc(var(--native-titlebar-height,0px)+0.5rem),calc(var(--macos-titlebar-min-height,0px)+0.5rem))]",
                ]
              : "top-4"),
          "data-[position*=left]:left-4 data-[position*=right]:right-4",
          "data-[position*=center]:left-1/2 data-[position*=center]:-translate-x-1/2",
        )}
        data-position={position}
        data-slot="toast-viewport"
        style={
          { "--toast-frontmost-height": `${visibleToastLayout.frontmostHeight}px` } as CSSProperties
        }
      >
        {visibleToastLayout.items.map(({ toast, visibleIndex, offsetY }) => {
          const hideCollapsedContent = shouldHideCollapsedToastContent(
            visibleIndex,
            visibleToastLayout.items.length,
          );
          return (
            <Toast.Root
              className={cn(
                "absolute w-full overflow-visible select-none rounded-(--ex-radius-row) border text-(color:--ex-text)",
                "data-[position*=right]:right-0 data-[position*=right]:left-auto data-[position*=left]:right-auto data-[position*=left]:left-0 data-[position*=center]:right-0 data-[position*=center]:left-0",
                "data-[position*=top]:top-0 data-[position*=top]:bottom-auto data-[position*=top]:origin-top data-[position*=bottom]:top-auto data-[position*=bottom]:bottom-0 data-[position*=bottom]:origin-bottom",
                visibleIndex > 0
                  ? "not-data-expanded:h-(--toast-frontmost-height) data-expanded:h-auto"
                  : "h-auto",
              )}
              data-position={position}
              data-slot="toast-root"
              key={toast.id}
              style={
                {
                  "--toast-index": visibleIndex,
                  "--toast-offset-y": `${offsetY}px`,
                  zIndex: 999 - visibleIndex,
                } as CSSProperties
              }
              swipeDirection={
                position.includes("center")
                  ? [isTop ? "up" : "down"]
                  : position.includes("left")
                    ? ["left", isTop ? "up" : "down"]
                    : ["right", isTop ? "up" : "down"]
              }
              toast={toast}
            >
              <ThreadToastVisibleAutoDismiss
                dismissAfterVisibleMs={toast.data?.dismissAfterVisibleMs}
                toastId={toast.id}
              />
              <ToastCardSlot
                manager={toastManager}
                toast={toast}
                hideCollapsedContent={hideCollapsedContent}
              />
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

function AnchoredToastProvider({
  children,
  filterToast,
  ...props
}: Toast.Provider.Props & {
  filterToast?: (data: ThreadToastData | undefined) => boolean;
}) {
  return (
    <Toast.Provider toastManager={anchoredToastManager} {...props}>
      {children}
      <AnchoredToasts filterToast={filterToast} />
    </Toast.Provider>
  );
}

function AnchoredToasts({
  filterToast,
}: {
  filterToast: ((data: ThreadToastData | undefined) => boolean) | undefined;
}) {
  const { toasts } = Toast.useToastManager<ThreadToastData>();
  const visibleToasts = filterToast ? toasts.filter((toast) => filterToast(toast.data)) : toasts;

  return (
    <Toast.Portal data-slot="toast-portal-anchored">
      <Toast.Viewport
        aria-label={undefined}
        className="outline-none"
        data-slot="toast-viewport-anchored"
        role={undefined}
      >
        {visibleToasts.map((toast) => {
          const tooltipStyle = toast.data?.tooltipStyle ?? false;
          const positionerProps = toast.positionerProps;
          if (!positionerProps?.anchor) return null;

          return (
            <Toast.Positioner
              className="z-50 max-w-64"
              data-slot="toast-positioner"
              key={toast.id}
              sideOffset={positionerProps.sideOffset ?? 4}
              toast={toast}
            >
              <Toast.Root
                className={cn(
                  "relative overflow-visible border text-balance text-(color:--ex-text) text-xs",
                  tooltipStyle ? "rounded-(--ex-radius-control)" : "rounded-(--ex-radius-row)",
                )}
                data-slot="toast-popup"
                toast={toast}
              >
                {tooltipStyle ? (
                  <Toast.Content className="pointer-events-auto px-2 py-1">
                    <Toast.Title data-slot="toast-title" />
                  </Toast.Content>
                ) : (
                  <ToastCardSlot manager={anchoredToastManager} toast={toast} />
                )}
              </Toast.Root>
            </Toast.Positioner>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

export {
  ToastProvider,
  type ToastProviderProps,
  type ToastPosition,
  toastManager,
  AnchoredToastProvider,
  anchoredToastManager,
};
