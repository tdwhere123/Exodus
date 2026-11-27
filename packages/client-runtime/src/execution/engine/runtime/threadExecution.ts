import {
  latestExecutedRun,
  latestRootProviderFailure,
  latestRootProviderFailureItem,
  latestUnheldRun,
  threadErrorSummary,
  usageLimitRunPresentedAsLatest,
} from "@exodus/shared/orchestrationV2ThreadError";
import {
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  latestProviderTurnForAttempt,
  PROVIDER_DISPLAY_NAMES,
  orchestrationV2RunWorkStartedAt,
  type ModelSelection,
  type OrchestrationV2ProviderSession,
  type ProviderOptionDescriptor,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ServerProvider, ServerProviderModel } from "@exodus/contracts/host";
import type { RunId } from "@exodus/contracts/protocol/identity";
import {
  backgroundWorkHoldsCompletion,
  derivePendingBackgroundWork,
} from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import {
  DEFAULT_VARIANT_CHOICE_ID,
  getModelSelectionStringOptionValue,
  getProviderOptionCurrentLabel,
  getProviderOptionStatedValue,
  resolveSelectableModel,
  withLegacyUltracodeEffort,
} from "@exodus/shared/model";
import { unsentManualContinuationSource } from "@exodus/shared/orchestrationV2ManualContinuation";
import { formatDuration } from "@exodus/shared/orchestrationTiming";
import { REASONING_EFFORT_OPTION_IDS } from "../../provider/modelTraits.ts";
import * as DateTime from "effect/DateTime";

import {
  type ThreadRunSummary,
  type ThreadRuntimeSummary,
  type ThreadStructure,
  type ThreadStructureRuntime,
} from "../projection/models.ts";
import { mFallback, msg } from "gt-i18n";
import { markedTextEnglish } from "../../../host/diagnostics/translatable.ts";
import type { MFunctionType } from "gt-i18n/types";

const ACTIVITY_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);
export const INTERRUPTIBLE_RUN_STATUSES = new Set(["preparing", "starting", "running"]);
// Preparing runs show their workspace setup instead.
const PROVIDER_STARTING_RUN_STATUSES = new Set(["starting", "running"]);

const EMPTY_EXTENSION_STATUSES: NonNullable<OrchestrationV2ProviderSession["extensionStatuses"]> =
  [];

/** Only the selected provider's current session can supply transient extension status. */
export function deriveProviderExtensionStatuses(
  projection:
    | (Pick<ThreadStructure, "thread"> & {
        readonly providerThreads: ReadonlyArray<
          Pick<
            ThreadStructure["providerThreads"][number],
            "id" | "providerSessionId" | "providerInstanceId"
          >
        >;
        readonly providerSessions: ReadonlyArray<
          Pick<
            OrchestrationV2ProviderSession,
            "id" | "providerInstanceId" | "status" | "extensionStatuses"
          >
        >;
      })
    | null,
) {
  if (projection === null) return EMPTY_EXTENSION_STATUSES;
  const instanceId = projection.thread.modelSelection.instanceId;
  const activeThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  if (activeThread !== undefined && activeThread.providerInstanceId !== instanceId)
    return EMPTY_EXTENSION_STATUSES;
  const session = projection.providerSessions.findLast(
    (session) =>
      session.providerInstanceId === instanceId &&
      (activeThread === undefined || session.id === activeThread.providerSessionId),
  );
  return session === undefined || session.status === "stopped"
    ? EMPTY_EXTENSION_STATUSES
    : (session.extensionStatuses ?? EMPTY_EXTENSION_STATUSES);
}

function latestMatchingRun(
  projection: ThreadStructure,
  predicate: (run: OrchestrationV2ThreadProjection["runs"][number]) => boolean,
): OrchestrationV2ThreadProjection["runs"][number] | null {
  return projection.runs.reduce<OrchestrationV2ThreadProjection["runs"][number] | null>(
    (latest, candidate) =>
      predicate(candidate) && (latest === null || candidate.ordinal > latest.ordinal)
        ? candidate
        : latest,
    null,
  );
}

function providerStarting(
  projection: ThreadStructure,
  run: OrchestrationV2ThreadProjection["runs"][number],
): Pick<ThreadRunSummary, "providerStartingLabel" | "providerStartingLabelMsg"> {
  const driver = projection.providerSessions.findLast(
    (session) => session.providerInstanceId === run.providerInstanceId,
  )?.driver;
  const name = driver === undefined ? undefined : PROVIDER_DISPLAY_NAMES[driver];
  const label =
    name === undefined
      ? msg("Starting", { $context: "a provider is launching" })
      : msg("Starting {provider}", { provider: name });
  return { providerStartingLabel: markedTextEnglish([label]), providerStartingLabelMsg: label };
}

