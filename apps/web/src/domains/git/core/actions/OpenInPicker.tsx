function getOpenInIconClass(kind: OpenInOption["kind"]) {
  return cn(kind === "brand" ? "text-(--ex-text) opacity-100" : "text-(--ex-text-muted)");
}

import type { EditorId } from "@exodus/contracts/workspace";
import type { ComponentProps, ComponentType } from "react";
import { useRef } from "react";
import { T, useGT, Var } from "gt-react";
import { CaretDown as ChevronDownIcon } from "~/ui/icons";
import { ArrowSquareOut as SquareArrowOutUpRightIcon } from "@phosphor-icons/react";
import type { Icon } from "~/ui/icons";
import type { RemoteOpenMode } from "~/remoteOpen";
import { announce } from "~/lib/announce";
import { cn } from "~/ui/cn";
import { Button } from "~/ui/primitives/button";
import { Separator } from "~/ui/layout/separator";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuShortcut,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import { OPEN_FAVORITE_EDITOR_ATTRIBUTE } from "./OpenInPicker.logic";

export type OpenInOption = {
  label: string;
  Icon: ComponentType<ComponentProps<Icon>>;
  value: EditorId;
  kind: "brand" | "generic";
};

type ControlProps = ComponentProps<typeof Button> & {
  panel: boolean;
  part: "primary" | "secondary";
};

function PickerControl({ panel, part, className, ...props }: ControlProps) {
  return (
    <Button
      {...props}
      className={cn(
        className,
        panel && (part === "primary" ? "min-w-0 flex-1 justify-start" : "w-8 shrink-0"),
      )}
    />
  );
}

