import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { isUserViewed, selectCurrentWorkAttempt } from "@exodus/client-runtime/work";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2UserInputQuestion,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { Bot, WorkItemId } from "@exodus/contracts/protocol/identity";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import {
  LOCAL_TARGET_ENVIRONMENT,
  resolveWorkPlacement,
  type WorkDeliveryProjection,
  type WorkItemProjection,
} from "@exodus/contracts/work";
import { msg } from "gt-react";

import { resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { m, type MessageResolver } from "~/i18n/messages";

import type {
  WorkerIdentity,
  WorkerLocation,
  WorkerResult,
  WorkerRuntimeRequest,
  WorkerStep,
} from "../workerTypes";
import {
  projectWorkerDelegations,
  isWorkerApprovalKind,
  workerQuestionWaitsForBot,
  type ProjectedWorkerDelegation,
  type WorkerThreadDetailInput,
} from "./workerDelegationProjection";

export interface ProjectedWorkerReadOnlyView {
  readonly delegation: ProjectedWorkerDelegation;
  readonly identity: WorkerIdentity;
  readonly location: WorkerLocation;
  readonly brief: string;
  readonly restrictedReason?: string | undefined;
  readonly waitingResourceNotice?: string | undefined;
  readonly unknownOutcomeNotice?: string | undefined;
  readonly steps: ReadonlyArray<WorkerStep>;
  readonly traceSummary?: string | undefined;
  readonly requests: ReadonlyArray<WorkerRuntimeRequest>;
  readonly projectGrantRequestsById: Readonly<Record<string, ProjectGrantRequest>>;
  readonly result?: WorkerResult | undefined;
  readonly unviewedDelivery: WorkDeliveryProjection | null;
}

function resolveBotPortraitSrc(bot: Bot | undefined): string | undefined {
  return resolveNeighborPortrait(bot?.avatar, "headshot").src ?? undefined;
}

function mapTurnItemsToWorkerSteps(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  resolve: MessageResolver,
): ReadonlyArray<WorkerStep> {
  const steps: WorkerStep[] = [];
  for (const item of turnItems) {
    const status: WorkerStep["status"] =
      item.status === "running" || item.status === "pending" || item.status === "waiting"
        ? "running"
        : item.status === "failed"
          ? "error"
          : "done";
    switch (item.type) {
      case "reasoning":
        steps.push({
          id: item.id,
          kind: "thinking",
          label: resolve(msg("Reasoning")),
          ...(item.text ? { detail: item.text } : {}),
          status: item.streaming ? "running" : status,
        });
        break;
      case "command_execution":
        steps.push({
          id: item.id,
          kind: "command",
          label: item.input || resolve(msg("Ran command")),
          ...(item.executionLocation ? { executionLocation: item.executionLocation } : {}),
          ...(item.output !== undefined ? { monoOutput: item.output } : {}),
          status: item.outputIndicatesFailure ? "error" : status,
        });
        break;
      case "file_change":
        steps.push({
          id: item.id,
          kind: "edit",
          label: resolve(msg("Edited {path}", { path: item.fileName })),
          ...(item.diffStr ? { monoOutput: item.diffStr } : {}),
          status,
        });
        break;
      case "file_search":
        steps.push({
          id: item.id,
          kind: "search",
          label: item.pattern
            ? resolve(msg("Searched files: {pattern}", { pattern: item.pattern }))
            : resolve(msg("Searched files")),
          status,
        });
        break;
      case "web_search":
        steps.push({
          id: item.id,
          kind: "search",
          label: item.patterns?.length
            ? resolve(msg("Searched web: {query}", { query: item.patterns.join(", ") }))
            : resolve(msg("Searched web")),
          status,
        });
        break;
      default:
        break;
    }
  }
  return steps;
}

function formatUserInputAnswers(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  answers: OrchestrationV2RuntimeRequest["answers"],
): string | undefined {
  if (!answers) return undefined;
  const lines = questions.flatMap((question) => {
    const answer = answers[question.id];
    const entries: readonly unknown[] =
      typeof answer === "string" ? [answer] : Array.isArray(answer) ? answer : [];
    const values = entries
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .map((value) => question.options.find((option) => option.value === value)?.label ?? value);
    if (!values.length) return [];
    const text = values.join(", ");
    return questions.length > 1 ? [`${question.question}\n${text}`] : [text];
  });
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function projectWorkerRequests(input: {
  readonly workItem: WorkItemProjection;
  readonly domainState: DomainProjectionState;
  readonly threadDetail?: WorkerThreadDetailInput | undefined;
  readonly resolve: MessageResolver;
}): {
  readonly requests: ReadonlyArray<WorkerRuntimeRequest>;
  readonly projectGrantRequestsById: Readonly<Record<string, ProjectGrantRequest>>;
} {
  const { workItem, domainState, threadDetail, resolve } = input;
  const requests: WorkerRuntimeRequest[] = [];
  const projectGrantRequestsById: Record<string, ProjectGrantRequest> = {};

  const turnItems = threadDetail?.turnItems ?? [];
  const runtimeRequests = threadDetail?.runtimeRequests ?? [];

  const overrides = new Map<
    string,
    Array<NonNullable<WorkerThreadDetailInput["messages"]>[number]>
  >();
  for (const message of threadDetail?.messages ?? []) {
    if (
      !message.workerQuestionOverride ||
      message.role !== "user" ||
      message.createdBy !== "user" ||
      message.creationSource !== "server"
    )
      continue;
    const id = message.workerQuestionOverride.requestId;
    const bucket = overrides.get(id);
    if (bucket) bucket.push(message);
    else overrides.set(id, [message]);
  }

  for (const request of runtimeRequests) {
    if (request.kind === "user_input") {
      const turnItem = turnItems.find(
        (
          candidate,
        ): candidate is Extract<OrchestrationV2TurnItem, { type: "user_input_request" }> =>
          candidate.type === "user_input_request" && candidate.requestId === request.id,
      );
      const questions = turnItem?.questions ?? [];
      const questionSet = { questions, ...(turnItem?.title ? { title: turnItem.title } : {}) };
      const closed =
        request.status === "cancelled" ||
        request.status === "expired" ||
        (request.status === "pending" && request.responseCapability.type === "not_resumable");
      const answerText = formatUserInputAnswers(questions, request.answers);

      if (request.answeredBy?.kind === "bot") {
        const bot = domainState.bots[request.answeredBy.botId];
        const portraitSrc = resolveBotPortraitSrc(bot);
        const userAnswers = (overrides.get(request.id) ?? []).flatMap((message) => {
          if (message.threadId !== turnItem?.threadId) return [];
          const answer = formatUserInputAnswers(questions, message.workerQuestionOverride?.answers);
          return answer ? [{ id: message.id, answer }] : [];
        });
        requests.push({
          kind: "detail_question",
          id: request.id,
          ...questionSet,
          status: closed ? "expired" : "bot_answered",
          ...(userAnswers.length > 0 ? { userAnswers } : {}),
          botAnswer: {
            botName: bot?.name ?? resolve(msg("Bot")),
            ...(portraitSrc ? { portraitSrc } : {}),
            answer: answerText ?? resolve(msg("Answered by dispatching Bot")),
          },
        });
      } else {
        const status = closed
          ? "expired"
          : request.status === "resolved"
            ? "answered"
            : workerQuestionWaitsForBot(workItem, request)
              ? "awaiting_bot"
              : "awaiting_user";
        requests.push({
          kind: "detail_question",
          id: request.id,
          ...questionSet,
          status,
          ...(answerText
            ? { userAnswers: [{ id: `${request.id}:user`, answer: answerText }] }
            : {}),
        });
      }
    } else if (isWorkerApprovalKind(request.kind)) {
      const turnItem = turnItems.find(
        (candidate): candidate is Extract<OrchestrationV2TurnItem, { type: "approval_request" }> =>
          candidate.type === "approval_request" && candidate.requestId === request.id,
      );
      const approvalStatus =
        request.status === "pending"
          ? "awaiting_user"
          : request.status === "expired" || request.status === "cancelled"
            ? "expired"
            : request.decision === "decline" || request.decision === "cancel"
              ? "denied"
              : "approved";
      requests.push({
        kind: "permission_approval",
        id: request.id,
        scope: turnItem?.appName ?? resolve(msg("Worker permission")),
        action:
          turnItem?.prompt ?? turnItem?.reason ?? resolve(msg("Approve Worker execution request")),
        status: approvalStatus,
      });
    }
  }

  for (const grantRequest of Object.values(domainState.projectGrantRequests)) {
    if (grantRequest.workItemId !== workItem.workItemId) continue;
    projectGrantRequestsById[grantRequest.requestId] = grantRequest;
    const grantStatus =
      grantRequest.status === "pending"
        ? "awaiting_user"
        : grantRequest.status === "approved"
          ? "approved"
          : grantRequest.status === "rejected"
            ? "denied"
            : "expired";
    requests.push({
      kind: "permission_approval",
      id: grantRequest.requestId,
      scope: resolve(msg("Project access")),
      projectName: grantRequest.projectId,
      action:
        grantRequest.reason ??
        resolve(
          msg("Allow this Worker to access project {projectId}", {
            projectId: grantRequest.projectId,
          }),
        ),
      status: grantStatus,
    });
  }

  return { requests, projectGrantRequestsById };
}

export function projectWorkerReadOnlyView(input: {
  readonly domainState: DomainProjectionState;
  readonly workItemId: WorkItemId;
  readonly physicalResourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly physicalResourceAdmission?:
    | Pick<PhysicalResourceAdmissionProjectionSnapshotSchema, "operations">
    | null
    | undefined;
  readonly threadDetail?: WorkerThreadDetailInput | undefined;
  readonly nowMs?: number | undefined;
  readonly resolve?: MessageResolver | undefined;
}): ProjectedWorkerReadOnlyView | null {
  const resolve = input.resolve ?? m;
  const workItem = input.domainState.workItems[input.workItemId];
  if (!workItem) return null;

  const currentAttempt = selectCurrentWorkAttempt(input.domainState, workItem.workItemId);
  const threadDetailsByThreadId =
    currentAttempt && input.threadDetail
      ? { [currentAttempt.childThreadId]: input.threadDetail }
      : undefined;

  const delegations = projectWorkerDelegations({
    domainState: input.domainState,
    physicalResourceWait: input.physicalResourceWait,
    physicalResourceAdmission: input.physicalResourceAdmission,
    ...(threadDetailsByThreadId ? { threadDetailsByThreadId } : {}),
    ...(input.nowMs === undefined ? {} : { nowMs: input.nowMs }),
    resolve,
  });
  const delegation = delegations.find((candidate) => candidate.id === input.workItemId);
  if (!delegation) return null;

  const { targetEnvironmentId } = resolveWorkPlacement(currentAttempt ?? workItem);
  const local = targetEnvironmentId === LOCAL_TARGET_ENVIRONMENT;
  const binding = currentAttempt ? input.domainState.bindings[currentAttempt.bindingId] : undefined;
  const run =
    local && currentAttempt?.runId
      ? input.threadDetail?.runs?.find(
          (entry) =>
            entry.id === currentAttempt.runId && entry.threadId === currentAttempt.childThreadId,
        )
      : undefined;
  const location: WorkerLocation = {
    targetHost: local ? resolve(msg("Controller")) : targetEnvironmentId,
    ...(currentAttempt
      ? {
          acceptedCwd: !local
            ? (currentAttempt.remoteWorkspacePath ?? null)
            : binding?.kind === "ephemeral_worker" &&
                binding.threadId === currentAttempt.childThreadId
              ? (binding.workLocationCwd ?? null)
              : null,
        }
      : {}),
    // Executor acceptance is not evidence of process startup.
    startedIn: run?.executionLocation ?? null,
  };

  const turnItems = input.threadDetail?.turnItems ?? [];
  const steps = mapTurnItemsToWorkerSteps(turnItems, resolve);
  const { requests, projectGrantRequestsById } = projectWorkerRequests({
    workItem,
    domainState: input.domainState,
    threadDetail: input.threadDetail,
    resolve,
  });

  const assistantMessages = turnItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { type: "assistant_message" }> =>
      item.type === "assistant_message" && item.text.trim().length > 0,
  );
  const latestAssistantSummary = assistantMessages[assistantMessages.length - 1]?.text;
  const artifactPrefix = `worker-artifact:${currentAttempt?.attemptId}:`;
  const artifacts = workItem.artifacts.map((artifact) => ({
    id: `${artifact.sourceId}@${artifact.revision}`,
    label: artifact.sourceId.startsWith(artifactPrefix)
      ? artifact.sourceId.slice(artifactPrefix.length)
      : artifact.sourceId,
  }));

  const failureReason = currentAttempt?.failureReason?.trim() || undefined;
  const result: WorkerResult | undefined =
    delegation.status === "completed" ||
    (delegation.status === "failed" && (workItem.result !== null || failureReason !== undefined))
      ? {
          summary:
            (delegation.status === "failed" ? failureReason : undefined) ||
            latestAssistantSummary?.replace(/\n*```work-result\s*\n[\s\S]*?\n```\s*$/, "").trim() ||
            failureReason ||
            (workItem.result
              ? resolve(
                  msg("Completed · Result reference `{sourceId}`", {
                    sourceId: workItem.result.sourceId,
                  }),
                )
              : resolve(msg("Completed: {goal}", { goal: workItem.goal }))),
          ...(artifacts.length > 0 ? { artifacts } : {}),
        }
      : undefined;

  const traceSummary =
    steps.length > 0 ? resolve(msg("{count} steps recorded", { count: steps.length })) : undefined;

  const unviewedDelivery =
    delegation.latestDelivery !== null &&
    delegation.latestDelivery.kind !== "archived_late_result" &&
    !isUserViewed(delegation.latestDelivery)
      ? delegation.latestDelivery
      : null;

  return {
    delegation,
    location,
    identity: {
      title: delegation.row.title,
      status: delegation.status,
      dispatchedByName: delegation.dispatchedByName,
      responsibleBotName: delegation.responsibleBotName,
      ...(delegation.responsibleBotPortraitSrc
        ? { responsibleBotPortraitSrc: delegation.responsibleBotPortraitSrc }
        : {}),
      ...(delegation.modelLabel ? { modelLabel: delegation.modelLabel } : {}),
      ...(delegation.workspaceCopyLabel
        ? { workspaceCopyLabel: delegation.workspaceCopyLabel }
        : {}),
    },
    brief: workItem.goal,
    ...(delegation.restrictedReason ? { restrictedReason: delegation.restrictedReason } : {}),
    ...(delegation.waitingResourceNotice
      ? { waitingResourceNotice: delegation.waitingResourceNotice }
      : {}),
    ...(delegation.unknownOutcomeNotice
      ? { unknownOutcomeNotice: delegation.unknownOutcomeNotice }
      : {}),
    steps,
    ...(traceSummary ? { traceSummary } : {}),
    requests,
    projectGrantRequestsById,
    ...(result ? { result } : {}),
    unviewedDelivery,
  };
}
