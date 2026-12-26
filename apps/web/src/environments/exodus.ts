import { useAtomValue } from "@effect/atom-react";
import {
  selectPhysicalResourceWaitSummary,
  type PhysicalResourceWaitSummary,
} from "@exodus/client-runtime/host";
import {
  emptyObservationProjectionState,
  sameObservationRecords,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  currentBindingKey,
  emptyDomainProjectionState,
  getExodusEnvironmentStreams,
  sameDomainRecords,
  selectThreadQueueRuns,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { AtomCommandOptions } from "@exodus/client-runtime/transport/rpc";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  RequestId,
  type BindingId,
  type BotId,
  type ConversationId,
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
import { appAtomRegistry } from "../rpc/atomRegistry";

export const exodusStreams = getExodusEnvironmentStreams(connectionAtomRuntime);

export type ExodusProjectionStatus<T> =
  | { readonly status: "idle"; readonly state: T; readonly error: null }
  | { readonly status: "loading"; readonly state: T; readonly error: null }
  | { readonly status: "syncing"; readonly state: T; readonly error: null }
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

function isProjectionSyncing(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as {
    readonly replaying?: unknown;
    readonly resync?: unknown;
    readonly pendingSnapshot?: unknown;
  };
  return (
    candidate.replaying === true ||
    (candidate.resync !== undefined && candidate.resync !== null) ||
    (candidate.pendingSnapshot !== undefined && candidate.pendingSnapshot !== null)
  );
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
        status: isProjectionSyncing(result.value) ? "syncing" : "ready",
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

export function exodusDomainProjectionAtom(environmentId: EnvironmentId) {
  return exodusStreams.domainProjection({ environmentId, input: EMPTY_INPUT });
}

/** The latest projection, for handlers that act on what exists when they run. */
export function readExodusDomainProjection(environmentId: EnvironmentId): DomainProjectionState {
  return mapAsyncResultToProjectionStatus(
    appAtomRegistry.get(exodusDomainProjectionAtom(environmentId)),
    emptyDomainProjectionState,
  ).state;
}

// Projection records are immutable, so a field is unchanged when it is the same record, the same
// records in order, or a view object whose fields are those same records and values.
function sameSliceField(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => item === right[index]);
  }
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) =>
      Object.is((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

/**
 * Per-conversation views of the domain projection. The projection changes on every delta,
 * including cursor-only ones; a slice notifies its readers only when one of its fields changes.
 */
export function makeConversationDomainSlice<A extends Readonly<Record<string, unknown>>>(
  label: string,
  select: (
    projection: ExodusProjectionStatus<DomainProjectionState>,
    conversationId: ConversationId,
  ) => A,
  comparators?: { [K in keyof A]?: (left: A[K], right: A[K]) => boolean },
) {
  const family = Atom.family((key: string) => {
    const { environmentId, conversationId } = JSON.parse(key) as {
      readonly environmentId: EnvironmentId;
      readonly conversationId: ConversationId;
    };
    return Atom.make((get) =>
      select(
        mapAsyncResultToProjectionStatus(
          get(exodusDomainProjectionAtom(environmentId)),
          emptyDomainProjectionState,
        ),
        conversationId,
      ),
    ).pipe(
      Atom.withEquality<A>((left, right) =>
        (Object.keys(left) as Array<keyof A>).every((field) =>
          (comparators?.[field] ?? sameSliceField)(left[field], right[field]),
        ),
      ),
      Atom.setIdleTTL(0),
      Atom.withLabel(`${label}:${key}`),
    );
  });
  return (environmentId: EnvironmentId, conversationId: ConversationId) =>
    family(JSON.stringify({ environmentId, conversationId }));
}

type DomainFields = readonly (keyof DomainProjectionState)[];
type ObservationFields = readonly (keyof ObservationProjectionState)[];

export type DomainProjectionScope =
  | BotId
  | null
  | {
      readonly botId?: BotId | null | undefined;
      readonly conversationId?: ConversationId | null | undefined;
    };

function targetConversationThreadId(
  state: DomainProjectionState,
  conversationId: ConversationId,
): DomainProjectionState["bindings"][string]["threadId"] | null {
  const conversation = state.conversations[conversationId];
  if (!conversation) return null;
  if (conversation.kind === "fork") {
    const fork = state.forks[conversationId];
    const binding = fork ? state.bindings[fork.bindingId] : undefined;
    return binding?.status === "valid" ? binding.threadId : null;
  }
  if (conversation.kind === "main") {
    const current =
      state.currentBindings[currentBindingKey({ kind: "conversation", conversationId })];
    const binding = current ? state.bindings[current.bindingId] : undefined;
    return binding?.status === "valid" ? binding.threadId : null;
  }
  return null;
}

function sameConversationScopedDomain(
  a: DomainProjectionState,
  b: DomainProjectionState,
  conversationId: ConversationId,
  fields: DomainFields | null,
): boolean {
  if (a === b) return true;
  if (
    a.replaying !== b.replaying ||
    a.resync !== b.resync ||
    a.pendingSnapshot !== b.pendingSnapshot
  ) {
    return false;
  }
  const convA = a.conversations[conversationId];
  const convB = b.conversations[conversationId];
  if (convA !== convB) return false;
  if (!fields) return sameDomainRecords(a, b);
  const isRoom = convA?.kind === "room";
  const targetBotId = convA?.kind === "main" || convA?.kind === "fork" ? convA.botId : null;

  for (const field of fields) {
    if (field === "conversations") continue;
    if (!isRoom) {
      if (
        field === "rooms" ||
        field === "roomMembers" ||
        field === "roomMessages" ||
        field === "recipientDeliveries"
      ) {
        continue;
      }
      if (field === "forks") {
        if (a.forks[conversationId] !== b.forks[conversationId]) return false;
        continue;
      }
      if (field === "botReadiness" && targetBotId !== null) {
        if (a.botReadiness[targetBotId] !== b.botReadiness[targetBotId]) return false;
        continue;
      }
      if (field === "executionRuns" && targetBotId !== null) {
        const threadA = targetConversationThreadId(a, conversationId);
        const threadB = targetConversationThreadId(b, conversationId);
        if (threadA !== threadB) return false;
        if (threadA !== null) {
          if (
            !sameSliceField(selectThreadQueueRuns(a, threadA), selectThreadQueueRuns(b, threadA))
          ) {
            return false;
          }
        }
        continue;
      }
    }
    if (a[field] !== b[field]) return false;
  }
  return true;
}

const presentationDomain = Atom.family((key: string) => {
  const [environmentId, fields, botId, conversationId] = JSON.parse(key) as [
    EnvironmentId | null,
    DomainFields | null,
    BotId | null,
    ConversationId | null,
  ];
  const records =
    botId == null
      ? fields
      : fields?.filter((field) => field !== "bots" && field !== "botReadiness");
  return Atom.make((get) =>
    mapAsyncResultToProjectionStatus(
      get(environmentId === null ? IDLE_RESULT_ATOM : exodusDomainProjectionAtom(environmentId)),
      emptyDomainProjectionState,
    ),
  ).pipe(
    Atom.withEquality<ExodusProjectionStatus<DomainProjectionState>>((a, b) => {
      if (a.status !== b.status || a.error !== b.error) return false;
      if (conversationId != null) {
        return sameConversationScopedDomain(a.state, b.state, conversationId, records ?? null);
      }
      return (
        sameDomainRecords(a.state, b.state, records ?? undefined) &&
        (botId == null ||
          (a.state.bots[botId] === b.state.bots[botId] &&
            a.state.botReadiness[botId] === b.state.botReadiness[botId]))
      );
    }),
    Atom.setIdleTTL(0),
  );
});

export function useExodusDomainProjection(
  environmentId: EnvironmentId | null,
  fields?: DomainFields,
  scope?: DomainProjectionScope,
): ExodusProjectionStatus<DomainProjectionState> {
  const botId = scope == null ? null : typeof scope === "object" ? (scope.botId ?? null) : scope;
  const conversationId =
    scope != null && typeof scope === "object" ? (scope.conversationId ?? null) : null;
  return useAtomValue(
    presentationDomain(JSON.stringify([environmentId, fields ?? null, botId, conversationId])),
  );
}

// Messages on the same binding share one subscription, including across a long timeline.
const bindingOwner = Atom.family((key: string) => {
  const [environmentId, bindingId] = JSON.parse(key) as [EnvironmentId, BindingId];
  const source = presentationDomain(
    JSON.stringify([environmentId, ["bindings", "bots"], null, null]),
  );
  const owner = Atom.make((get) => {
    const { state } = get(source);
    const binding = state.bindings[bindingId];
    return { binding, bot: binding === undefined ? undefined : state.bots[binding.botId] };
  });
  return owner.pipe(Atom.withEquality<Atom.Type<typeof owner>>(sameSliceField), Atom.setIdleTTL(0));
});

export function useBindingOwner(environmentId: EnvironmentId, bindingId: BindingId) {
  return useAtomValue(bindingOwner(JSON.stringify([environmentId, bindingId])));
}

const presentationObservation = Atom.family((key: string) => {
  const [environmentId, input, fields] = JSON.parse(key) as [
    EnvironmentId | null,
    { readonly subscriptionId?: ObservationSubscriptionId; readonly botId?: BotId },
    ObservationFields | null,
  ];
  return Atom.make((get) =>
    mapAsyncResultToProjectionStatus(
      get(
        environmentId === null
          ? IDLE_RESULT_ATOM
          : exodusStreams.observationProjection({ environmentId, input }),
      ),
      emptyObservationProjectionState,
    ),
  ).pipe(
    Atom.withEquality<ExodusProjectionStatus<ObservationProjectionState>>(
      (a, b) =>
        a.status === b.status &&
        a.error === b.error &&
        sameObservationRecords(a.state, b.state, fields ?? undefined),
    ),
    Atom.setIdleTTL(0),
  );
});

export function useExodusObservationProjection(
  environmentId: EnvironmentId | null,
  input?: {
    readonly subscriptionId?: ObservationSubscriptionId | undefined;
    readonly botId?: BotId | undefined;
  },
  fields?: ObservationFields,
): ExodusProjectionStatus<ObservationProjectionState> {
  const normalizedInput = normalizeObservationInput(input);
  return useAtomValue(
    presentationObservation(JSON.stringify([environmentId, normalizedInput, fields ?? null])),
  );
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
  const waitSummary = useExodusPhysicalResourceWaitSummary(environmentId);
  const hostResources = {
    ...admission,
    state: admission.state?.hostResources ?? null,
  };
  return {
    admission,
    hostResources,
    telemetry: { status: "idle", state: null, error: null },
    waitSummary,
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