export function OpenInPicker({
  options,
  preferredEditor,
  onSelectPreferred,
  onOpenEditor,
  hasPath,
  canOpenEditor,
  isHostEditorDenied,
  menuOpen,
  onMenuChange: setMenuOpen,
  remoteMode,
  remoteHintSeen,
  environmentLabel,
  openFavoriteEditorShortcutLabel,
  presentation = "toolbar",
  compact = false,
  enableShortcut = true,
  displayMode = "toolbar",
  Control = PickerControl,
}: {
  options: ReadonlyArray<OpenInOption>;
  preferredEditor: EditorId | null;
  onSelectPreferred: (id: EditorId) => void;
  onOpenEditor: (id: EditorId | null) => Promise<boolean>;
  hasPath: boolean;
  canOpenEditor: boolean;
  isHostEditorDenied: boolean;
  menuOpen: boolean;
  onMenuChange: (open: boolean) => void;
  remoteMode: RemoteOpenMode;
  remoteHintSeen: boolean;
  environmentLabel: string | null;
  openFavoriteEditorShortcutLabel: string | null;
  presentation?: "toolbar" | "menu";
  compact?: boolean;
  enableShortcut?: boolean;
  displayMode?: "toolbar" | "panel";
  Control?: ComponentType<ControlProps>;
}) {
  const gt = useGT();
  const isPanel = displayMode === "panel";
  const panelAnchorRef = useRef<HTMLDivElement | null>(null);
  const primaryOption = options.find(({ value }) => value === preferredEditor) ?? null;
  const primaryLabel = isPanel
    ? primaryOption
      ? gt("Open in {editor}", { editor: primaryOption.label })
      : gt("Open in editor")
    : gt("Open", { $context: "verb, opens the project in the preferred editor" });

  const unavailableReason =
    remoteMode === "remote-unavailable"
      ? environmentLabel !== null
        ? gt("No SSH route to {environment}", { environment: environmentLabel })
        : gt("No SSH route to this machine")
      : remoteMode === "remote-links" && options.length === 0
        ? environmentLabel !== null
          ? gt("Open from a computer to edit on {environment}", { environment: environmentLabel })
          : gt("Open from a computer to edit on this machine")
        : null;

  const editorItems = (
    <>
      {unavailableReason !== null ? (
        <MenuItem density={presentation === "menu" ? "touch" : "default"} disabled>
          {unavailableReason}
        </MenuItem>
      ) : (
        <>
          {options.length === 0 && (
            <MenuItem density={presentation === "menu" ? "touch" : "default"} disabled>
              <T>No installed editors found</T>
            </MenuItem>
          )}
          {options.map(({ label, Icon, value, kind }) => (
            <MenuItem
              density={presentation === "menu" ? "touch" : "default"}
              disabled={!hasPath || !canOpenEditor}
              key={value}
              onClick={() => {
                if (presentation === "menu") {
                  void onOpenEditor(value);
                } else {
                  onSelectPreferred(value);
                }
              }}
            >
              <Icon aria-hidden="true" className={getOpenInIconClass(kind)} />
              <MenuItemLabel>{label}</MenuItemLabel>
              {value === preferredEditor && openFavoriteEditorShortcutLabel && (
                <MenuShortcut>{openFavoriteEditorShortcutLabel}</MenuShortcut>
              )}
            </MenuItem>
          ))}
          {remoteMode === "remote-links" && !remoteHintSeen && (
            <MenuItem density={presentation === "menu" ? "touch" : "default"} disabled>
              {environmentLabel !== null
                ? gt("Opens over SSH. Needs your key on {environment}", {
                    environment: environmentLabel,
                  })
                : gt("Opens over SSH. Needs your key on this machine")}
            </MenuItem>
          )}
        </>
      )}
    </>
  );
  if (presentation === "menu") {
    return (
      <>
        {primaryOption && (
          <MenuItem
            density={presentation === "menu" ? "touch" : "default"}

            disabled={!hasPath || !canOpenEditor}
            onClick={() => onOpenEditor(preferredEditor)}
          >
            <primaryOption.Icon className={cn("size-4", getOpenInIconClass(primaryOption.kind))} />
            <MenuItemLabel>
              <T>
                Open in <Var>{primaryOption.label}</Var>
              </T>
            </MenuItemLabel>
            {openFavoriteEditorShortcutLabel && (
              <MenuShortcut>{openFavoriteEditorShortcutLabel}</MenuShortcut>
            )}
          </MenuItem>
        )}
        <MenuSub>
          <MenuSubTrigger density="touch" disabled={isHostEditorDenied}>
            <SquareArrowOutUpRightIcon className="size-4" />
            <MenuItemLabel>
              <T>Open in…</T>
            </MenuItemLabel>
          </MenuSubTrigger>
          <MenuSubPopup>{editorItems}</MenuSubPopup>
        </MenuSub>
      </>
    );
  }

  const primaryControlLabel = compact ? gt("Open file in preferred editor") : primaryLabel;
  const primaryControl = (
    <Control
      aria-label={primaryControlLabel}
      // Tooltip replaces the button data-slot, so toolbar theming needs a separate hook.
      data-toolbar-control=""
      size={isPanel ? "sm" : "xs"}
      variant={isPanel ? "ghost" : "outline"}
      part="primary"
      panel={isPanel}
      disabled={!preferredEditor || !hasPath || !canOpenEditor}
      {...(enableShortcut ? { [OPEN_FAVORITE_EDITOR_ATTRIBUTE]: "" } : {})}
      onClick={() => {
        if (!preferredEditor) return;
        const label = primaryOption?.label ?? preferredEditor;
        void onOpenEditor(preferredEditor).then((opened) => {
          if (opened) announce(gt("Opened in {editor}", { editor: label }));
        });
      }}
    >
      {primaryOption?.Icon ? (
        <primaryOption.Icon
          aria-hidden="true"
          className={cn(
            isPanel ? "size-4 shrink-0 text-(--ex-text-muted)" : "size-3.5",
            getOpenInIconClass(primaryOption.kind),
          )}
        />
      ) : isPanel ? (
        <SquareArrowOutUpRightIcon
          aria-hidden="true"
          className={"size-4 shrink-0 text-(--ex-text-muted)"}
        />
      ) : null}
      <span
        className={cn(
          compact
            ? "sr-only"
            : "sr-only @3xl/header-actions:not-sr-only @3xl/header-actions:ml-0.5",
          isPanel && cn("not-sr-only ml-0 min-w-0 truncate", "overflow-hidden"),
        )}
      >
        {primaryLabel}
      </span>
    </Control>
  );

  return (
    <div
      aria-label={gt("Open in editor")}
      role="group"
      className={cn(
        "inline-flex min-w-0 items-center",
        isPanel && "w-full rounded-(--ex-radius-row)",
      )}
      ref={panelAnchorRef}
    >
      <Tooltip>
        <TooltipTrigger render={primaryControl} />
        <TooltipPopup side="top">{primaryControlLabel}</TooltipPopup>
      </Tooltip>
      {isPanel ? (
        <span aria-hidden="true" className={"h-4 w-px shrink-0 bg-(--ex-border)"} />
      ) : (
        <Separator
          orientation="vertical"
          className={cn("h-3", !compact && "hidden @3xl/header-actions:block")}
        />
      )}
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip>
          <TooltipTrigger
            render={
              <MenuTrigger
                disabled={isHostEditorDenied}
                render={
                  <Control
                    aria-label={gt("Choose editor")}
                    data-toolbar-control=""
                    size={isPanel ? "sm" : "icon-xs"}
                    variant={isPanel ? "ghost" : "outline"}
                    part="secondary"
                    panel={isPanel}
                  />
                }
              />
            }
          >
            <ChevronDownIcon
              aria-hidden="true"
              className={isPanel ? "size-4 shrink-0 text-(--ex-text-muted)" : "size-4"}
            />
          </TooltipTrigger>
          <TooltipPopup side="top">
            <T>Choose editor</T>
          </TooltipPopup>
        </Tooltip>
        <MenuPopup
          align="end"
          {...(isPanel ? { anchor: panelAnchorRef } : {})}
          className={isPanel ? "w-(--anchor-width)" : undefined}
        >
          {editorItems}
        </MenuPopup>
      </Menu>
    </div>
  );
}
