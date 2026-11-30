import { RegistryContext } from "@effect/atom-react";
import {
  makeMilestoneDeepLinkOpenRequest,
  requiresServerResourceResolution,
} from "@exodus/client-runtime/protocol/resource-ref";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useGT, useLocale, useMessages } from "gt-react";
import { useContext, useState, useSyncExternalStore } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { defaultSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  exodusStreams,
  useExodusDomainProjection,
  useExodusObservationProjection,
  useExodusPhysicalResource,
} from "~/state/exodus";
import { useAtomCommand } from "~/state/use-atom-command";
import { ActivityFeedWorkspace, type ActivityFeedWorkspaceStatus } from "./ActivityFeedWorkspace";
import { defaultActivityAlertPreferencesStore, projectActivityFeed } from "./activityProjection";

function formatProjectionError(error: unknown): string | null {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return null;
}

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

  const runObservationSnapshot = useAtomCommand(exodusStreams.observationSnapshot, {
    reportFailure: false,
  });
  const runOpenDeepLink = useAtomCommand(exodusStreams.openDeepLink, {
    reportFailure: false,
  });

  const [inspectNotice, setInspectNotice] = useState<string | null>(null);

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
    setInspectNotice(null);
    registry.refresh(
      exodusStreams.observationProjection({ environmentId, input: observationInput }),
    );
    void runObservationSnapshot({ environmentId, input: { subscriptionId } });
  };

  const openResolvedResource = (
    target: ResourceRef,
    context: { readonly title: string; readonly sourceLabel: string },
  ) => {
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

  const handleInspectTarget = (
    target: ResourceRef,
    context: { readonly title: string; readonly sourceLabel: string },
  ) => {
    setInspectNotice(null);
    if (environmentId !== null && requiresServerResourceResolution(target)) {
      void runOpenDeepLink({
        environmentId,
        input: makeMilestoneDeepLinkOpenRequest(target),
      }).then((result) => {
        if (result._tag !== "Success") {
          openResolvedResource(target, context);
          return;
        }
        if (result.value.status === "denied") {
          setInspectNotice(gt("Access to this source is currently unavailable."));
          return;
        }
        const route = result.value.route;
        if (
          defaultSpaceStore.openResourceInTemporaryLayer(route.resource, { label: context.title })
        ) {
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
            {
              kind: "conversation",
              conversationId: route.conversationId,
              presentation: "timeline",
            },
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
      });
      return;
    }
    openResolvedResource(target, context);
  };

  return (
    <ActivityFeedWorkspace
      alertPreferences={alertPreferences}
      emptyDescription={
        environmentId === null
          ? gt("Connect an environment to view background work, automations, and events.")
          : null
      }
      errorMessage={errorMessage}
      inspectNotice={inspectNotice}
      onChangeAlertIntensity={(sourceId, intensity) =>
        defaultActivityAlertPreferencesStore.setIntensity(sourceId, intensity)
      }
      onDismissInspectNotice={() => setInspectNotice(null)}
      onInspectTarget={handleInspectTarget}
      onRefreshAll={environmentId === null ? undefined : handleRefreshAll}
      onRefreshSubscription={environmentId === null ? undefined : handleRefreshSubscription}
      onResetAlertPreferences={() => defaultActivityAlertPreferencesStore.resetAll()}
      onRetry={environmentId === null ? undefined : handleRefreshAll}
      projection={projection}
      status={status}
      visible={visible}
    />
  );
}
