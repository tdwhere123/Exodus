import "../space/space.css";
import "./shell.css";

import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { MotionConfig } from "motion/react";
import { type ReactNode, useSyncExternalStore } from "react";

import type { ExodusWordmarkVariant } from "~/ui/brand/ExodusWordmark";
import { ExodusFontPreloads } from "~/ui/ExodusFontPreloads";
import { ArrowCounterClockwise, ExodusIconProvider, PushPin, X } from "~/ui/icons";
import { TooltipProvider } from "~/ui/overlays/tooltip";
import {
  DEFAULT_EXODUS_THEME_ID,
  type ExodusThemeId,
  resolveExodusThemeAttributes,
} from "~/ui/theme";
import type { ConnectedAddableView } from "../space/connected-panel/ConnectedTabBar";
import { defaultSpaceStore, type SpaceStore } from "../space/spaceStore";
import { SpaceWorkspace } from "../space/SpaceWorkspace";
import { ShellBottomCluster } from "./ShellBottomCluster";
import { ShellTopBar } from "./ShellTopBar";

export interface ExodusShellProps {
  readonly theme?: ExodusThemeId;
  readonly wordmarkVariant?: ExodusWordmarkVariant | undefined;
  readonly topBarTrailingSlot?: ReactNode | undefined;
  readonly windowControlsSlot?: ReactNode;
  readonly activeConversationId?: ConversationId | null | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly store?: SpaceStore;
  readonly pendingCount?: number;
  readonly onOpenPending?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly commandPaletteOpen?: boolean;
  readonly onCommandPaletteOpenChange?: (open: boolean) => void;
  readonly renderCommandPalette?: () => ReactNode;
  readonly settingsOpen?: boolean;
  readonly onSettingsOpenChange?: (open: boolean) => void;
  readonly renderSettingsOverlay?: () => ReactNode;
  readonly pendingOverlayOpen?: boolean;
  readonly onPendingOverlayOpenChange?: (open: boolean) => void;
  readonly renderPendingOverlay?: () => ReactNode;
  readonly children?: ReactNode;
}

interface ShellOverlayHostProps {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

function ShellOverlayHost({ open, title, onClose, children }: ShellOverlayHostProps) {
  const gt = useGT();
  if (!open) return null;
  return (
    <div
      data-ex-overlay-backdrop=""
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div data-ex-glass="dropdown" data-ex-overlay-dialog="" role="dialog" aria-label={title}>
        <div data-ex-overlay-header="">
          <span>{title}</span>
          <button type="button" data-ex-icon-btn="" aria-label={gt("Close")} onClick={onClose}>
            <X size={14} weight="regular" aria-hidden="true" />
          </button>
        </div>
        <div data-ex-overlay-body="">{children}</div>
      </div>
    </div>
  );
}

export function ExodusShell({
  theme = DEFAULT_EXODUS_THEME_ID,
  wordmarkVariant = "l2",
  topBarTrailingSlot,
  windowControlsSlot,
  activeConversationId,
  addableViews,
  store = defaultSpaceStore,
  pendingCount = 0,
  onOpenPending,
  onOpenSettings,
  commandPaletteOpen = false,
  onCommandPaletteOpenChange,
  renderCommandPalette,
  settingsOpen = false,
  onSettingsOpenChange,
  renderSettingsOverlay,
  pendingOverlayOpen = false,
  onPendingOverlayOpenChange,
  renderPendingOverlay,
  children,
}: ExodusShellProps) {
  const gt = useGT();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const activeTempLayer = snapshot.temporaryStack.at(-1);
  const themeAttributes = resolveExodusThemeAttributes(theme);
  const settingsOverlay = settingsOpen ? (renderSettingsOverlay?.() ?? null) : null;

  const handleOpenPending = () => {
    if (onOpenPending) {
      onOpenPending();
      return;
    }
    if (onPendingOverlayOpenChange) {
      onPendingOverlayOpenChange(true);
      return;
    }
    store.openResourceInTemporaryLayer({ kind: "attention" }, { label: gt("Pending") });
  };

  const handleSettingsClick = () => {
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    onSettingsOpenChange?.(!settingsOpen);
  };

  return (
    <MotionConfig reducedMotion="user">
      <ExodusFontPreloads />
      <ExodusIconProvider>
        <TooltipProvider>
          <div {...themeAttributes} data-testid="exodus-shell">
            <ShellTopBar
              store={store}
              snapshot={snapshot}
              pendingCount={pendingCount}
              onOpenPending={handleOpenPending}
              wordmarkVariant={wordmarkVariant}
              trailingSlot={topBarTrailingSlot}
              windowControlsSlot={windowControlsSlot}
            />

            {snapshot.temporaryStack.length > 0 ? (
              <div data-ex-temp-layer-bar="" data-testid="shell-temporary-layer-bar">
                <div data-ex-temp-layer-meta="">
                  <span>
                    <T>Temporary layer</T>
                  </span>
                  {activeTempLayer?.label ? <strong>{activeTempLayer.label}</strong> : null}
                </div>
                <div data-ex-temp-layer-actions="">
                  <button
                    type="button"
                    data-ex-button=""
                    data-testid="temp-layer-back"
                    onClick={() => store.popTemporaryLayer()}
                  >
                    <ArrowCounterClockwise size={13} weight="regular" aria-hidden="true" />
                    <T>Back</T>
                  </button>
                  <button
                    type="button"
                    data-ex-button="primary"
                    data-testid="temp-layer-pin"
                    onClick={() => store.pinTemporaryToSaved()}
                  >
                    <PushPin size={13} weight="regular" aria-hidden="true" />
                    <T>Pin to Space</T>
                  </button>
                </div>
              </div>
            ) : null}

            <div data-ex-shell-body="">
              {children ?? (
                <SpaceWorkspace
                  store={store}
                  activeConversationId={activeConversationId}
                  addableViews={addableViews}
                  stageOverlay={settingsOverlay}
                  renderRailFooter={(expanded) => (
                    <ShellBottomCluster expanded={expanded} onOpenSettings={handleSettingsClick} />
                  )}
                />
              )}
              {children != null && settingsOverlay !== null ? (
                <div data-ex-stage-overlay="">{settingsOverlay}</div>
              ) : null}

              <ShellOverlayHost
                open={commandPaletteOpen}
                title={gt("Command palette")}
                onClose={() => onCommandPaletteOpenChange?.(false)}
              >
                {renderCommandPalette?.()}
              </ShellOverlayHost>

              <ShellOverlayHost
                open={pendingOverlayOpen}
                title={gt("Pending items")}
                onClose={() => onPendingOverlayOpenChange?.(false)}
              >
                {renderPendingOverlay?.()}
              </ShellOverlayHost>
            </div>
          </div>
        </TooltipProvider>
      </ExodusIconProvider>
    </MotionConfig>
  );
}
