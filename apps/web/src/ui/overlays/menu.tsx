import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type * as React from "react";

import { cn } from "../cn";
import { CaretRight, Check, MagnifyingGlass } from "../icons";
import { Spinner } from "../layout/spinner";
import { buttonVariants } from "../primitives/button";
import { Input, type InputProps } from "../primitives/input";
import { renderClosingPositioner } from "./popover";

const Menu = MenuPrimitive.Root;
// Native buttons preserve the existing control layout inside composite menus.
export function MenuButton(props: MenuPrimitive.Item.Props) {
  return <MenuPrimitive.Item nativeButton render={<button type="button" />} {...props} />;
}

export function MenuRadioButton(props: MenuPrimitive.RadioItem.Props) {
  return <MenuPrimitive.RadioItem nativeButton render={<button type="button" />} {...props} />;
}

export function MenuSubButton(props: MenuPrimitive.SubmenuTrigger.Props) {
  return <MenuPrimitive.SubmenuTrigger nativeButton render={<button type="button" />} {...props} />;
}

const MENU_ACTION_TYPE = "text-(length:--ex-text-ui) leading-(--ex-leading-ui)";

function MenuTrigger({ className, children, ...props }: MenuPrimitive.Trigger.Props) {
  return (
    <MenuPrimitive.Trigger className={className} data-slot="menu-trigger" {...props}>
      {children}
    </MenuPrimitive.Trigger>
  );
}

function MenuPopup({
  children,
  className,
  sideOffset = 4,
  align = "center",
  alignOffset,
  side = "bottom",
  collisionAvoidance,
  anchor,
  keepMounted = false,
  width = "default",
  padding = "default",
  ...props
}: MenuPrimitive.Popup.Props & {
  align?: MenuPrimitive.Positioner.Props["align"];
  sideOffset?: MenuPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: MenuPrimitive.Positioner.Props["alignOffset"];
  side?: MenuPrimitive.Positioner.Props["side"];
  collisionAvoidance?: MenuPrimitive.Positioner.Props["collisionAvoidance"];
  anchor?: MenuPrimitive.Positioner.Props["anchor"];
  keepMounted?: boolean;
  width?: "default" | "content";
  padding?: "default" | "none";
}) {
  return (
    <MenuPrimitive.Portal keepMounted={keepMounted}>
      <MenuPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionAvoidance={collisionAvoidance}
        data-slot="menu-positioner"
        render={renderClosingPositioner}
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          {...props}
          className={cn(
            "relative flex origin-(--transform-origin) rounded-(--ex-radius-row) border text-(color:--ex-text) outline-none focus:outline-none",
            width === "content" ? "w-max min-w-0" : "min-w-40 max-w-80",
            className,
          )}
          data-slot="menu-popup"
        >
          {padding === "none" ? (
            children
          ) : (
            <div className="max-h-(--available-height) w-full overflow-y-auto p-1">{children}</div>
          )}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

function MenuSearchInput({
  busy = false,
  onKeyDown,
  ...props
}: Omit<InputProps, "className" | "size" | "unstyled" | "nativeInput"> & { busy?: boolean }) {
  return (
    <label className="block min-w-0 shrink-0 cursor-text px-2 pt-1.5 pb-1">
      <div className="relative -translate-y-px border-b border-(--ex-border) pb-1.5 transition-colors focus-within:border-(--ex-focus-ring)">
        {busy ? (
          <Spinner
            aria-hidden="true"
            size="md"
            tone="muted"
            className="pointer-events-none absolute top-1.5 left-0"
          />
        ) : (
          <MagnifyingGlass
            aria-hidden="true"
            tone="muted"
            className="pointer-events-none absolute top-1.5 left-0 size-4 shrink-0"
          />
        )}
        <Input
          {...props}
          size="menu-search"
          unstyled
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "Escape") event.stopPropagation();
            onKeyDown?.(event);
          }}
        />
      </div>
    </label>
  );
}

function MenuGroup(props: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="menu-group" {...props} />;
}

