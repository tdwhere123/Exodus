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
import { useAttentionController } from "../attention/useAttentionController";
import { InboxAnchor } from "./InboxAnchor";
import { InboxCard, type InboxCardStatus } from "./InboxCard";
import { RightDockCardHost, type RightDockCardHostProps } from "./RightDockCardHost";
import type { InboxTab, RightDockSlot } from "./inboxTypes";

type DockLayoutProps = Omit<
  RightDockCardHostProps,
  "activeSlot" | "companionContent" | "inboxContent" | "onOpenChange" | "animateBodySwap"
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

  function open(target: ResourceRef | undefined) {
    if (target && onOpenResource(target) !== false) onActiveSlotChange(null);
  }

  const rows = new Map(projection.card.pendingItems.map((row) => [row.id, row]));
  const docked = dock?.mode === "docked" || (dock?.mode === undefined && !!dock?.placement);
  const anchorProps = {
    ...projection.anchor,
    open: activeSlot === "inbox",
    onToggle: () => onActiveSlotChange(activeSlot === "inbox" ? null : "inbox"),
  };
  const anchorButton = docked ? (
    <InboxAnchor {...anchorProps} />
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
        {...(docked
          ? {}
          : { handle, anchor: activeSlot === "companion" ? (dock?.anchor ?? anchor) : anchor })}
        animateBodySwap={false}
        activeSlot={activeSlot}
        companionContent={companionContent}
        onOpenChange={(open) => {
          if (!open) onActiveSlotChange(null);
        }}
        inboxContent={
          <InboxCard
            {...projection.card}
            defaultTab={defaultTab}
            status={status}
            {...(companionReturnLabel !== undefined ? { returnLabel: companionReturnLabel } : {})}
            {...(companionContent == null
              ? {}
              : {
                  onReturnToCompanion: () => onActiveSlotChange("companion"),
                })}
            onClose={() => onActiveSlotChange(null)}
            renderPendingActions={(id) => {
              const row = rows.get(id);
              return (
                row && (
                  <AttentionItemActions
                    row={row}
                    dispatch={dispatch}
                    onOpenSource={(source) => {
                      if (onOpenSource) {
                        onOpenSource(source);
                        onActiveSlotChange(null);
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
  ...layout
}: ConnectedInboxHostProps) {
  const controller = useAttentionController(environmentId);
  return (
    <ConnectedInboxControllerView
      {...layout}
      {...controller}
      onOpenResource={
        onOpenResource ?? ((resource) => defaultSpaceStore.openResourceInTemporaryLayer(resource))
      }
      onViewAllActivity={() =>
        onOpenResource
          ? onOpenResource(controller.projection.activityTarget)
          : defaultSpaceStore.addViewToResources(controller.projection.activityTarget)
      }
    />
  );
}
