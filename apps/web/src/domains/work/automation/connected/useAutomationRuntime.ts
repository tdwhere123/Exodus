import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Cause from "effect/Cause";
import { msg, useMessages } from "gt-react";

import { useProjects } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/environments/exodus";
import type { AutomationProjectOption } from "./automationProjection";

export interface ConnectedAutomationRuntimeOverrides {
  readonly domainState?: DomainProjectionState | undefined;
  readonly observationState?: ObservationProjectionState | undefined;
  readonly projects?: ReadonlyArray<AutomationProjectOption> | undefined;
  readonly dispatchCommand?: ((envelope: CommandEnvelope) => Promise<unknown>) | undefined;
}

export interface ConnectedAutomationRuntime {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly projects: ReadonlyArray<AutomationProjectOption>;
  readonly liveStatus: "ready" | "loading" | "error";
  readonly liveErrorMessage: string | undefined;
  readonly dispatchCommand: (envelope: CommandEnvelope) => Promise<unknown>;
}

/** Binds live domain/observation projections and environment-scoped command dispatch with explicit test overrides. */
export function useConnectedAutomationRuntime(
  overrides: ConnectedAutomationRuntimeOverrides,
): ConnectedAutomationRuntime {
  const t = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const domainProjection = useExodusDomainProjection(
    overrides.domainState ? null : primaryEnvironmentId,
    ["bots", "rooms", "automationReports"],
  );
  const observationProjection = useExodusObservationProjection(
    overrides.observationState ? null : primaryEnvironmentId,
    undefined,
    [
      "subscriptions",
      "cursors",
      "coverageIntervals",
      "rules",
      "deliveries",
      "automationGrants",
      "disclosureGrants",
    ],
  );
  const rawDispatch = useExodusDispatchCommand();
  const allProjects = useProjects();

  const domainState = overrides.domainState ?? domainProjection.state ?? emptyDomainProjectionState;
  const observationState =
    overrides.observationState ?? observationProjection.state ?? emptyObservationProjectionState;

  const projects: ReadonlyArray<AutomationProjectOption> =
    overrides.projects ??
    allProjects
      .filter(
        (project) =>
          (primaryEnvironmentId === null || project.environmentId === primaryEnvironmentId) &&
          project.isScratch !== true,
      )
      .map((project) => ({ id: project.id, title: project.title, isScratch: project.isScratch }));

  const liveStatus: "ready" | "loading" | "error" =
    overrides.domainState || overrides.observationState
      ? "ready"
      : domainProjection.status === "error" || observationProjection.status === "error"
        ? "error"
        : domainProjection.status === "loading" || observationProjection.status === "loading"
          ? "loading"
          : "ready";

  const liveErrorMessage =
    liveStatus === "error"
      ? t(msg("Failed to load automations from host environment."))
      : undefined;

  const dispatchCommand =
    overrides.dispatchCommand ??
    ((envelope: CommandEnvelope) => {
      if (primaryEnvironmentId === null) {
        return Promise.resolve({
          _tag: "Failure" as const,
          cause: Cause.fail(new Error(t(msg("Host environment is not connected.")))),
        });
      }
      return rawDispatch(primaryEnvironmentId, envelope);
    });

  return {
    domainState,
    observationState,
    projects,
    liveStatus,
    liveErrorMessage,
    dispatchCommand,
  };
}