function MenuItem({
  className,
  inset,
  density = "default",
  variant = "default",
  ...props
}: MenuPrimitive.Item.Props & {
  inset?: boolean;
  density?: "default" | "touch" | "two-line";
  variant?: "default" | "destructive" | "ghost";
}) {
  return (
    <MenuPrimitive.Item
      className={cn(
        MENU_ACTION_TYPE,
        "[&>svg]:-mx-0.5 flex min-h-8 cursor-pointer select-none items-center gap-2 rounded-(--ex-radius-control) px-2 py-1 text-(color:--ex-text) outline-none data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-highlighted:bg-(--ex-hover-fill) data-inset:ps-8 data-[variant=destructive]:text-(color:--ex-error) data-disabled:opacity-64 sm:min-h-7 [&>svg:not([class*='opacity-'])]:opacity-80 [&>svg:not([class*='size-'])]:size-4 [&>svg:not([class*='text-'])]:text-(color:--ex-text-muted) data-[variant=destructive]:[&>svg:not([class*='text-'])]:text-current [&>svg]:pointer-events-none [&>svg]:shrink-0",
        variant === "ghost" &&
          buttonVariants({
            variant: "ghost",
            size: "compact",
            className: "h-auto min-h-7 w-full",
          }),
        density === "touch" && "min-h-10 sm:min-h-10",
        density === "two-line" && "py-1.5",
        className,
      )}
      data-density={density}
      data-inset={inset}
      data-slot="menu-item"
      data-variant={variant}
      {...props}
    />
  );
}

function MenuItemLabel({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span data-slot="menu-item-label" className={cn("min-w-0 truncate", className)} {...props} />
  );
}

function MenuCheckboxItem({
  className,
  children,
  checked,
  variant = "default",
  ...props
}: MenuPrimitive.CheckboxItem.Props & {
  variant?: "default" | "icon" | "switch";
}) {
  return (
    <MenuPrimitive.CheckboxItem
      checked={checked}
      className={cn(
        MENU_ACTION_TYPE,
        "grid min-h-8 cursor-pointer items-center gap-2 rounded-(--ex-radius-control) py-1 ps-2 text-(color:--ex-text) outline-none data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-highlighted:bg-(--ex-hover-fill) data-disabled:opacity-64 sm:min-h-7 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        variant === "switch" ? "grid-cols-2 gap-4 pe-1.5" : "grid-cols-2 pe-4",
        className,
      )}
      data-slot="menu-checkbox-item"
      {...props}
    >
      {variant === "switch" ? (
        <>
          <span className="col-start-1">{children}</span>
          <MenuPrimitive.CheckboxItemIndicator
            className="inline-flex h-4 w-7 shrink-0 items-center justify-self-end rounded-full border border-(--ex-border) p-0.5 transition-colors data-checked:border-(--ex-action-bg) data-checked:bg-(--ex-action-bg) data-unchecked:bg-(--ex-surface-subtle)"
            keepMounted
          >
            <span className="pointer-events-none block size-3 rounded-full bg-(--ex-surface) transition-transform in-data-checked:translate-x-2.5 in-data-checked:bg-(--ex-action-fg)" />
          </MenuPrimitive.CheckboxItemIndicator>
        </>
      ) : (
        <>
          <MenuPrimitive.CheckboxItemIndicator className="col-start-1 w-4">
            <Check aria-hidden className="size-3.5" />
          </MenuPrimitive.CheckboxItemIndicator>
          <span className="col-start-2">{children}</span>
        </>
      )}
    </MenuPrimitive.CheckboxItem>
  );
}

function MenuRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="menu-radio-group" {...props} />;
}

function MenuRadioItem({
  className,
  children,
  hideIndicator: _hideIndicator = false,
  ...props
}: MenuPrimitive.RadioItem.Props & {
  hideIndicator?: boolean;
}) {
  return (
    <MenuPrimitive.RadioItem
      className={cn(
        MENU_ACTION_TYPE,
        "[&_svg]:-mx-0.5 flex min-h-8 cursor-pointer items-center rounded-(--ex-radius-control) px-2 py-1 text-(color:--ex-text) outline-none data-checked:bg-(--ex-selected-fill) data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-highlighted:bg-(--ex-hover-fill) data-disabled:opacity-64 sm:min-h-7 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      data-slot="menu-radio-item"
      {...props}
    >
      <span className="min-w-0 flex-1">{children}</span>
    </MenuPrimitive.RadioItem>
  );
}

function MenuRadioItemIndicator({
  className,
  children,
  ...props
}: MenuPrimitive.RadioItemIndicator.Props) {
  return (
    <MenuPrimitive.RadioItemIndicator
      aria-hidden
      className={cn("flex shrink-0", className)}
      data-slot="menu-radio-item-indicator"
      {...props}
    >
      {children ?? <Check aria-hidden className="size-3.5" />}
    </MenuPrimitive.RadioItemIndicator>
  );
}

function MenuGroupLabel({
  className,
  inset,
  ...props
}: MenuPrimitive.GroupLabel.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.GroupLabel
      className={cn(
        "px-2 py-1.5 font-medium text-(color:--ex-text-muted) text-xs data-inset:ps-8",
        className,
      )}
      data-inset={inset}
      data-slot="menu-label"
      {...props}
    />
  );
}

function MenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      className={cn("mx-2 my-1 h-px bg-(--ex-border)", className)}
      data-slot="menu-separator"
      {...props}
    />
  );
}