function summarizeThreadRun(
  projection: ThreadStructure,
  run: OrchestrationV2ThreadProjection["runs"][number],
): ThreadRunSummary {
  const turnStatus = ACTIVITY_RUN_STATUSES.has(run.status)
    ? latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.status
    : undefined;
  return {
    runId: run.id,
    status: run.status,
    requestedAt: DateTime.formatIso(run.requestedAt),
    startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
    completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
    assistantMessageId:
      projection.messages.findLast(
        (message) => message.runId === run.id && message.role === "assistant",
      )?.id ?? null,
    // A run counts as running before its provider opens; until a turn appears,
    // the provider can still be launching for minutes.
    ...(turnStatus === undefined
      ? PROVIDER_STARTING_RUN_STATUSES.has(run.status)
        ? providerStarting(projection, run)
        : {}
      : turnStatus === "pending" || turnStatus === "running"
        ? {}
        : { turnEnded: true }),
    ...(run.sourcePlanRef === undefined ? {} : { sourcePlanRef: run.sourcePlanRef }),
  };
}

function presentedUsageLimitRun(
  projection: ThreadStructure,
): OrchestrationV2ThreadProjection["runs"][number] | null {
  const providerSession = projection.providerSessions.findLast(
    (session) => session.providerInstanceId === projection.thread.providerInstanceId,
  );
  return usageLimitRunPresentedAsLatest(
    projection.runs,
    projection.turnItems,
    providerSession?.lastError ?? null,
  );
}

export function presentedLatestRun(
  projection: ThreadStructure,
): OrchestrationV2ThreadProjection["runs"][number] | null {
  return presentedUsageLimitRun(projection) ?? latestUnheldRun(projection.runs);
}

export function deriveLatestThreadRun(projection: ThreadStructure): ThreadRunSummary | null {
  const run = presentedLatestRun(projection);
  return run === null ? null : summarizeThreadRun(projection, run);
}

export function deriveThreadActivityRun(projection: ThreadStructure): ThreadRunSummary | null {
  const run =
    latestMatchingRun(projection, (candidate) => ACTIVITY_RUN_STATUSES.has(candidate.status)) ??
    presentedLatestRun(projection);
  return run === null ? null : summarizeThreadRun(projection, run);
}

/**
 * Provider-native subagent threads never get app runs: their work is a runless
 * root turn whose status follows the subagent.
 */
export function deriveRunlessWorkStartedAt(projection: ThreadStructure): string | null {
  const status = deriveProviderSubagentStatus(projection);
  return status !== null && isOrchestrationV2WorkActive(status.status) ? status.startedAt : null;
}

