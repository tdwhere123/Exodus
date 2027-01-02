import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useContext, useRef, useState, type ReactNode } from "react";

import { exodusStreams } from "~/environments/exodus";
import { environmentShell } from "~/environments/shell";
import { useActivityConnection } from "../activity/useActivityConnection";
import { mergeInboxActivity, useInboxWorkHistory } from "./sources/inboxWorkHistory";
import { createViewRef, findViewLocation } from "~/space/spaceLayout";
import { SpaceStoreContext } from "~/space/spaceStore";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { PopoverCreateHandle, PopoverTrigger } from "~/ui/overlays/popover";
import type { OpenAttentionSource } from "../attention/AttentionItemActions";
import type {
  AttentionProjection,
  DispatchAttentionCommand,
} from "../attention/attentionController";
import { openAttentionSource } from "../attention/attentionSourceNavigation";
import { useAttentionController } from "../attention/useAttentionController";
import { InboxAnchor } from "./InboxAnchor";
export { bindActivityDock, useActivityRightDock } from "./activityRightDock";
import { InboxCard, type InboxCardStatus } from "./InboxCard";
import { InboxPendingReviewCard } from "./cards/InboxPendingReviewCard";
import {
  InboxNotificationArchiveArea,
  type ObservedNotification,
} from "./InboxNotificationArchiveArea";
import { useInboxNotificationArchive, useInboxSession } from "./inboxArchiveController";
import { useInboxAlerts } from "./alerts/useInboxAlerts";
import { useInboxHostPlatform } from "./sources/inboxHostPlatform";
import { useInboxSourceOpen } from "./sources/inboxSourceOpen";
import { hasExactObservation } from "./sources/inboxSourceAccess";
import { NavigationInbox } from "./NavigationInbox";
import { RightDockCardHost, type RightDockCardHostProps } from "./RightDockCardHost";
import type {
  InboxSourceResult,
  InboxActivityEntry,
  InboxHostPlatform,
  InboxTab,
  RightDockSlot,
} from "./inboxTypes";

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

type InboxArchive = Omit<ReturnType<typeof useInboxNotificationArchive>, "visible"> & {
  readonly visible: readonly InboxActivityEntry[];
};

function useInboxWidget(onPinned: () => void) {
  const store = useContext(SpaceStoreContext);
  return (resource: ResourceRef) => {
    if (
      !store.registry.get(resource.kind)?.compactSize ||
      !store.registry.isEnabled(resource.kind)
    ) {
      return undefined;
    }
    return () => {
      const { identityKey } = createViewRef(resource);
      const location = findViewLocation(store.getSnapshot().effectiveLayout, identityKey);
      if (location?.container === "floating") {
        store.setFloatingPinned(location.paneId, true);
        store.focusFloating(location.paneId);
      } else if (
        !store.applyDockCommand({
          kind: "float-view",
          identityKey,
          ...(!location ? { openResource: resource } : {}),
        })
      )
        return false;
      onPinned();
      return true;
    };
  };
}

function inboxSourceRequest(
  entry: InboxActivityEntry | undefined,
  fallback: ResourceRef | undefined,
) {
  const observation = entry?.inboxObservationTarget;
  const expected =
    observation?.sourceId && observation.sourceRevision !== undefined
      ? { sourceId: observation.sourceId, revision: observation.sourceRevision }
      : entry?.inboxNotification?.sourceRef;
  return [observation ?? fallback, expected] as const;
}

function groupedInboxSlots(
  fallback: readonly InboxActivityEntry[],
  environmentId: EnvironmentId | null,
  archive: InboxArchive | undefined,
  hostPlatform: InboxHostPlatform | null,
  onOpen: (entryId: string) => Promise<InboxSourceResult>,
  openResource: OpenInboxResource,
  widgetFor: ReturnType<typeof useInboxWidget>,
) {
  if (!archive || environmentId === null) return { activityEntries: fallback };
  const { environmentId: archiveEnvironment, generation, visible, verified, save } = archive;
  const notifications: ObservedNotification[] = [];
  const activityEntries = visible.filter((activity) => {
    const id = activity.inboxNotification?.deliveryId;
    const entry = id === undefined ? undefined : verified.get(id);
    if (!activity.observedSource) return true;
    const target = activity.inboxObservationTarget;
    const feed =
      target && hasExactObservation(activity)
        ? ({ kind: "activity-feed", filter: { subscriptionId: target.subscriptionId } } as const)
        : null;
    notifications.push({
      activity,
      source: activity.observedSource,
      ...(feed ? { openActivity: () => openResource(feed), pinActivity: widgetFor(feed) } : {}),
      ...(entry ? { archive: entry } : {}),
    });
    return false;
  });
  if (!notifications.length && archiveEnvironment === null && !archive.retryVerification)
    return { activityEntries };
  return {
    activityEntries,
    archiveProps: {
      environmentId: archiveEnvironment,
      onRetryVerification: archive.retryVerification,
      generation,
      notifications,
      save,
      onOpen,
      hostPlatform,
    },
  };
}