function MenuShortcut({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn(
        "ms-auto font-medium font-sans text-(color:--ex-text-muted) text-xs tracking-widest",
        className,
      )}
      data-slot="menu-shortcut"
      {...props}
    />
  );
}

function MenuItemDetail({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn("ms-auto shrink-0 ps-4 text-(color:--ex-text-muted) tabular-nums", className)}
      data-slot="menu-item-detail"
      {...props}
    />
  );
}

function MenuSub(props: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="menu-sub" {...props} />;
}

function MenuSubTrigger({
  className,
  inset,
  density = "default",
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean;
  density?: "default" | "touch";
}) {
  return (
    <MenuPrimitive.SubmenuTrigger
      className={cn(
        MENU_ACTION_TYPE,
        "flex min-h-8 cursor-pointer items-center gap-2 rounded-(--ex-radius-control) px-2 py-1 text-(color:--ex-text) outline-none data-disabled:cursor-not-allowed data-disabled:pointer-events-none data-highlighted:bg-(--ex-hover-fill) data-popup-open:bg-(--ex-hover-fill) data-inset:ps-8 data-disabled:opacity-64 sm:min-h-7 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-(color:--ex-text-muted) [&_svg]:pointer-events-none [&>svg]:shrink-0",
        density === "touch" && "min-h-10 sm:min-h-10",
        className,
      )}
      data-density={density}
      data-inset={inset}
      data-slot="menu-sub-trigger"
      {...props}
    >
      {children}
      <CaretRight aria-hidden emphasis="secondary" className="-me-0.5 ms-auto" />
    </MenuPrimitive.SubmenuTrigger>
  );
}

function MenuSubPopup({
  className,
  sideOffset = 0,
  alignOffset,
  align = "start",
  ...props
}: MenuPrimitive.Popup.Props & {
  align?: MenuPrimitive.Positioner.Props["align"];
  sideOffset?: MenuPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: MenuPrimitive.Positioner.Props["alignOffset"];
}) {
  const defaultAlignOffset = align !== "center" ? -5 : undefined;

  return (
    <MenuPopup
      align={align}
      alignOffset={alignOffset ?? defaultAlignOffset}
      className={className}
      side="inline-end"
      sideOffset={sideOffset}
      {...props}
    />
  );
}

export {
  Menu,
  Menu as DropdownMenu,
  MenuTrigger,
  MenuTrigger as DropdownMenuTrigger,
  MenuPopup,
  MenuPopup as DropdownMenuContent,
  MenuSearchInput,
  MenuGroup,
  MenuGroup as DropdownMenuGroup,
  MenuItem,
  MenuItemLabel,
  MenuItem as DropdownMenuItem,
  MenuCheckboxItem,
  MenuCheckboxItem as DropdownMenuCheckboxItem,
  MenuRadioGroup,
  MenuRadioGroup as DropdownMenuRadioGroup,
  MenuRadioItem,
  MenuRadioItem as DropdownMenuRadioItem,
  MenuRadioItemIndicator,
  MenuGroupLabel,
  MenuGroupLabel as DropdownMenuLabel,
  MenuSeparator,
  MenuSeparator as DropdownMenuSeparator,
  MenuItemDetail,
  MenuShortcut,
  MenuShortcut as DropdownMenuShortcut,
  MenuSub,
  MenuSub as DropdownMenuSub,
  MenuSubTrigger,
  MenuSubTrigger as DropdownMenuSubTrigger,
  MenuSubPopup,
  MenuSubPopup as DropdownMenuSubContent,
};
