import { RegistryContext } from "@effect/atom-react";
import {
  makeMilestoneDeepLinkOpenRequest,
  requiresServerResourceResolution,
} from "@exodus/client-runtime/protocol/resource-ref";
import type { EnvironmentId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useGT, useLocale, useMessages } from "gt-react";
import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { SpaceStoreContext } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/environments/environments";
import {
  exodusStreams,
  useExodusDomainProjection,
  useExodusObservationProjection,
  useExodusPassivePhysicalResource,
} from "~/environments/exodus";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { useAtomCommand } from "~/rpc/atomHooks";
import { X } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { openWorkSource } from "../attention/attentionSourceNavigation";
import { ActivityFeedWorkspace, type ActivityFeedWorkspaceProps } from "./ActivityFeedWorkspace";
import { defaultActivityAlertPreferencesStore, projectActivityFeed } from "./activityProjection";

function formatProjectionError(error: unknown): string | null {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return null;
}

type InspectContext = { readonly title: string; readonly sourceLabel: string };

export default function ActivityFeedResourceView({
  resource,
  visible,
  compact,
  onFloat,
}: ViewProps<"activity-feed">) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const registry = useContext(RegistryContext) ?? appAtomRegistry;
  const store = useContext(SpaceStoreContext);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = visible ? primaryEnvironmentId : null;

  const observationInput = {
    ...(resource.filter.subscriptionId === undefined
      ? {}
      : { subscriptionId: resource.filter.subscriptionId }),
    ...(resource.filter.botId === undefined ? {} : { botId: resource.filter.botId }),
  };

  const domain = useExodusDomainProjection(environmentId, [
    "bots",
    "workItems",
    "workAttempts",
    "workDeliveries",
    "automationReports",
  ]);
  const observation = useExodusObservationProjection(environmentId, observationInput, [
    "subscriptions",
    "cursors",
    "coverageIntervals",
    "events",
    "correlations",
    "rules",
    "deliveries",
  ]);
  const physicalResource = useExodusPassivePhysicalResource(environmentId);

  const alertPreferences = useSyncExternalStore(
    defaultActivityAlertPreferencesStore.subscribe,
    defaultActivityAlertPreferencesStore.getSnapshot,
    defaultActivityAlertPreferencesStore.getSnapshot,
  );
  const notificationMode = useClientSettings((settings) => settings.notificationMode);
  const systemNotificationsEnabled =
    notificationMode === "notifications" || notificationMode === "notifications-and-sound";

  const runObservationSnapshot = useAtomCommand(exodusStreams.observationSnapshot, {
    reportFailure: false,
  });
  const runOpenDeepLink = useAtomCommand(exodusStreams.openDeepLink, {
    reportFailure: false,
  });

  const [inspectNotice, setInspectNotice] = useState<string | null>(null);
  const [inspectFailure, setInspectFailure] = useState<{
    readonly environmentId: EnvironmentId | null;
    readonly target: ResourceRef;
    readonly context: InspectContext;
  } | null>(null);
  const inspectAttempt = useRef(0);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- invalidate pending source lookups when this view is hidden, replaced or unmounted.
  useLayoutEffect(() => {
    if (environmentId === null) return;
    return () => {
      inspectAttempt.current++;
    };
  }, [environmentId]);

  const projection = projectActivityFeed({
    domainState: domain.state,
    observationState: observation.state,
    physicalResource,
    filter: resource.filter,
    alertPreferences,
    resolve,
    locale,
  });

  let status: ActivityFeedWorkspaceProps["status"];
  if (environmentId === null) {
    status = "ready";
  } else if (domain.status === "error" || observation.status === "error") {
    status = "error";
  } else if (
    domain.status === "loading" ||
    domain.status === "idle" ||
    observation.status === "loading" ||
    observation.status === "idle"
  ) {
    status = "loading";
  } else {
    status = "ready";
  }

  const errorMessage =
    formatProjectionError(domain.error) ?? formatProjectionError(observation.error);

  const handleRefreshAll = () => {
    if (environmentId === null) return;
    inspectAttempt.current++;
    setInspectFailure(null);
    setInspectNotice(null);
    registry.refresh(exodusStreams.domainProjection({ environmentId, input: {} }));
    registry.refresh(
      exodusStreams.observationProjection({ environmentId, input: observationInput }),
    );
    registry.refresh(exodusStreams.physicalResource({ environmentId, input: {} }));
    void runObservationSnapshot({ environmentId, input: observationInput });
  };

  const handleRefreshSubscription = (subscriptionId: ObservationSubscriptionId) => {
    if (environmentId === null) return;
    inspectAttempt.current++;
    setInspectFailure(null);
    setInspectNotice(null);
    registry.refresh(
      exodusStreams.observationProjection({ environmentId, input: observationInput }),
    );
    void runObservationSnapshot({ environmentId, input: { subscriptionId } });
  };

  const handleInspectTarget = async (target: ResourceRef, context: InspectContext) => {
    const attempt = ++inspectAttempt.current;
    setInspectNotice(null);
    setInspectFailure(null);
    const openResolvedResource = (resource: ResourceRef) => {
      if (!openWorkSource(store, target, resource)) {
        setInspectNotice(
          gt("Source reference ready ({source}): {title}", {
            source: context.sourceLabel,
            title: context.title,
          }),
        );
      }
    };
    if (!requiresServerResourceResolution(target)) {
      openResolvedResource(target);
      return;
    }

    const fail = () => setInspectFailure({ environmentId, target, context });
    if (environmentId === null) {
      fail();
      return;
    }
    const activeTarget = defaultInteractionTargetStore.getActiveTarget();
    const { activeSpaceId } = store.getSnapshot();
    const isCurrent = () =>
      attempt === inspectAttempt.current &&
      store.getSnapshot().activeSpaceId === activeSpaceId &&
      readPrimaryEnvironmentId() === environmentId &&
      defaultInteractionTargetStore.getActiveTarget() === activeTarget;
    let result: Awaited<ReturnType<typeof runOpenDeepLink>>;
    try {
      result = await runOpenDeepLink({
        environmentId,
        input: makeMilestoneDeepLinkOpenRequest(target),
      });
    } catch {
      if (isCurrent()) fail();
      return;
    }

    if (!isCurrent()) return;
    if (result._tag !== "Success") {
      fail();
      return;
    }
    if (result.value.status === "denied") {
      setInspectNotice(gt("Access to this source is currently unavailable."));
      return;
    }
    const route = result.value.route;
    if (openWorkSource(store, target, route.resource)) return;
    if (route.workItemId !== undefined) {
      openResolvedResource({ kind: "background-work", filter: { workItemId: route.workItemId } });
      return;
    }
    if (route.ruleId !== undefined) {
      openResolvedResource({ kind: "automation", ruleId: route.ruleId });
      return;
    }
    if (route.conversationId !== undefined && route.resource.kind !== "conversation") {
      openResolvedResource({
        kind: "conversation",
        conversationId: route.conversationId,
        presentation: "timeline",
      });
      return;
    }
    setInspectNotice(
      gt("Source reference verified ({source}): {title}", {
        source: context.sourceLabel,
        title: context.title,
      }),
    );
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {inspectFailure?.environmentId === environmentId ? (
        <div data-slot="activity-inspect-notice" className="shrink-0" role="alert">
          <span>{gt("Could not verify access to this source. Try again.")}</span>
          <div className="inline-flex items-center gap-1">
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void handleInspectTarget(inspectFailure.target, inspectFailure.context)
              }
            >
              {gt("Retry")}
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Dismiss")}
              onClick={() => setInspectFailure(null)}
            >
              <X size={13} aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}
      <ActivityFeedWorkspace
        compact={compact !== undefined}
        onFloat={onFloat}
        className="flex-1"
        alertPreferences={alertPreferences}
        systemNotificationsEnabled={systemNotificationsEnabled}
        emptyDescription={
          environmentId === null
            ? gt("Connect an environment to view background work, automations, and events.")
            : null
        }
        errorMessage={errorMessage}
        inspectNotice={inspectNotice}
        onChangeAlertIntensity={defaultActivityAlertPreferencesStore.setIntensity}
        onDismissInspectNotice={() => setInspectNotice(null)}
        onInspectTarget={(target, context) => void handleInspectTarget(target, context)}
        onRefreshAll={environmentId === null ? undefined : handleRefreshAll}
        onRefreshSubscription={environmentId === null ? undefined : handleRefreshSubscription}
        onResetAlertPreferences={() => defaultActivityAlertPreferencesStore.resetAll()}
        onRetry={environmentId === null ? undefined : handleRefreshAll}
        projection={projection}
        status={status}
        visible={visible}
      />
    </div>
  );
}
