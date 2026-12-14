import { useAtomValue } from "@effect/atom-react";
import {
  selectPhysicalResourceWaitSummary,
  type PhysicalResourceWaitSummary,
} from "@exodus/client-runtime/host";
import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  getExodusEnvironmentStreams,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { AtomCommandOptions } from "@exodus/client-runtime/transport/rpc";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  RequestId,
  type BotId,
  type EnvironmentId,
  type ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { randomUUID } from "~/host/identity/clientIds";
import { useAtomCommand } from "../rpc/atomHooks";

export const exodusStreams = getExodusEnvironmentStreams(connectionAtomRuntime);

export type ExodusProjectionStatus<T> =
  | { readonly status: "idle"; readonly state: T; readonly error: null }
  | { readonly status: "loading"; readonly state: T; readonly error: null }
  | { readonly status: "ready"; readonly state: T; readonly error: null }
  | { readonly status: "error"; readonly state: T; readonly error: unknown };

export interface ExodusPhysicalResourceState {
  readonly admission: ExodusProjectionStatus<PhysicalResourceAdmissionProjectionSnapshotSchema | null>;
  readonly hostResources: ExodusProjectionStatus<HostResourcesSnapshot | null>;
  readonly telemetry: ExodusProjectionStatus<ResourceTelemetrySnapshot | null>;
  readonly waitSummary: PhysicalResourceWaitSummary;
}

const EMPTY_INPUT: Record<string, never> = {};

const IDLE_RESULT_ATOM = Atom.make(AsyncResult.initial<never, never>(false)).pipe(
  Atom.withLabel("web-exodus:idle"),
);

function normalizeObservationInput(input?: {
  readonly subscriptionId?: ObservationSubscriptionId | undefined;
  readonly botId?: BotId | undefined;
}): { readonly subscriptionId?: ObservationSubscriptionId; readonly botId?: BotId } {
  if (input === undefined) return EMPTY_INPUT;
  if (input.subscriptionId === undefined && input.botId === undefined) return EMPTY_INPUT;
  return {
    ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
    ...(input.botId === undefined ? {} : { botId: input.botId }),
  };
}

export function mapAsyncResultToProjectionStatus<T, E = unknown>(
  result: AsyncResult.AsyncResult<T, E>,
  emptyState: T,
): ExodusProjectionStatus<T> {
  switch (result._tag) {
    case "Initial":
      return {
        status: result.waiting ? "loading" : "idle",
        state: emptyState,
        error: null,
      };
    case "Success":
      return {
        status: "ready",
        state: result.value,
        error: null,
      };
    case "Failure":
      return {
        status: "error",
        state: Option.match(result.previousSuccess, {
          onNone: () => emptyState,
          onSome: (previous) => previous.value,
        }),
        error: Cause.squash(result.cause),
      };
  }
}

export function useExodusDomainProjection(
  environmentId: EnvironmentId | null,
): ExodusProjectionStatus<DomainProjectionState> {
  const result = useAtomValue(
    environmentId === null
      ? IDLE_RESULT_ATOM
      : exodusStreams.domainProjection({ environmentId, input: EMPTY_INPUT }),
  );
  return mapAsyncResultToProjectionStatus(result, emptyDomainProjectionState);
}

export function useExodusObservationProjection(
  environmentId: EnvironmentId | null,
  input?: {
    readonly subscriptionId?: ObservationSubscriptionId | undefined;
    readonly botId?: BotId | undefined;
  },
): ExodusProjectionStatus<ObservationProjectionState> {
  const normalizedInput = normalizeObservationInput(input);
  const result = useAtomValue(
    environmentId === null
      ? IDLE_RESULT_ATOM
      : exodusStreams.observationProjection({ environmentId, input: normalizedInput }),
  );
  return mapAsyncResultToProjectionStatus(result, emptyObservationProjectionState);
}

export function useExodusPhysicalResourceAdmission(
  environmentId: EnvironmentId | null,
): ExodusProjectionStatus<PhysicalResourceAdmissionProjectionSnapshotSchema | null> {
  const result = useAtomValue(
    environmentId === null
      ? IDLE_RESULT_ATOM
      : exodusStreams.physicalResource({ environmentId, input: EMPTY_INPUT }),
  );
  return mapAsyncResultToProjectionStatus<PhysicalResourceAdmissionProjectionSnapshotSchema | null>(
    result,
    null,
  );
}

