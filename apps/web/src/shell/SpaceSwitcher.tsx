import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  ArrowCounterClockwise,
  CaretDown,
  Check,
  Copy,
  House,
  PencilSimple,
  Plus,
  Trash,
} from "~/ui/icons";
import type { SpaceStore, SpaceStoreSnapshot } from "../space/spaceStore";

export interface SpaceSwitcherProps {
  readonly store: SpaceStore;
  readonly snapshot: SpaceStoreSnapshot;
}

export function SpaceSwitcher({ store, snapshot }: SpaceSwitcherProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- closes SpaceSwitcher dropdown on outside pointer click or Escape key
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const root = containerRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        setOpen(false);
        setRenamingId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setRenamingId(null);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const { activeSpace, spaces } = snapshot;

  const commitRename = () => {
    if (!renamingId) return;
    store.renameSpace(renamingId, renameDraft);
    setRenamingId(null);
  };

  return (
    <div ref={containerRef} data-ex-space-switcher="">
      <button
        type="button"
        data-ex-space-trigger=""
        data-testid="space-switcher-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {activeSpace.isDefault ? <House size={14} weight="duotone" aria-hidden="true" /> : null}
        <span>{activeSpace.isDefault ? gt("Default") : activeSpace.name}</span>
        {activeSpace.isDefault ? (
          <span data-ex-space-badge="">
            <T>Default</T>
          </span>
        ) : null}
        <CaretDown size={12} weight="regular" aria-hidden="true" />
      </button>

      {open ? (
        // oxlint-disable-next-line shadcn/no-unknown-classes -- glass utility defined in apps/web/src/ui/tokens.css
        <div className="ex-dropdown-glass" data-ex-space-menu="" role="menu">
          <div data-ex-space-menu-list="">
            {spaces.map((space) => {
              const isActive = space.id === activeSpace.id;
              const isRenaming = renamingId === space.id;
              return (
                <div key={space.id} data-ex-space-row="" data-active={isActive ? "true" : "false"}>
                  {isRenaming ? (
                    <input
                      data-ex-space-rename-input=""
                      value={renameDraft}
                      aria-label={gt("Space name")}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitRename();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          setRenamingId(null);
                        }
                      }}
                      onBlur={commitRename}
                    />
                  ) : (
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={isActive}
                      data-ex-space-menu-item=""
                      data-testid={`space-option-${space.id}`}
                      onClick={() => {
                        store.switchSpace(space.id);
                        setOpen(false);
                      }}
                    >
                      {space.isDefault ? (
                        <House size={14} weight="duotone" aria-hidden="true" />
                      ) : null}
                      <span>{space.isDefault ? gt("Default") : space.name}</span>
                      {space.isDefault ? (
                        <span data-ex-space-badge="">
                          <T>Default</T>
                        </span>
                      ) : null}
                      {isActive ? <Check size={12} weight="bold" aria-hidden="true" /> : null}
                    </button>
                  )}

                  {!space.isDefault && !isRenaming ? (
                    <>
                      <button
                        type="button"
                        data-ex-icon-btn=""
                        aria-label={gt("Rename {name}", { name: space.name })}
                        onClick={() => {
                          setRenamingId(space.id);
                          setRenameDraft(space.name);
                        }}
                      >
                        <PencilSimple size={12} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        data-ex-icon-btn=""
                        aria-label={gt("Duplicate {name}", { name: space.name })}
                        onClick={() => {
                          store.duplicateSpace(space.id);
                          setOpen(false);
                        }}
                      >
                        <Copy size={12} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        data-ex-icon-btn=""
                        aria-label={gt("Delete {name}", { name: space.name })}
                        onClick={() => {
                          store.deleteSpace(space.id);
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

          <div data-ex-space-menu-divider="" />

          <button
            type="button"
            role="menuitem"
            data-ex-space-menu-item=""
            data-testid="space-create-default"
            onClick={() => {
              store.createSpace({
                name: gt("Workspace {count}", { count: spaces.length + 1 }),
                mode: "default",
              });
              setOpen(false);
            }}
          >
            <Plus size={14} weight="regular" aria-hidden="true" />
            <T>New space from default</T>
          </button>

          <button
            type="button"
            role="menuitem"
            data-ex-space-menu-item=""
            data-testid="space-create-blank"
            onClick={() => {
              store.createSpace({
                name: gt("Blank {count}", { count: spaces.length + 1 }),
                mode: "blank",
              });
              setOpen(false);
            }}
          >
            <Plus size={14} weight="regular" aria-hidden="true" />
            <T>New blank space</T>
          </button>

          <button
            type="button"
            role="menuitem"
            data-ex-space-menu-item=""
            data-testid="space-duplicate-current"
            onClick={() => {
              store.duplicateSpace(activeSpace.id);
              setOpen(false);
            }}
          >
            <Copy size={14} weight="regular" aria-hidden="true" />
            <T>Duplicate current space</T>
          </button>

          <button
            type="button"
            role="menuitem"
            data-ex-space-menu-item=""
            data-testid="space-restore-default"
            onClick={() => {
              store.restoreDefaultSpace();
              setOpen(false);
            }}
          >
            <ArrowCounterClockwise size={14} weight="regular" aria-hidden="true" />
            <T>Restore system default</T>
          </button>
        </div>
      ) : null}
    </div>
  );
}
