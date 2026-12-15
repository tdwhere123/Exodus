import "./shell.css";

import { T, useGT } from "gt-react";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";

import {
  ArrowBendUpLeft,
  ArrowDown,
  ArrowUp,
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
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Button } from "~/ui/primitives/button";
import type { SpaceStore, SpaceStoreSnapshot } from "../space/spaceStore";
import { DEFAULT_NAVIGATION_SECTIONS } from "../space/spaceLayout";

interface SpaceSwitcherProps {
  readonly store: SpaceStore;
  readonly snapshot: SpaceStoreSnapshot;
}

function NavigationMenu({ store, snapshot }: SpaceSwitcherProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { sections = DEFAULT_NAVIGATION_SECTIONS } = snapshot.effectiveLayout.navigation;
  return (
    <>
      <button
        type="button"
        role="menuitem"
        data-ex-space-menu-item=""
        data-ex-navigation-menu=""
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <CaretDown size={14} aria-hidden />
        {gt("Customize navigation")}
      </button>
      {open && (
        <div role="group" aria-label={gt("Navigation sections")}>
          {sections.map(({ id, visible }, index) => {
            const name = id === "neighbors" ? gt("Neighbors") : gt("Rooms");
            const up = index > 0;
            const Arrow = up ? ArrowUp : ArrowDown;
            return (
              <div key={id} data-ex-space-row="" data-ex-section={id}>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={visible}
                  data-ex-space-menu-item=""
                  onClick={() => store.editNavigation({ action: "toggleVisible", id })}
                >
                  <Check size={14} aria-hidden visibility={visible ? "visible" : "hidden"} />
                  {name}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-ex-icon-btn=""
                  aria-label={
                    up ? gt("Move {name} up", { name }) : gt("Move {name} down", { name })
                  }
                  onClick={() => store.editNavigation({ action: up ? "up" : "down", id })}
                >
                  <Arrow size={14} aria-hidden />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            role="menuitem"
            data-ex-space-menu-item=""
            data-ex-reset-navigation=""
            onClick={() => store.editNavigation({ action: "reset" })}
          >
            <ArrowCounterClockwise size={14} aria-hidden />
            {gt("Restore default navigation")}
          </button>
          {snapshot.layoutSync === "pending" && (
            <span role="status" data-ex-space-menu-label="">
              {gt("Layout not yet synced")}
            </span>
          )}
        </div>
      )}
    </>
  );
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

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- selects the original name when the inline field opens
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  return (
    <input
      ref={input}
      data-ex-space-rename-input=""
      value={draft}
      aria-label={gt("Space name")}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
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

  const { activeSpace, spaces } = snapshot;
  const activeSpaceName = activeSpace.isDefault ? gt("Default") : activeSpace.name;

  const closeMenu = () => {
    setOpen(false);
    setRenamingId(null);
  };

  const finishRename = (spaceId: string, restoreFocus: boolean) => {
    setRenamingId(null);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        const option = document.getElementById(`${switcherId}-${spaceId}`);
        if (option instanceof HTMLElement) option.focus();
      });
    }
  };

  const handleMenuKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown"
        ? (index + 1) % items.length
        : event.key === "ArrowUp"
          ? (index - 1 + items.length) % items.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <div data-ex-space-switcher="">
      <Popover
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
        <PopoverTrigger
          data-ex-space-trigger=""
          data-testid="space-switcher-trigger"
          aria-haspopup="menu"
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown") return;
            event.preventDefault();
            setOpen(true);
          }}
        >
          {activeSpace.isDefault ? <House size={14} weight="regular" aria-hidden="true" /> : null}
          <span>{activeSpaceName}</span>
          <CaretDown size={12} weight="regular" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverPopup
          align="start"
          side="bottom"
          sideOffset={6}
          padding="none"
          data-ex-space-menu=""
          initialFocus={() =>
            menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? true
          }
        >
          <div
            ref={menuRef}
            data-ex-space-menu-content=""
            role="menu"
            aria-label={gt("Spaces")}
            onKeyDown={handleMenuKeys}
          >
            <div data-ex-space-menu-list="">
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
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={isActive}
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
                      </button>
                    )}

                    {!space.isDefault && !isRenaming ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          data-ex-icon-btn=""
                          aria-label={gt("Rename {name}", { name: space.name })}
                          onClick={() => setRenamingId(space.id)}
                        >
                          <PencilSimple size={12} weight="regular" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          data-ex-icon-btn=""
                          aria-label={gt("Duplicate {name}", { name: space.name })}
                          onClick={() => {
                            store.duplicateSpace(space.id);
                            closeMenu();
                          }}
                        >
                          <Copy size={12} weight="regular" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          data-ex-icon-btn=""
                          aria-label={gt("Delete {name}", { name: space.name })}
                          onClick={() => {
                            closeMenu();
                            setPendingDeleteSpace({ id: space.id, name: space.name });
                          }}
                        >
                          <Trash size={12} weight="regular" aria-hidden="true" />
                        </button>
                      </>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {snapshot.localRecoveries.map((copy, index) => (
              <button
                key={copy.id}
                type="button"
                role="menuitem"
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
              </button>
            ))}
            {snapshot.heldRecoveryId ? (
              <div data-ex-space-local-copy-confirm="">
                <p>
                  <T>
                    This layout isn't synced. It is saved as its own local copy. Open the older copy
                    only if you want to leave this one.
                  </T>
                </p>
                <button
                  type="button"
                  role="menuitem"
                  data-ex-space-menu-item=""
                  data-testid="space-confirm-open-local-copy"
                  onClick={() => {
                    if (store.confirmOpenLocalRecovery()) closeMenu();
                  }}
                >
                  <T>Open this local copy</T>
                </button>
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

            <button
              type="button"
              role="menuitem"
              data-ex-space-menu-item=""
              data-testid="space-create-new"
              onClick={() => {
                store.createSpace({
                  name: gt("Space {count}", { count: spaces.length + 1 }),
                  mode: "current",
                });
                closeMenu();
              }}
            >
              <Plus size={14} weight="regular" aria-hidden="true" />
              {gt("Save current layout as new space")}
            </button>

            {snapshot.temporaryStack.length > 0 && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  data-ex-space-menu-item=""
                  data-testid="space-update-current"
                  onClick={() => {
                    store.saveCurrentLayout();
                    closeMenu();
                  }}
                >
                  <CheckCircle size={14} aria-hidden />
                  {gt("Update current space")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-ex-space-menu-item=""
                  data-testid="temp-layer-back"
                  onClick={() => {
                    store.popTemporaryLayer();
                    closeMenu();
                  }}
                >
                  <ArrowBendUpLeft size={14} aria-hidden />
                  {gt("Back to previous layout")}
                </button>
              </>
            )}
            <NavigationMenu key={activeSpace.id} store={store} snapshot={snapshot} />

            <div data-ex-space-menu-divider="" />
            <button
              type="button"
              role="menuitem"
              data-ex-space-menu-item=""
              data-testid="space-restore-default"
              onClick={() => {
                store.restoreDefaultSpace();
                closeMenu();
              }}
            >
              <ArrowCounterClockwise size={14} weight="regular" aria-hidden="true" />
              <T>Restore system default</T>
            </button>
          </div>
        </PopoverPopup>
      </Popover>

      <AlertDialog
        open={pendingDeleteSpace !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingDeleteSpace(null);
        }}
      >
        <AlertDialogPopup>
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
