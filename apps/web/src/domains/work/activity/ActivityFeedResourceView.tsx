import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import { Atom } from "effect/reactivity";
import {
  makeMilestoneDeepLinkOpenRequest,
  requiresServerResourceResolution,
  resourceRefIdentityKey,
} from "@exodus/client-runtime/protocol/resource-ref";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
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
import { useInboxSourceOpen } from "../inbox/sources/inboxSourceOpen";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useActivityConnection } from "./useActivityConnection";
import { WorkDeliveryHistoryPanel } from "./history/WorkDeliveryHistoryPanel";
import { matchesSourceKindFilter } from "./activityPresentation";
import { ActivityFeedWorkspace, type ActivityFeedWorkspaceProps } from "./ActivityFeedWorkspace";
import { defaultActivityAlertPreferencesStore, projectActivityFeed } from "./activityProjection";

function formatProjectionError(error: unknown): string | null {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return null;
}

type InspectContext = { readonly title: string; readonly sourceLabel: string };
const inactiveGeneration = Atom.make(0);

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
  const connection = useActivityConnection(environmentId);
  const generation = useAtomValue(
    environmentId === null
      ? inactiveGeneration
      : environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const { openSource, invalidate } = useInboxSourceOpen(environmentId, generation);
  const spaceId = useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot().activeSpaceId,
    () => null,
  );
  const scope = JSON.stringify([
    environmentId,
    generation,
    connection?.status,
    spaceId,
    resourceRefIdentityKey(resource),
    !!compact,
  ]);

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
  const [failure, setFailure] = useState<
    | { kind: "inspect"; target: ResourceRef; context: InspectContext }
    | { kind: "refresh"; subscriptionId: ObservationSubscriptionId | undefined }
    | null
  >(null);
  const pending = useRef<{ scope: string } | null>(null);
  const [previousScope, setPreviousScope] = useState(scope);
  if (scope !== previousScope) {
    setPreviousScope(scope);
    setFailure(null);
    setInspectNotice(null);
  }
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Invalidate late results before a hidden or replaced view can receive them.
  useLayoutEffect(
    () => () => {
      if (pending.current?.scope === scope) pending.current = null;
    },
    [scope],
  );

  function clearFeedback() {
    invalidate();
    pending.current = null;
    setFailure(null);
    setInspectNotice(null);
  }

  function startRequest() {
    clearFeedback();
    const request = { scope };
    pending.current = request;
    const activeTarget = defaultInteractionTargetStore.getActiveTarget();
    return () =>
      pending.current === request &&
      store.getSnapshot().activeSpaceId === spaceId &&
      readPrimaryEnvironmentId() === environmentId &&
      defaultInteractionTargetStore.getActiveTarget() === activeTarget;
  }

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
  if (connection) {
    status = connection.status;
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

  async function refresh(subscriptionId?: ObservationSubscriptionId) {
    if (!environmentId || connection) return;
    const isCurrent = startRequest();
    if (!subscriptionId) {
      registry.refresh(exodusStreams.domainProjection({ environmentId, input: {} }));
      registry.refresh(exodusStreams.physicalResource({ environmentId, input: {} }));
    }
    registry.refresh(
      exodusStreams.observationProjection({ environmentId, input: observationInput }),
    );
    const result = await runObservationSnapshot({
      environmentId,
      input: subscriptionId ? { subscriptionId } : observationInput,
    }).catch(() => null);
    if (isCurrent() && result?._tag !== "Success") setFailure({ kind: "refresh", subscriptionId });
  }

  const handleRefreshAll = () => void refresh();
  const handleInspectTarget = async (target: ResourceRef, context: InspectContext) => {
    if (!environmentId || connection) return;
    const isCurrent = startRequest();
    if (target.kind === "observation" && target.sourceId && target.sourceRevision !== undefined) {
      const opened = await openSource(
        target,
        { sourceId: target.sourceId, revision: target.sourceRevision },
        (resource) => isCurrent() && openWorkSource(store, target, resource),
      );
      if (opened === false && isCurrent()) setFailure({ kind: "inspect", target, context });
      return;
    }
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

    const fail = () => setFailure({ kind: "inspect", target, context });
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
      {failure ? (
        <div data-slot="activity-inspect-notice" className="shrink-0" role="alert">
          <span>
            {failure.kind === "inspect"
              ? gt("Could not verify access to this source. Try again.")
              : gt("Could not refresh activity.")}
          </span>
          <div className="inline-flex items-center gap-1">
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                failure.kind === "inspect"
                  ? void handleInspectTarget(failure.target, failure.context)
                  : void refresh(failure.subscriptionId)
              }
            >
              {gt("Retry")}
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Dismiss")}
              onClick={() => setFailure(null)}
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
        onCategoryChange={clearFeedback}
        errorMessage={errorMessage}
        inspectNotice={inspectNotice}
        onChangeAlertIntensity={defaultActivityAlertPreferencesStore.setIntensity}
        onDismissInspectNotice={() => setInspectNotice(null)}
        onInspectTarget={(target, context) => void handleInspectTarget(target, context)}
        onRefreshAll={connection ? undefined : handleRefreshAll}
        onRefreshSubscription={connection ? undefined : (id) => void refresh(id)}
        onResetAlertPreferences={() => defaultActivityAlertPreferencesStore.resetAll()}
        onRetry={connection?.recover ?? handleRefreshAll}
        projection={projection}
        historicalWork={
          status === "ready" &&
          environmentId !== null &&
          resource.filter.subscriptionId === undefined &&
          resource.filter.botlessOnly !== true &&
          matchesSourceKindFilter(resource.filter, "background_work") ? (
            <WorkDeliveryHistoryPanel
              environmentId={environmentId}
              filter={resource.filter}
              compact={compact !== undefined}
              onOpen={(target, context) => void handleInspectTarget(target, context)}
            />
          ) : undefined
        }
        status={status}
        visible={visible}
      />
    </div>
  );
}
