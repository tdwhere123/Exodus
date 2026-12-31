import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useRender } from "@base-ui/react/use-render";
import { useGT } from "gt-react";
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  type ReactNode,
  use,
  useRef,
  useState,
} from "react";

import { cn } from "../cn";
import { X } from "../icons";
import { ScrollArea } from "../layout/scroll-area";
import { Button, type ButtonVariant } from "../primitives/button";

export const DIALOG_BACKDROP_CLASS =
  "fixed inset-0 z-50 data-ending-style:opacity-0 data-starting-style:opacity-0";
export const DIALOG_MEDIA_BACKDROP_CLASS = DIALOG_BACKDROP_CLASS;
export const DIALOG_POPUP_CLASS =
  "relative flex min-h-0 w-full min-w-0 flex-col overflow-hidden rounded-2xl border outline-none will-change-transform";
export const DIALOG_MEDIA_POPUP_CLASS =
  "relative flex min-h-0 max-h-screen w-auto max-w-full flex-col overflow-visible rounded-none border border-transparent bg-transparent p-0 shadow-none outline-none";
export const DIALOG_MOBILE_SHEET_CLASS =
  "max-sm:max-w-none max-sm:rounded-none max-sm:border-x-0 max-sm:border-t max-sm:border-b-0 max-sm:data-ending-style:translate-y-4 max-sm:data-starting-style:translate-y-4";

interface WindowControlsOverlayLike {
  readonly visible?: boolean;
  readonly getTitlebarAreaRect?: () => DOMRect;
}

export function getOverlayTitlebarInset(): number {
  if (typeof navigator === "undefined") return 0;
  const wco = (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike })
    .windowControlsOverlay;
  if (!wco?.visible || typeof wco.getTitlebarAreaRect !== "function") return 0;
  const rect = wco.getTitlebarAreaRect();
  return Number.isFinite(rect.height) && rect.height > 0 ? Math.round(rect.height) : 0;
}

const ControlledOpenContext = createContext<boolean | undefined>(undefined);

function RetainedWhileClosed({ open, children }: { open: boolean; children: ReactNode }) {
  const controlledOpen = use(ControlledOpenContext);
  const isOpen = open && controlledOpen !== false;
  const [retained, setRetained] = useState(children);
  if (isOpen && retained !== children) {
    setRetained(children);
  }
  return isOpen ? children : retained;
}

function renderRetainedPopup(props: ComponentProps<"div">, state: { open: boolean }) {
  return (
    <div {...props}>
      <RetainedWhileClosed open={state.open}>{props.children}</RetainedWhileClosed>
    </div>
  );
}

function Dialog<Payload>(props: DialogPrimitive.Root.Props<Payload>) {
  return (
    <ControlledOpenContext value={props.open}>
      <DialogPrimitive.Root {...props} />
    </ControlledOpenContext>
  );
}

function useDialogActionInitialFocus() {
  const popupRef = useRef<HTMLDivElement>(null);
  const initialFocus = (openType: string) => {
    if (openType === "touch") return popupRef.current;
    return (
      popupRef.current?.querySelector<HTMLElement>(
        '[data-slot="dialog-action"]:not(:disabled):not([aria-disabled="true"])',
      ) ?? true
    );
  };
  return { popupRef, initialFocus };
}

const DialogPortal = DialogPrimitive.Portal;
const DialogPortalPopup = DialogPrimitive.Popup;

