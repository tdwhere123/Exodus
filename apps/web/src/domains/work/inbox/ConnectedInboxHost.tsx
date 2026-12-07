import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useRef, useState, type ReactNode } from "react";

import { defaultSpaceStore } from "~/space/spaceStore";
import { PopoverCreateHandle, PopoverTrigger } from "~/ui/overlays/popover";
import { AttentionItemActions, type OpenAttentionSource } from "../attention/AttentionItemActions";
import type {
  AttentionProjection,
  DispatchAttentionCommand,
} from "../attention/attentionController";
import { openAttentionSource } from "../attention/attentionSourceNavigation";
import { useAttentionController } from "../attention/useAttentionController";
import { InboxAnchor } from "./InboxAnchor";
export { bindActivityDock, useActivityRightDock } from "./activityRightDock";
import { InboxCard, type InboxCardStatus } from "./InboxCard";
import { RightDockCardHost, type RightDockCardHostProps } from "./RightDockCardHost";
import type { InboxTab, RightDockSlot } from "./inboxTypes";

type DockLayoutProps = Omit<
  RightDockCardHostProps,
  | "activeSlot"
  | "companionContent"
  | "inboxContent"
  | "onDismissDock"
  | "onOpenChange"
  | "animateBodySwap"
>;
type OpenInboxResource = (resource: ResourceRef) => boolean | void;

export interface ConnectedInboxLayoutProps {
  readonly activeSlot: RightDockSlot;
  readonly onActiveSlotChange: (slot: RightDockSlot) => void;
  readonly companionContent: ReactNode;
  readonly companionReturnLabel?: string;
  readonly dock?: DockLayoutProps;
  readonly renderAnchor?: (anchor: ReactNode) => ReactNode;
  readonly defaultTab?: InboxTab;
}

export interface ConnectedInboxControllerViewProps extends ConnectedInboxLayoutProps {
  readonly projection: AttentionProjection;
  readonly status?: InboxCardStatus;
  readonly dispatch: DispatchAttentionCommand;
  readonly onOpenResource: OpenInboxResource;
  readonly onViewAllActivity: () => boolean | void;
  readonly onOpenSource?: OpenAttentionSource;
}

export function ConnectedInboxControllerView({
  activeSlot,
  onActiveSlotChange,
  companionContent,
  companionReturnLabel,
  dock,
  renderAnchor,
  defaultTab = "needs-you",
  projection,
  status = "ready",
  dispatch,
  onOpenResource,
  onOpenSource,
  onViewAllActivity,
}: ConnectedInboxControllerViewProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [inboxHandle] = useState(() => PopoverCreateHandle());
  const handle = dock?.handle ?? inboxHandle;
  const dockedNow = useRef(false);
  const [selectedTab, setSelectedTab] = useState<InboxTab | null>(null);
  // Moving the portal remounts the card, but only leaving Inbox should reset its tab.
  if (activeSlot !== "inbox" && selectedTab !== null) {
    setSelectedTab(null);
  }

  function open(target: ResourceRef | undefined) {
    if (target && onOpenResource(target) !== false) onActiveSlotChange(null);
  }

  const rows = new Map(projection.card.pendingItems.map((row) => [row.id, row]));
  const docked = dock?.mode === "docked" || (dock?.mode === undefined && !!dock?.placement);
  // oxlint-disable-next-line react/refs -- the closing popover still holds the previous callback when the window grows into the dock
  dockedNow.current = docked;
  const anchorProps = {
    ...projection.anchor,
    open: activeSlot === "inbox",
    onToggle: () => onActiveSlotChange(activeSlot === "inbox" ? null : "inbox"),
  };
  const anchorButton = docked ? (
    <InboxAnchor {...anchorProps} ref={anchor} />
  ) : (
    <PopoverTrigger
      handle={handle}
      ref={anchor}
      render={(buttonProps) => <InboxAnchor {...anchorProps} buttonProps={buttonProps} />}
    />
  );

  return (
    <>
      {renderAnchor ? renderAnchor(anchorButton) : anchorButton}
      <RightDockCardHost
        {...dock}
        {...(docked ? {} : { handle, anchor: dock?.anchor ?? anchor })}
        animateBodySwap={true}
        onDismissDock={() => onActiveSlotChange(null)}
        activeSlot={activeSlot}
        companionContent={companionContent}
        onOpenChange={(open) => {
          // Growing the window switches the open card from the anchored popover to the dock.
          // That controlled close must not clear the slot the user still has open.
          if (!open && !docked && !dockedNow.current) onActiveSlotChange(null);
        }}
        inboxContent={
          <InboxCard
            {...projection.card}
            activeTab={selectedTab ?? defaultTab}
            onTabChange={setSelectedTab}
            status={status}
            {...(companionReturnLabel !== undefined ? { returnLabel: companionReturnLabel } : {})}
            {...(companionContent == null
              ? {}
              : {
                  onReturnToCompanion: () => onActiveSlotChange("companion"),
                })}
            onClose={() => {
              onActiveSlotChange(null);
              if (docked) anchor.current?.focus({ preventScroll: true });
            }}
            renderPendingActions={(id) => {
              const row = rows.get(id);
              return (
                row && (
                  <AttentionItemActions
                    row={row}
                    dispatch={dispatch}
                    onOpenSource={(source) => {
                      if (onOpenSource) {
                        if (onOpenSource(source) !== false) onActiveSlotChange(null);
                      } else open(source.item.target);
                    }}
                  />
                )
              );
            }}
            onOpenRunningTask={(id) => open(projection.runningTargets.get(id))}
            onOpenActivityEntry={(id) => open(projection.activityTargets.get(id))}
            onViewAllActivity={() => {
              if (onViewAllActivity() !== false) onActiveSlotChange(null);
            }}
          />
        }
      />
    </>
  );
}

export interface ConnectedInboxHostProps extends ConnectedInboxLayoutProps {
  readonly environmentId?: EnvironmentId | null;
  readonly onOpenResource?: OpenInboxResource;
  readonly onOpenSource?: OpenAttentionSource;
}

export function ConnectedInboxHost({
  environmentId,
  onOpenResource,
  onOpenSource,
  ...layout
}: ConnectedInboxHostProps) {
  const controller = useAttentionController(environmentId);
  const openResource =
    onOpenResource ??
    ((resource: ResourceRef) =>
      defaultSpaceStore.openResourceInTemporaryLayer(
        resource,
        resource.kind === "conversation" ? { container: "activity" } : undefined,
      ));
  return (
    <ConnectedInboxControllerView
      {...layout}
      {...controller}
      onOpenResource={openResource}
      onOpenSource={
        onOpenSource ?? ((row) => openAttentionSource(row, controller.environmentId, openResource))
      }
      onViewAllActivity={() =>
        onOpenResource
          ? onOpenResource(controller.projection.activityTarget)
          : defaultSpaceStore.addViewToResources(controller.projection.activityTarget)
      }
    />
  );
}
