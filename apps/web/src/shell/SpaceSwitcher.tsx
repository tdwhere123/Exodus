import "./shell.css";

import { T, useGT } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";

import {
  ArrowBendUpLeft,
  ArrowSquareOut,
  DotsThree,
  ArrowCounterClockwise,
  CaretDown,
  Check,
  CheckCircle,
  Copy,
  House,
  PencilSimple,
  Plus,
  Trash,
} from "~/ui/icons";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/ui/overlays/alert-dialog";

import { Button } from "~/ui/primitives/button";
import { toastManager } from "~/ui/layout/toast";
import { desktopShell } from "~/platform/desktopShell";
import type { SpaceStore, SpaceStoreSnapshot } from "../space/spaceStore";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuItem,
  MenuRadioButton,
  MenuRadioGroup,
  MenuButton,
  MenuSub,
  MenuSubButton,
} from "~/ui/overlays/menu";

interface SpaceSwitcherProps {
  readonly store: SpaceStore;
  readonly snapshot: SpaceStoreSnapshot;
}

function SpaceRenameField({
  name,
  onCommit,
  onCancel,
}: {
  readonly name: string;
  readonly onCommit: (name: string, restoreFocus: boolean) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const resolved = useRef(false);

  // Focus after the submenu that opened this field finishes its own focus cleanup,
  // otherwise Base UI's close restores focus to the body and blurs the field at once.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- moves DOM focus into the inline rename input once it opens
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <input
      ref={input}
      data-ex-space-rename-input=""
      value={draft}
      aria-label={gt("Space name")}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          resolved.current = true;
          if (event.key === "Enter") onCommit(draft, true);
          else onCancel();
        }
      }}
      onBlur={() => {
        if (!resolved.current) onCommit(draft, false);
      }}
    />
  );
}

function focusIsInsideSpaceSwitcherMenu(menu: HTMLElement | null, active: Element | null): boolean {
  if (menu === null || !(active instanceof HTMLElement)) return false;
  if (menu.contains(active)) return true;
  // Submenu popups render through MenuPrimitive.Portal, so they are not descendants of menu.
  for (const trigger of menu.querySelectorAll("[aria-controls]")) {
    const popupId = trigger.getAttribute("aria-controls");
    if (!popupId) continue;
    if (document.getElementById(popupId)?.contains(active)) return true;
  }
  return false;
}