export interface ProviderSubagentStatus {
  readonly status: OrchestrationV2ExecutionNode["status"];
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export function deriveProviderSubagentStatus(
  projection: ThreadStructure,
): ProviderSubagentStatus | null {
  if (!isProviderNativeSubagentThread(projection.thread)) return null;
  const node = projection.nodes.findLast(
    (candidate) => candidate.kind === "root_turn" && candidate.runId === null,
  );
  if (node === undefined) return null;
  return {
    status: node.status,
    startedAt: node.startedAt === null ? null : DateTime.formatIso(node.startedAt),
    completedAt: node.completedAt === null ? null : DateTime.formatIso(node.completedAt),
  };
}

export function deriveReportedModelSelection(projection: ThreadStructure): ModelSelection | null {
  const providerThread = projection.providerThreads.find(
    (candidate) =>
      candidate.id === projection.thread.activeProviderThreadId &&
      candidate.providerInstanceId === projection.thread.modelSelection.instanceId,
  );
  return providerThread?.nativeMetadata?.modelSelection ?? null;
}

export function formatModelSelectionEffort(
  selection: ModelSelection,
  models: ReadonlyArray<ServerProviderModel> = [],
  reportedSelection?: ModelSelection | null,
): string | null {
  const caps = models.find((model) => model.slug === selection.model)?.capabilities;
  if (!caps) return null;
  const options = withLegacyUltracodeEffort(caps.optionDescriptors, selection.options);
  const current = options ? { ...selection, options } : selection;
  const selectDescriptors = (caps.optionDescriptors ?? []).filter(
    (candidate) => candidate.type === "select",
  );
  const reasoningDescriptors = [
    ...selectDescriptors.filter((candidate) => candidate.role === "reasoning"),
    ...REASONING_EFFORT_OPTION_IDS.flatMap((id) => {
      const descriptor = selectDescriptors.find(
        (candidate) => candidate.id === id && candidate.role !== "reasoning",
      );
      return descriptor ? [descriptor] : [];
    }),
  ];
  for (const descriptor of reasoningDescriptors) {
    const value = getProviderOptionStatedValue(descriptor.id, current, reportedSelection);
    if (value === undefined && descriptor.id !== "variant") continue;
    if (typeof value === "boolean") continue;
    // Bypass picker normalization so an obsolete choice cannot become a catalog default.
    const label = getProviderOptionCurrentLabel(
      { ...descriptor, currentValue: value },
      current,
      reportedSelection,
    );
    if (label) return label;
  }
  return null;
}

/** A reported model the picker catalog does not know, such as `claude-opus-5[1m]`, keeps its raw effort. */
export function formatSubagentEffort(input: {
  readonly modelSlug: string | null;
  readonly modelSelection: ModelSelection | undefined;
  readonly provider: Pick<ServerProvider, "driver" | "models"> | undefined;
}): string | null {
  const { modelSlug, modelSelection: selection, provider } = input;
  if (!provider || !selection || !modelSlug) return null;
  const selectionSlug =
    resolveSelectableModel(provider.driver, selection.model, provider.models) ??
    selection.model.trim();
  if (selectionSlug !== modelSlug) return null;
  if (provider.models.some((model) => model.slug === modelSlug)) {
    return formatModelSelectionEffort({ ...selection, model: modelSlug }, provider.models);
  }
  return readSelectedEffortValue(selection);
}

/** The raw saved effort, preferring the option the model marks as its reasoning control. */
export function readSelectedEffortValue(
  selection: ModelSelection | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> = [],
): string | null {
  const ids = [
    ...descriptors.flatMap((descriptor) =>
      descriptor.type === "select" && descriptor.role === "reasoning" ? [descriptor.id] : [],
    ),
    ...REASONING_EFFORT_OPTION_IDS,
  ];
  return (
    ids
      .map((id) => getModelSelectionStringOptionValue(selection, id))
      .find((value) => value && value !== DEFAULT_VARIANT_CHOICE_ID) ?? null
  );
}

const SUBAGENT_STATUS_LABELS: Record<OrchestrationV2ExecutionNode["status"], string> = {
  idle: msg("Idle"),
  pending: msg("Working"),
  running: msg("Working"),
  waiting: msg("Waiting"),
  completed: msg("Completed"),
  interrupted: msg("Interrupted"),
  failed: msg("Failed"),
  cancelled: msg("Cancelled"),
  rolled_back: msg("Cancelled"),
};

export function formatProviderSubagentStatus(
  status: ProviderSubagentStatus | null,
  nowMs: number,
  resolve: MFunctionType = mFallback,
): string {
  if (status === null) return resolve(msg("Starting"));
  const label = resolve(SUBAGENT_STATUS_LABELS[status.status]);
  const live = isOrchestrationV2WorkActive(status.status);
  if (!live && status.status !== "completed") return label;
  const start = status.startedAt === null ? Number.NaN : Date.parse(status.startedAt);
  const end = live
    ? nowMs
    : status.completedAt === null
      ? Number.NaN
      : Date.parse(status.completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return label;
  const elapsed = formatDuration(Math.max(1_000, Math.floor((end - start) / 1_000) * 1_000));
  return live
    ? resolve(msg("{label} {elapsed}", { label, elapsed }))
    : resolve(msg("{label} in {elapsed}", { label, elapsed }));
}

export function deriveResumableRunId(
  projection: Pick<
    ThreadStructure,
    "runs" | "turnItems" | "attempts" | "providerTurns" | "providerThreads" | "providerSessions"
  > &
    Partial<Pick<ThreadStructure, "thread">>,
  runtime: Pick<ThreadStructureRuntime, "lastErrorClass"> | null,
): RunId | null {
  const run = latestExecutedRun(projection.runs);
  const resumable =
    run?.status === "interrupted" ||
    (run?.status === "failed" &&
      runtime?.lastErrorClass === "usage_limit" &&
      latestRootProviderFailure(run, projection.turnItems)?.class === "usage_limit");
  if (!resumable || projection.thread?.queuePause?.hold != null) return null;
  // Without native resume the server can only resend a message the provider never received.
  if (
    runProviderSession(projection, run)?.capabilities.turns.supportsNativeResume === false &&
    unsentManualContinuationSource({ manualContinuationOfRunId: run.id }, projection) === undefined
  ) {
    return null;
  }
  return run.id;
}

function runProviderSession(
  projection: Pick<ThreadStructure, "providerThreads" | "providerSessions">,
  run: ThreadStructure["runs"][number],
) {
  const sessionId = projection.providerThreads.find(
    (thread) => thread.id === run.providerThreadId,
  )?.providerSessionId;
  return sessionId == null
    ? projection.providerSessions.findLast(
        (session) => session.providerInstanceId === run.providerInstanceId,
      )
    : projection.providerSessions.find((session) => session.id === sessionId);
}

/**
 * Whether Resume can start: the run's continuation, else the held queue. The server refuses that
 * continuation while any request is pending, so the queue must not be released in its place.
 */
export function canResumeThread(
  projection: Pick<ThreadStructure, "runtimeRequests">,
  resumableRunId: RunId | null,
  queueHeld: boolean,
): boolean {
  if (resumableRunId === null) return queueHeld;
  return !projection.runtimeRequests.some((request) => request.status === "pending");
}

export function deriveThreadRuntime(
  projection: ThreadStructure & Pick<OrchestrationV2ThreadProjection, "updatedAt">,
): ThreadRuntimeSummary | null {
  const runtime = deriveThreadStructureRuntime(projection);
  return runtime === null
    ? null
    : { ...runtime, updatedAt: DateTime.formatIso(projection.updatedAt) };
}

/** The runtime summary a thread's structure determines: all of it but `updatedAt`. */
export function deriveThreadStructureRuntime(
  projection: ThreadStructure,
): ThreadStructureRuntime | null {
  const latestRun = deriveLatestThreadRun(projection);
  const providerSession = projection.providerSessions.findLast(
    (session) => session.providerInstanceId === projection.thread.providerInstanceId,
  );
  const usageLimitedRun = presentedUsageLimitRun(projection);
  const latestRunProjection = presentedLatestRun(projection);
  const activityRun = deriveThreadActivityRun(projection);
  const liveActivityRun = latestMatchingRun(projection, (run) =>
    ACTIVITY_RUN_STATUSES.has(run.status),
  );
  const backgroundWorkHoldsRun = backgroundWorkHoldsCompletion(
    derivePendingBackgroundWork({
      latestRun: latestRunProjection,
      providerThreads: projection.providerThreads,
      turnItems: projection.turnItems,
      activeProviderThreadId: projection.thread.activeProviderThreadId,
      runs: projection.runs,
      pullRequests: projection.thread.pullRequests,
    }),
  );
  // A pull request watch can hold a thread that never ran.
  if (latestRun === null && !backgroundWorkHoldsRun) return null;
  const activeRunId =
    latestMatchingRun(projection, (run) => INTERRUPTIBLE_RUN_STATUSES.has(run.status))?.id ?? null;
  const failureItem = latestRootProviderFailureItem(latestRunProjection, projection.turnItems);
  const sessionError = providerSession?.lastError ?? null;
  return {
    status: usageLimitedRun
      ? "failed"
      : backgroundWorkHoldsRun && latestRunProjection?.status !== "failed"
        ? "idle"
        : (activityRun?.status ?? "idle"),
    activeRunId,
    activityStartedAt:
      liveActivityRun === null
        ? null
        : DateTime.formatIso(orchestrationV2RunWorkStartedAt(liveActivityRun)),
    providerInstanceId: projection.thread.providerInstanceId,
    providerName: providerSession?.driver ?? null,
    ...threadErrorSummary(failureItem?.failure ?? null, sessionError),
    lastErrorSource: threadErrorSource(failureItem, sessionError, projection),
  };
}

const isoOrEmpty = (at: DateTime.Utc | null) => (at === null ? "" : DateTime.formatIso(at));

/**
 * A session error belongs to the latest ended run, as that run's failure when the text matches.
 * Session timestamps are not used: providers rewrite them on unrelated updates.
 */
function threadErrorSource(
  failureItem: ReturnType<typeof latestRootProviderFailureItem>,
  sessionError: string | null,
  projection: Pick<ThreadStructure, "runs" | "turnItems">,
): string | null {
  const itemSource = (item: NonNullable<typeof failureItem>) =>
    `${item.id}@${isoOrEmpty(item.completedAt)}`;
  if (
    failureItem !== null &&
    (sessionError === null || sessionError === failureItem.failure.message)
  ) {
    return itemSource(failureItem);
  }
  if (sessionError === null) return null;
  let ended: ThreadStructure["runs"][number] | null = null;
  for (const run of projection.runs) {
    if (run.status !== "failed" && run.status !== "completed") continue;
    if (ended === null || run.ordinal > ended.ordinal) ended = run;
  }
  if (ended === null) return null;
  const endedFailure =
    failureItem?.runId === ended.id
      ? failureItem
      : latestRootProviderFailureItem(ended, projection.turnItems);
  return endedFailure?.failure.message === sessionError
    ? itemSource(endedFailure)
    : `${ended.id}@${isoOrEmpty(ended.completedAt)}`;
}