export function useExodusHostResources(
  environmentId: EnvironmentId | null,
): ExodusProjectionStatus<HostResourcesSnapshot | null> {
  const result = useAtomValue(
    environmentId === null
      ? IDLE_RESULT_ATOM
      : exodusStreams.hostResources({ environmentId, input: EMPTY_INPUT }),
  );
  return mapAsyncResultToProjectionStatus<HostResourcesSnapshot | null>(result, null);
}

export function useExodusResourceTelemetry(
  environmentId: EnvironmentId | null,
): ExodusProjectionStatus<ResourceTelemetrySnapshot | null> {
  const result = useAtomValue(
    environmentId === null
      ? IDLE_RESULT_ATOM
      : exodusStreams.resourceTelemetry({ environmentId, input: EMPTY_INPUT }),
  );
  return mapAsyncResultToProjectionStatus<ResourceTelemetrySnapshot | null>(result, null);
}

function samePhysicalResourceWaitSummary(
  left: PhysicalResourceWaitSummary,
  right: PhysicalResourceWaitSummary,
): boolean {
  return (
    left.status === right.status &&
    left.containment === right.containment &&
    left.memoryDomain === right.memoryDomain &&
    left.freshnessStatus === right.freshnessStatus &&
    left.availableBytes === right.availableBytes &&
    left.totalBytes === right.totalBytes &&
    left.limitingHeadroomBytes === right.limitingHeadroomBytes &&
    left.cpuUtilization === right.cpuUtilization &&
    left.cpuQuotaPercent === right.cpuQuotaPercent &&
    left.trackedProcessCount === right.trackedProcessCount
  );
}

const IDLE_WAIT_SUMMARY = selectPhysicalResourceWaitSummary(null, null);
const IDLE_WAIT_SUMMARY_ATOM = Atom.make(IDLE_WAIT_SUMMARY).pipe(
  Atom.withLabel("web-exodus-wait-summary:idle"),
);

const physicalResourceWaitSummaryAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): PhysicalResourceWaitSummary => {
    const admission =
      mapAsyncResultToProjectionStatus<PhysicalResourceAdmissionProjectionSnapshotSchema | null>(
        get(exodusStreams.physicalResource({ environmentId, input: EMPTY_INPUT })),
        null,
      );
    // Its authoritative admission projection already includes the Host snapshot.
    // A conversation does not need to retain native per-process telemetry.
    const next = selectPhysicalResourceWaitSummary(admission.state?.hostResources ?? null, null);
    const previous = Option.getOrNull(get.self<PhysicalResourceWaitSummary>());
    return previous !== null && samePhysicalResourceWaitSummary(previous, next) ? previous : next;
  }).pipe(Atom.withLabel(`web-exodus-wait-summary:${environmentId}`)),
);

export function useExodusPhysicalResourceWaitSummary(
  environmentId: EnvironmentId | null,
): PhysicalResourceWaitSummary {
  return useAtomValue(
    environmentId !== null
      ? physicalResourceWaitSummaryAtomFamily(environmentId)
      : IDLE_WAIT_SUMMARY_ATOM,
  );
}

/** Receives existing admission updates without starting process diagnostics. */
export function useExodusPassivePhysicalResource(
  environmentId: EnvironmentId | null,
): ExodusPhysicalResourceState {
  const admission = useExodusPhysicalResourceAdmission(environmentId);
  const hostResources = {
    ...admission,
    state: admission.state?.hostResources ?? null,
  };
  return {
    admission,
    hostResources,
    telemetry: { status: "idle", state: null, error: null },
    waitSummary: selectPhysicalResourceWaitSummary(hostResources.state, null),
  };
}

export function useExodusPhysicalResource(
  environmentId: EnvironmentId | null,
): ExodusPhysicalResourceState {
  const admission = useExodusPhysicalResourceAdmission(environmentId);
  const hostResources = useExodusHostResources(environmentId);
  const telemetry = useExodusResourceTelemetry(environmentId);
  const effectiveHostResources = hostResources.state ?? admission.state?.hostResources ?? null;

  return {
    admission,
    hostResources,
    telemetry,
    waitSummary: selectPhysicalResourceWaitSummary(effectiveHostResources, telemetry.state),
  };
}

export function useExodusDispatchCommand(options?: string | Omit<AtomCommandOptions, "signal">) {
  const run = useAtomCommand(exodusStreams.dispatchCommand, options);
  return (
    environmentId: EnvironmentId,
    envelope: CommandEnvelope,
    call?: Pick<AtomCommandOptions, "signal">,
  ) =>
    call === undefined
      ? run({ environmentId, input: envelope })
      : run({ environmentId, input: envelope }, call);
}

export function newExodusRequestId(): RequestId {
  return RequestId.make(randomUUID());
}