function useInboxRecovery(environmentId: EnvironmentId | null, status: InboxCardStatus) {
  const connection = useActivityConnection(environmentId);
  const registry = useContext(RegistryContext);
  if (connection) return { status: connection.status, onRetry: connection.recover };
  return {
    status,
    onRetry: () => {
      if (!environmentId) return;
      registry.refresh(exodusStreams.domainProjection({ environmentId, input: {} }));
      registry.refresh(exodusStreams.observationProjection({ environmentId, input: {} }));
      registry.refresh(environmentShell.stateAtom(environmentId));
    },
  };
}

export function ConnectedNavigationInbox({
  environmentId,
  open,
  onOpenChange,
  onOpenResource,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenResource: (resource: ResourceRef) => boolean;
}) {
  const { projection, status, dispatch } = useAttentionController(environmentId);
  const recovery = useInboxRecovery(environmentId, status);
  // Visual feedback follows the authorized session even when system notifications are disabled.
  const attentionSession = useInboxSession(open ? environmentId : null);
  useInboxAlerts(environmentId, recovery.status, projection);
  const archive = useInboxNotificationArchive(
    open ? environmentId : null,
    projection.card.activityEntries,
  );
  function navigate(target: ResourceRef | undefined) {
    if (!target || !onOpenResource(target)) return false;
    onOpenChange(false);
    return true;
  }
  const history = useInboxWorkHistory(
    open && recovery.status === "ready" ? environmentId : null,
    projection,
  );
  const displayProjection = history.projection;
  const displayArchive = {
    ...archive,
    visible: mergeInboxActivity(archive.visible, history.entries),
  };
  const { openSource: openObservedSource, invalidate } = useInboxSourceOpen(
    open && recovery.status === "ready" ? environmentId : null,
    archive.generation,
  );
  const hostPlatform = useInboxHostPlatform(open ? environmentId : null);
  const activity = new Map(displayProjection.card.activityEntries.map((item) => [item.id, item]));
  const resolveObserved = (id: string) =>
    openObservedSource(
      ...inboxSourceRequest(activity.get(id), displayProjection.activityTargets.get(id)),
      navigate,
    );
  const widgetFor = useInboxWidget(() => onOpenChange(false));
  const { activityEntries, archiveProps } = groupedInboxSlots(
    displayProjection.card.activityEntries,
    environmentId,
    displayArchive,
    hostPlatform,
    resolveObserved,
    navigate,
    widgetFor,
  );
  return (
    <NavigationInbox
      open={open}
      onOpenChange={onOpenChange}
      projection={{ ...displayProjection, card: { ...displayProjection.card, activityEntries } }}
      attentionScope={
        attentionSession.target && attentionSession.generation > 0 ? attentionSession.scope : null
      }
      key={environmentId}
      archive={archiveProps}
      onViewChange={invalidate}
      onPinWork={widgetFor({ kind: "background-work", filter: {} })}
      timeline={displayArchive.visible}
      historicalWork={history.pageControl}
      {...recovery}
      renderPendingCard={(row) => (
        <InboxPendingReviewCard
          row={row}
          dispatch={dispatch}
          onOpenSource={(source) => openAttentionSource(source, environmentId, navigate)}
        />
      )}
      onOpenResource={navigate}
      onOpenActivityEntry={(entry) => {
        const target = displayProjection.activityTargets.get(entry.id);
        return entry.inboxObservationTarget?.sourceRevision !== undefined ||
          target?.kind === "background-work"
          ? resolveObserved(entry.id)
          : navigate(entry.inboxObservationTarget ?? target);
      }}
    />
  );
}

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
  readonly onRetry?: (() => void) | undefined;
  readonly dispatch: DispatchAttentionCommand;
  readonly onOpenResource: OpenInboxResource;
  readonly onViewAllActivity: () => boolean | void;
  readonly onOpenSource?: OpenAttentionSource;
  readonly notificationArchive?: InboxArchive | undefined;
  readonly historicalWork?: ReactNode | undefined;
  readonly observedEnvironmentId?: EnvironmentId | null | undefined;
  readonly observedHostPlatform?: InboxHostPlatform | null;
  readonly onViewChange?: () => void;
  readonly onOpenObserved?:
    | ((id: string, open: OpenInboxResource) => Promise<InboxSourceResult>)
    | undefined;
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
  onRetry,
  dispatch,
  onOpenResource,
  onOpenSource,
  onViewAllActivity,
  notificationArchive,
  historicalWork,
  observedEnvironmentId = null,
  observedHostPlatform = null,
  onOpenObserved,
  onViewChange,
}: ConnectedInboxControllerViewProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [inboxHandle] = useState(() => PopoverCreateHandle());
  const handle = dock?.handle ?? inboxHandle;
  const [selectedTab, setSelectedTab] = useState<InboxTab | null>(null);
  // Moving the portal remounts the card, but only leaving Inbox should reset its tab.
  if (activeSlot !== "inbox" && selectedTab !== null) {
    setSelectedTab(null);
  }

  function open(target: ResourceRef | undefined) {
    if (!target || onOpenResource(target) === false) return false;
    onActiveSlotChange(null);
    return true;
  }

  const widgetFor = useInboxWidget(() => onActiveSlotChange(null));
  const slots = groupedInboxSlots(
    projection.card.activityEntries,
    observedEnvironmentId,
    notificationArchive,
    observedHostPlatform,
    (id) => onOpenObserved?.(id, open) ?? Promise.resolve(false),
    open,
    widgetFor,
  );
  const rows = new Map(projection.card.pendingItems.map((row) => [row.id, row]));
  const docked = dock?.mode === "docked" || (dock?.mode === undefined && !!dock?.placement);
  const dismissIfStillPopover = useStableCallback(() => {
    if (!docked) onActiveSlotChange(null);
  });
  const anchorProps = {
    ...(status === "ready" ? projection.anchor : { pendingCount: 0, runningCount: 0 }),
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
          if (!open && !docked) dismissIfStillPopover();
        }}
        inboxContent={
          <InboxCard
            {...projection.card}
            activityEntries={slots.activityEntries}
            historicalWork={historicalWork}
            notificationArchive={
              slots.archiveProps && (
                <InboxNotificationArchiveArea
                  key={JSON.stringify([observedEnvironmentId, slots.archiveProps.generation])}
                  {...slots.archiveProps}
                  onViewChange={onViewChange}
                />
              )
            }
            activeTab={selectedTab ?? defaultTab}
            onTabChange={(tab) => {
              onViewChange?.();
              setSelectedTab(tab);
            }}
            status={status}
            onRetry={onRetry}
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
            renderPendingCard={(id) => {
              const row = rows.get(id);
              return (
                row && (
                  <InboxPendingReviewCard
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
            onOpenActivityEntry={(id) => {
              const observation = projection.card.activityEntries.find(
                (entry) => entry.id === id,
              )?.inboxObservationTarget;
              const target = projection.activityTargets.get(id);
              if (
                onOpenObserved &&
                (observation?.sourceRevision !== undefined || target?.kind === "background-work")
              )
                void onOpenObserved(id, open);
              else open(observation ?? target);
            }}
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
  const store = useContext(SpaceStoreContext);
  const controller = useAttentionController(environmentId);
  const recovery = useInboxRecovery(controller.environmentId, controller.status);
  useInboxAlerts(controller.environmentId, recovery.status, controller.projection);
  const notificationArchive = useInboxNotificationArchive(
    layout.activeSlot === "inbox" ? controller.environmentId : null,
    controller.projection.card.activityEntries,
  );
  const history = useInboxWorkHistory(
    layout.activeSlot === "inbox" && recovery.status === "ready" ? controller.environmentId : null,
    controller.projection,
  );
  const displayProjection = history.projection;
  const displayArchive = {
    ...notificationArchive,
    visible: mergeInboxActivity(notificationArchive.visible, history.entries),
  };
  const { openSource: openObservedSource, invalidate } = useInboxSourceOpen(
    layout.activeSlot === "inbox" && recovery.status === "ready" ? controller.environmentId : null,
    notificationArchive.generation,
  );
  const hostPlatform = useInboxHostPlatform(
    layout.activeSlot === "inbox" ? controller.environmentId : null,
  );
  const openResource =
    onOpenResource ??
    ((resource: ResourceRef) =>
      store.openResourceInTemporaryLayer(
        resource,
        resource.kind === "conversation" ? { container: "activity" } : undefined,
      ));
  return (
    <ConnectedInboxControllerView
      {...layout}
      {...controller}
      {...recovery}
      projection={displayProjection}
      notificationArchive={displayArchive}
      historicalWork={history.pageControl}
      observedEnvironmentId={controller.environmentId}
      observedHostPlatform={hostPlatform}
      onViewChange={invalidate}
      onOpenObserved={(id, open) =>
        openObservedSource(
          ...inboxSourceRequest(
            displayProjection.card.activityEntries.find((item) => item.id === id),
            displayProjection.activityTargets.get(id),
          ),
          open,
        )
      }
      onOpenResource={openResource}
      onOpenSource={
        onOpenSource ?? ((row) => openAttentionSource(row, controller.environmentId, openResource))
      }
      onViewAllActivity={() =>
        onOpenResource
          ? onOpenResource(controller.projection.activityTarget)
          : store.addViewToResources(controller.projection.activityTarget)
      }
    />
  );
}