function DialogTrigger(props: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(props: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogBackdrop({
  className,
  variant = "default",
  ...props
}: DialogPrimitive.Backdrop.Props & { variant?: "default" | "media" }) {
  return (
    <DialogPrimitive.Backdrop
      forceRender
      className={cn(
        variant === "media" ? DIALOG_MEDIA_BACKDROP_CLASS : DIALOG_BACKDROP_CLASS,
        className,
      )}
      data-slot="dialog-backdrop"
      data-variant={variant}
      {...props}
    />
  );
}

function DialogViewport({
  className,
  bottomStickOnMobile = false,
  variant = "default",
  ...props
}: DialogPrimitive.Viewport.Props & {
  bottomStickOnMobile?: boolean;
  variant?: "default" | "media";
}) {
  return (
    <DialogPrimitive.Viewport
      className={cn(
        "fixed inset-0 z-50 grid grid-rows-[1fr_auto_1fr] justify-items-center p-4",
        bottomStickOnMobile && "max-sm:grid-rows-[1fr_auto] max-sm:p-0 max-sm:pt-12",
        variant === "media" && "grid-rows-1 place-items-center px-4 pb-6",
        className,
      )}
      data-slot="dialog-viewport"
      {...props}
    />
  );
}

function DialogPopup({
  className,
  children,
  showCloseButton = true,
  bottomStickOnMobile = true,
  variant = "default",
  mediaControlsPlacement = "outside",
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  bottomStickOnMobile?: boolean;
  variant?: "default" | "media";
  mediaControlsPlacement?: "inside" | "outside";
}) {
  const gt = useGT();
  const { popupRef, initialFocus } = useDialogActionInitialFocus();
  const popup = useRender({
    ref: popupRef,
    render: (
      <DialogPrimitive.Popup
        className={cn(
          variant === "media" ? DIALOG_MEDIA_POPUP_CLASS : DIALOG_POPUP_CLASS,
          "row-start-2 text-(color:--ex-text)",
          variant === "default" && "max-h-full max-w-lg",
          bottomStickOnMobile && DIALOG_MOBILE_SHEET_CLASS,
          className,
        )}
        data-slot="dialog-popup"
        data-variant={variant}
        initialFocus={initialFocus}
        render={renderRetainedPopup}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            aria-label={gt("Close", { $context: "button, closes the dialog" })}
            className="absolute end-2 top-2"
            render={<Button size="icon" variant="ghost" />}
          >
            <X aria-hidden />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    ),
  });
  const titlebarInset = variant === "media" ? getOverlayTitlebarInset() : 0;
  const mediaStyle =
    variant === "media"
      ? ({
          paddingTop:
            mediaControlsPlacement === "inside"
              ? `min(calc(${titlebarInset}px + 1.5rem), 50dvh)`
              : `${titlebarInset + 24}px`,
          zIndex: 60,
        } satisfies CSSProperties)
      : undefined;

  return (
    <DialogPortal>
      <DialogBackdrop style={variant === "media" ? { zIndex: 60 } : undefined} variant={variant} />
      <DialogViewport
        bottomStickOnMobile={bottomStickOnMobile}
        variant={variant}
        style={mediaStyle}
      >
        {popup}
      </DialogViewport>
    </DialogPortal>
  );
}

type DialogActionProps = Omit<React.ComponentProps<typeof Button>, "variant"> & {
  variant?: Exclude<ButtonVariant, `${string}destructive${string}`>;
};

function DialogAction(props: DialogActionProps) {
  return <Button data-slot="dialog-action" {...props} />;
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 p-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-panel])]:pb-3 max-sm:pb-4",
        className,
      )}
      data-slot="dialog-header"
      {...props}
    />
  );
}

function DialogFooter({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & {
  variant?: "default" | "bare";
}) {
  return (
    <div
      className={cn(
        "flex flex-col-reverse gap-2 px-6 sm:flex-row sm:justify-end",
        variant === "default" && "py-4",
        variant === "bare" && "py-4",
        className,
      )}
      data-slot="dialog-footer"
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      className={cn(
        "wrap-anywhere font-semibold text-xl leading-snug text-(color:--ex-text)",
        className,
      )}
      data-slot="dialog-title"
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      className={cn("text-(color:--ex-text-muted) text-sm", className)}
      data-slot="dialog-description"
      {...props}
    />
  );
}

function DialogPanel({
  className,
  scrollFade = true,
  ...props
}: React.ComponentProps<"div"> & { scrollFade?: boolean }) {
  return (
    <ScrollArea scrollFade={scrollFade}>
      <div
        className={cn(
          "space-y-4 p-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-header])]:pt-1 in-[[data-slot=dialog-popup]:has([data-slot=dialog-footer]:not(.border-t))]:pb-1",
          className,
        )}
        data-slot="dialog-panel"
        {...props}
      />
    </ScrollArea>
  );
}

export {
  ControlledOpenContext,
  renderRetainedPopup,
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogPortalPopup,
  DialogClose,
  DialogAction,
  useDialogActionInitialFocus,
  DialogBackdrop,
  DialogBackdrop as DialogOverlay,
  DialogPopup,
  DialogPopup as DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogViewport,
};
