import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { Dialog as CommandDialogPrimitive } from "@base-ui/react/dialog";
import { useRef } from "react";
import type * as React from "react";

import { cn } from "../cn";
import { MagnifyingGlass } from "../icons";
import { ScrollArea } from "../layout/scroll-area";
import { Button } from "../primitives/button";
import { Input } from "../primitives/input";
import { DIALOG_BACKDROP_CLASS, DIALOG_POPUP_CLASS, getOverlayTitlebarInset } from "./dialog";

const CommandDialog = CommandDialogPrimitive.Root;
const CommandDialogPortal = CommandDialogPrimitive.Portal;

function CommandDialogTrigger(props: CommandDialogPrimitive.Trigger.Props) {
  return <CommandDialogPrimitive.Trigger data-slot="command-dialog-trigger" {...props} />;
}

function CommandDialogBackdrop({ className, ...props }: CommandDialogPrimitive.Backdrop.Props) {
  return (
    <CommandDialogPrimitive.Backdrop
      className={cn(DIALOG_BACKDROP_CLASS, "data-ending-style:pointer-events-none", className)}
      data-slot="command-dialog-backdrop"
      {...props}
    />
  );
}

function CommandDialogViewport({
  className,
  style,
  ...props
}: CommandDialogPrimitive.Viewport.Props) {
  const titlebarInset = getOverlayTitlebarInset();
  const topOffset = Math.max(24, titlebarInset + 8);
  return (
    <CommandDialogPrimitive.Viewport
      className={cn(
        "pointer-events-none fixed inset-0 z-50 flex flex-col items-center px-4 py-8",
        className,
      )}
      data-slot="command-dialog-viewport"
      style={{ paddingTop: `max(10vh, ${topOffset}px)`, ...style }}
      {...props}
    />
  );
}

function CommandDialogPopup({
  className,
  children,
  onBackdropPointerDown,
  ...props
}: CommandDialogPrimitive.Popup.Props & {
  onBackdropPointerDown?: React.PointerEventHandler<HTMLDivElement>;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <CommandDialogPortal>
      <CommandDialogBackdrop onPointerDown={onBackdropPointerDown} />
      <CommandDialogViewport>
        <CommandDialogPrimitive.Popup
          initialFocus={() => popupRef.current?.querySelector("input") ?? true}
          ref={popupRef}
          className={cn(
            DIALOG_POPUP_CLASS,
            "pointer-events-auto max-h-105 max-w-xl text-(color:--ex-text) data-ending-style:pointer-events-none",
            className,
          )}
          data-slot="command-dialog-popup"
          {...props}
        >
          {children}
        </CommandDialogPrimitive.Popup>
      </CommandDialogViewport>
    </CommandDialogPortal>
  );
}

function Command({
  autoHighlight = "always",
  keepHighlight = true,
  ...props
}: React.ComponentProps<typeof AutocompletePrimitive.Root>) {
  return (
    <AutocompletePrimitive.Root
      autoHighlight={autoHighlight}
      inline
      keepHighlight={keepHighlight}
      open
      {...props}
    />
  );
}

function CommandInput({
  className,
  placeholder,
  ...props
}: Omit<AutocompletePrimitive.Input.Props, "size"> & {
  placeholder?: string;
}) {
  return (
    <div className="relative flex items-center border-b border-(--ex-border) px-3 py-1.5 text-(color:--ex-text)">
      <MagnifyingGlass
        aria-hidden="true"
        className="pointer-events-none size-4 shrink-0 text-(color:--ex-text-muted)"
      />
      <AutocompletePrimitive.Input
        autoFocus
        className={cn("w-full bg-transparent", className)}
        data-slot="command-input"
        placeholder={placeholder}
        render={<Input nativeInput size="lg" unstyled />}
        {...props}
      />
    </div>
  );
}