function formatRecoveryTime(savedAt: number): string {
  const date = new Date(savedAt);
  const clock = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  return `${clock}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

export function SpaceSwitcher({ store, snapshot }: SpaceSwitcherProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const switcherId = useId();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [pendingDeleteSpace, setPendingDeleteSpace] = useState<{
    readonly id: string;
    readonly name: string;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const { activeSpace, spaces } = snapshot;
  const shell = desktopShell();
  const activeSpaceName = activeSpace.isDefault ? gt("Default") : activeSpace.name;

  const closeMenu = () => {
    setOpen(false);
    setRenamingId(null);
  };

  const finishRename = (spaceId: string, restoreFocus: boolean) => {
    if (restoreFocus) menuRef.current?.focus();
    setRenamingId(null);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        const option = document.getElementById(`${switcherId}-${spaceId}`);
        if (option instanceof HTMLElement) option.focus();
      });
    }
  };

  return (
    <div data-ex-space-switcher="">
      <Menu
        modal={false}
        onOpenChangeComplete={(shown) => {
          if (!shown || renamingId) return;
          // Opening animation can finish after keyboard focus already moved into a
          // submenu (or the inline rename field); do not pull it back to the radio row.
          if (focusIsInsideSpaceSwitcherMenu(menuRef.current, document.activeElement)) return;
          menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
        }}
        open={open}
        onOpenChange={(nextOpen, details) => {
          if (!nextOpen && renamingId !== null && details.reason === "escape-key") {
            details.cancel();
            return;
          }
          setOpen(nextOpen);
          if (!nextOpen) setRenamingId(null);
        }}
      >
        <MenuTrigger ref={triggerRef} data-ex-space-trigger="" data-testid="space-switcher-trigger">
          {activeSpace.isDefault ? <House size={14} weight="regular" aria-hidden="true" /> : null}
          <span>{activeSpaceName}</span>
          <CaretDown size={12} weight="regular" aria-hidden="true" />
        </MenuTrigger>

        <MenuPopup
          align="start"
          side="bottom"
          sideOffset={6}
          padding="none"
          data-ex-space-menu=""
          width="content"
          aria-label={gt("Spaces")}
        >
          <div ref={menuRef} tabIndex={-1} data-ex-space-menu-content="">
            <MenuRadioGroup value={activeSpace.id} data-ex-space-menu-list="">
              {spaces.map((space) => {
                const isActive = space.id === activeSpace.id;
                const isRenaming = renamingId === space.id;
                return (
                  <div
                    key={space.id}
                    data-ex-space-row=""
                    data-active={isActive ? "true" : "false"}
                  >
                    {isRenaming ? (
                      <SpaceRenameField
                        name={space.name}
                        onCommit={(name, restoreFocus) => {
                          store.renameSpace(space.id, name);
                          finishRename(space.id, restoreFocus);
                        }}
                        onCancel={() => finishRename(space.id, true)}
                      />
                    ) : (
                      <MenuRadioButton
                        value={space.id}
                        data-ex-space-menu-item=""
                        id={`${switcherId}-${space.id}`}
                        data-testid={`space-option-${space.id}`}
                        onClick={() => {
                          store.switchSpace(space.id);
                          closeMenu();
                        }}
                      >
                        {space.isDefault ? (
                          <House size={14} weight="regular" aria-hidden="true" />
                        ) : null}
                        <span data-ex-space-menu-label="">
                          {space.isDefault ? gt("Default") : space.name}
                        </span>
                        {isActive ? (
                          <Check
                            size={12}
                            weight="bold"
                            aria-hidden="true"
                            data-ex-space-menu-check=""
                          />
                        ) : null}
                      </MenuRadioButton>
                    )}

                    {(shell || !space.isDefault) && !isRenaming ? (
                      <MenuSub
                        onOpenChange={(nextOpen, details) => {
                          if (!nextOpen && details.reason === "escape-key") {
                            requestAnimationFrame(() => {
                              document.getElementById(`${switcherId}-more-${space.id}`)?.focus();
                            });
                          }
                        }}
                      >
                        <MenuSubButton
                          id={`${switcherId}-more-${space.id}`}
                          openOnHover={false}
                          data-ex-icon-btn=""
                          aria-label={gt("More actions for {name}", { name: space.name })}
                        >
                          <DotsThree size={16} aria-hidden />
                        </MenuSubButton>
                        <MenuPopup align="end" finalFocus={isRenaming ? false : undefined}>
                          {shell && (
                            <MenuItem
                              onClick={async () => {
                                store.flushPersistence();
                                const accepted = await shell
                                  .command({ action: "open-space", spaceId: space.id })
                                  .catch(() => false);
                                if (!accepted)
                                  toastManager.add({
                                    type: "error",
                                    title: gt("Could not open this space in a new window."),
                                  });
                              }}
                            >
                              <ArrowSquareOut aria-hidden />
                              {gt("Open in new window")}
                            </MenuItem>
                          )}
                          {!space.isDefault && (
                            <>
                              <MenuItem
                                closeOnClick={false}
                                onClick={() => setRenamingId(space.id)}
                              >
                                <PencilSimple aria-hidden />
                                {gt("Rename")}
                              </MenuItem>
                              <MenuItem
                                onClick={() => {
                                  store.duplicateSpace(space.id);
                                  closeMenu();
                                }}
                              >
                                <Copy aria-hidden />
                                {gt("Duplicate")}
                              </MenuItem>
                              <MenuItem
                                variant="destructive"
                                onClick={() => {
                                  closeMenu();
                                  setPendingDeleteSpace({ id: space.id, name: space.name });
                                }}
                              >
                                <Trash aria-hidden />
                                {gt("Delete")}
                              </MenuItem>
                            </>
                          )}
                        </MenuPopup>
                      </MenuSub>
                    ) : null}
                  </div>
                );
              })}
            </MenuRadioGroup>

            {snapshot.localRecoveries.map((copy, index) => (
              <MenuButton
                closeOnClick={false}
                key={copy.id}
                data-ex-space-menu-item=""
                data-ex-space-local-copy=""
                data-testid={
                  index === 0 ? "space-restore-local-copy" : `space-restore-local-copy-${copy.id}`
                }
                onClick={() => {
                  if (store.openLocalRecovery(copy.id)) closeMenu();
                }}
              >
                <ArrowCounterClockwise size={14} weight="regular" aria-hidden="true" />
                <span data-ex-space-menu-label="">
                  {copy.savedAt > 0
                    ? gt("Local copy {time}", { time: formatRecoveryTime(copy.savedAt) })
                    : gt("Local copy")}
                </span>
              </MenuButton>
            ))}
            {snapshot.heldRecoveryId ? (
              <div data-ex-space-local-copy-confirm="">
                <p>
                  <T>
                    This layout isn't synced. It is saved as its own local copy. Open the older copy
                    only if you want to leave this one.
                  </T>
                </p>
                <MenuButton
                  closeOnClick={false}
                  data-ex-space-menu-item=""
                  data-testid="space-confirm-open-local-copy"
                  onClick={() => {
                    if (store.confirmOpenLocalRecovery()) closeMenu();
                  }}
                >
                  <T>Open this local copy</T>
                </MenuButton>
              </div>
            ) : null}
            {snapshot.layoutRecoveryFeedback === "failed" &&
            snapshot.heldRecoveryId === null &&
            snapshot.localRecoveries.length > 0 ? (
              <p data-ex-layout-recovery-feedback="failed">
                <T>The local copy was not saved. This window still has your layout.</T>
              </p>
            ) : null}

            <div data-ex-space-menu-divider="" />

            <MenuButton
              closeOnClick={false}
              data-ex-space-menu-item=""
              data-testid="space-create-new"
              onClick={() => {
                const names = new Set(spaces.map((space) => space.name));
                let count = spaces.length + 1;
                let name = gt("Space {count}", { count });
                while (names.has(name)) name = gt("Space {count}", { count: ++count });
                store.createSpace({
                  name,
                  mode: "current",
                });
                closeMenu();
              }}
            >
              <Plus size={14} weight="regular" aria-hidden="true" />
              {gt("Save as new space")}
            </MenuButton>

            {snapshot.temporaryStack.length > 0 && (
              <>
                <MenuButton
                  closeOnClick={false}
                  data-ex-space-menu-item=""
                  data-testid="space-update-current"
                  onClick={() => {
                    store.saveCurrentLayout();
                    closeMenu();
                  }}
                >
                  <CheckCircle size={14} aria-hidden />
                  {gt("Update current space")}
                </MenuButton>
                <MenuButton
                  closeOnClick={false}
                  data-ex-space-menu-item=""
                  data-testid="temp-layer-back"
                  onClick={() => {
                    store.popTemporaryLayer();
                    closeMenu();
                  }}
                >
                  <ArrowBendUpLeft size={14} aria-hidden />
                  {gt("Back to previous layout")}
                </MenuButton>
              </>
            )}
          </div>
        </MenuPopup>
      </Menu>

      <AlertDialog
        open={pendingDeleteSpace !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingDeleteSpace(null);
        }}
      >
        <AlertDialogPopup finalFocus={triggerRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt("Delete {name}?", { name: pendingDeleteSpace?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes the saved Space layout. Your conversations and projects will not be
                deleted.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button type="button" variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                if (pendingDeleteSpace !== null) {
                  store.deleteSpace(pendingDeleteSpace.id);
                }
                setPendingDeleteSpace(null);
              }}
            >
              <T>Delete Space</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
