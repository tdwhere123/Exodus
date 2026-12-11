import { RegistryContext } from "@effect/atom-react";
import {
  makeMilestoneDeepLinkOpenRequest,
  requiresServerResourceResolution,
} from "@exodus/client-runtime/protocol/resource-ref";
import type { EnvironmentId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useGT, useLocale, useMessages } from "gt-react";
import { useContext, useRef, useState, useSyncExternalStore } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { defaultSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/environments/environments";
import {
  exodusStreams,
  useExodusDomainProjection,
  useExodusObservationProjection,
  useExodusPhysicalResource,
} from "~/environments/exodus";
import { updateClientSettings, useClientSettings } from "~/environments/settings/clientSettings";
import { useAtomCommand } from "~/rpc/atomHooks";
import { X } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { ActivityFeedWorkspace, type ActivityFeedWorkspaceStatus } from "./ActivityFeedWorkspace";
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
}: ViewProps<"activity-feed">) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const registry = useContext(RegistryContext) ?? appAtomRegistry;
  const environmentId = usePrimaryEnvironmentId();

  const observationInput = {
    ...(resource.filter.subscriptionId === undefined
      ? {}
      : { subscriptionId: resource.filter.subscriptionId }),
    ...(resource.filter.botId === undefined ? {} : { botId: resource.filter.botId }),
  };

  const domain = useExodusDomainProjection(environmentId);
  const observation = useExodusObservationProjection(environmentId, observationInput);
  const physicalResource = useExodusPhysicalResource(environmentId);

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

  const projection = projectActivityFeed({
    domainState: domain.state,
    observationState: observation.state,
    physicalResource,
    filter: resource.filter,
    alertPreferences,
    resolve,
    locale,
  });

  let status: ActivityFeedWorkspaceStatus;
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

  const openResolvedResource = (target: ResourceRef, context: InspectContext) => {
    if (target.kind === "conversation") {
      defaultInteractionTargetStore.setExplicitTarget(
        { conversationId: target.conversationId },
        "user-select",
      );
      defaultSpaceStore.openResourceInTemporaryLayer(target, { label: context.title });
      return;
    }
    const opened = defaultSpaceStore.openResourceInTemporaryLayer(target, {
      label: context.title,
    });
    if (!opened) {
      setInspectNotice(
        gt("Source reference ready ({source}): {title}", {
          source: context.sourceLabel,
          title: context.title,
        }),
      );
    }
  };

  const handleInspectTarget = async (target: ResourceRef, context: InspectContext) => {
    const attempt = ++inspectAttempt.current;
    setInspectNotice(null);
    setInspectFailure(null);
    if (!requiresServerResourceResolution(target)) {
      openResolvedResource(target, context);
      return;
    }

    const fail = () => setInspectFailure({ environmentId, target, context });
    if (environmentId === null) {
      fail();
      return;
    }
    const isCurrent = () =>
      attempt === inspectAttempt.current && readPrimaryEnvironmentId() === environmentId;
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
    if (defaultSpaceStore.openResourceInTemporaryLayer(route.resource, { label: context.title })) {
      return;
    }
    if (route.workItemId !== undefined) {
      openResolvedResource(
        { kind: "background-work", filter: { workItemId: route.workItemId } },
        context,
      );
      return;
    }
    if (route.ruleId !== undefined) {
      openResolvedResource({ kind: "automation", ruleId: route.ruleId }, context);
      return;
    }
    if (route.conversationId !== undefined) {
      openResolvedResource(
        { kind: "conversation", conversationId: route.conversationId, presentation: "timeline" },
        context,
      );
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
        onChangeAlertIntensity={(sourceId, intensity) => {
          defaultActivityAlertPreferencesStore.setIntensity(sourceId, intensity);
          if (intensity === "system_notification" && !systemNotificationsEnabled) {
            void updateClientSettings({
              notificationMode:
                notificationMode === "sound" ? "notifications-and-sound" : "notifications",
            });
          }
        }}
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