function CommandList({ className, ...props }: AutocompletePrimitive.List.Props) {
  return (
    <ScrollArea className="flex flex-col" scrollbarGutter scrollFade>
      <AutocompletePrimitive.List
        className={cn("not-empty:scroll-py-2 not-empty:p-2", className)}
        data-slot="command-list"
        {...props}
      />
    </ScrollArea>
  );
}

function CommandListVirtualized({ className, ...props }: AutocompletePrimitive.List.Props) {
  return (
    <AutocompletePrimitive.List
      className={cn("flex max-h-[inherit] size-full min-h-0 flex-col", className)}
      data-slot="command-list"
      {...props}
    />
  );
}

function CommandListHeading({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("px-2 py-1.5 font-medium text-(color:--ex-text-muted) text-xs", className)}
      data-slot="command-group-label"
      role="presentation"
      {...props}
    />
  );
}

function CommandEmpty({ className, ...props }: AutocompletePrimitive.Empty.Props) {
  return (
    <AutocompletePrimitive.Empty
      className={cn("not-empty:p-4 text-center text-(color:--ex-text-muted) text-sm", className)}
      data-slot="command-empty"
      {...props}
    />
  );
}

function CommandPanel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "relative min-h-0 overflow-hidden rounded-t-xl not-has-[+[data-slot=command-footer]]:rounded-b-2xl bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

function CommandGroup({ className, ...props }: AutocompletePrimitive.Group.Props) {
  return (
    <AutocompletePrimitive.Group
      className={cn("[[role=group]+&]:mt-1.5", className)}
      data-slot="command-group"
      {...props}
    />
  );
}

function CommandGroupLabel({ className, ...props }: AutocompletePrimitive.GroupLabel.Props) {
  return (
    <AutocompletePrimitive.GroupLabel
      className={cn("px-2 py-1.5 font-medium text-(color:--ex-text-muted) text-xs", className)}
      data-slot="command-group-label"
      {...props}
    />
  );
}

function CommandCollection({ ...props }: AutocompletePrimitive.Collection.Props) {
  return <AutocompletePrimitive.Collection data-slot="command-collection" {...props} />;
}

function CommandItem({
  className,
  active,
  ...props
}: AutocompletePrimitive.Item.Props & { active?: boolean }) {
  return (
    <AutocompletePrimitive.Item
      className={cn(
        "flex min-h-8 cursor-default select-none items-center gap-2 rounded-(--ex-radius-control) px-2 py-1.5 text-base text-(color:--ex-text) outline-none hover:bg-(--ex-hover-fill) data-selected:bg-(--ex-selected-fill) data-highlighted:bg-(--ex-hover-fill-strong) data-disabled:pointer-events-none data-disabled:opacity-64 sm:min-h-7 sm:text-sm [&_svg:not([class*='text-'])]:text-(color:--ex-text-muted)",
        active !== undefined &&
          "cursor-pointer data-highlighted:bg-transparent data-selected:bg-transparent",
        active && "bg-(--ex-hover-fill-strong)!",
        className,
      )}
      data-active={active || undefined}
      data-slot="command-item"
      {...props}
    />
  );
}

function CommandShortcut({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn(
        "ms-auto font-medium font-sans text-(color:--ex-text-muted) text-xs tracking-widest",
        className,
      )}
      data-slot="command-shortcut"
      {...props}
    />
  );
}

function CommandFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "relative flex items-center justify-between gap-2 rounded-b-2xl border-t border-(--ex-border) bg-(--ex-surface-subtle)/60 px-3 py-2.5 font-medium text-sm text-(color:--ex-text-muted)",
        className,
      )}
      data-slot="command-footer"
      {...props}
    />
  );
}

function CommandFooterAction({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "variant">) {
  return (
    <Button
      {...props}
      variant="ghost-muted"
      size="xs"
      className={cn("h-auto px-2 text-xs hover:bg-transparent", className)}
    />
  );
}

export {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandDialogTrigger,
  CommandEmpty,
  CommandFooter,
  CommandFooterAction,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandListHeading,
  CommandListVirtualized,
  CommandPanel,
  CommandShortcut,
};
