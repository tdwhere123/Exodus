import type {
  BindingId,
  BotId,
  ProjectId,
  RunId,
  ThreadId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { ModelSelection } from "@exodus/contracts/execution";
import { completionWakeForInitiator, type StartWorkerPayload } from "@exodus/contracts/work";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import { workerDelegationCommandId } from "../../execution/binding/DispatchEffect.ts";
import type { ExecutionSnapshotAdmission } from "../../execution/binding/executionSnapshots.ts";
import {
  workerGoalSuffix,
  workerPromptMessageId,
  workerReportSuffix,
} from "../result/workCompletion.ts";

// The persisted attempt and its dispatch must share the same launch mode and identities.
export function planWorkerDispatch(
  prepared: {
    readonly attemptId: WorkAttemptId;
    readonly bindingId: BindingId;
    readonly childThreadId: ThreadId;
    readonly nativeProjectId: ProjectId;
    readonly title: string;
    readonly model: ModelSelection;
    readonly cwd: string;
  },
  snapshot: ExecutionSnapshotAdmission,
  payload: StartWorkerPayload,
  ancestorBotIds: readonly BotId[] | undefined,
  originThreadId: ThreadId | undefined,
  parentRunId: RunId | null,
  now: string,
) {
  const launchMode =
    parentRunId === null ? ("idle_standalone" as const) : ("parent_run_delegation" as const);
  const attemptInput = {
    attemptId: prepared.attemptId,
    bindingId: prepared.bindingId,
    childThreadId: prepared.childThreadId,
    launchMode,
    parentRunId,
    completionWake: completionWakeForInitiator(payload.origin.initiator.kind),
    // This names the intended dispatch. Only a committed receipt and Run prove admission.
    delegatedTaskId:
      parentRunId === null
        ? null
        : derive.delegatedTaskNode({ commandId: workerDelegationCommandId(snapshot.snapshotId) }),
    executionSnapshotId: snapshot.snapshotId,
    // The local projectless preparation selected a per-attempt scratch directory.
    ...(payload.projectId === null ? { workspaceStrategy: "isolated_scratch" as const } : {}),
    now,
  };
  const { childThreadId, attemptId } = prepared;
  const createdBy = "agent" as const;
  const creationSource = "mcp" as const;
  const dispatch = {
    threadId: childThreadId,
    snapshot,
    request: {
      type: "exodus.native.dispatch" as const,
      create: {
        type: "thread.create" as const,
        projectId: prepared.nativeProjectId,
        title: prepared.title,
        modelSelection: prepared.model,
        runtimeMode: "approval-required" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: payload.projectId === null ? prepared.cwd : null,
        createdBy,
        creationSource,
      },
      message: {
        type: "message.dispatch" as const,
        worker: {
          attemptId,
          launchMode,
          ...(ancestorBotIds === undefined ? {} : { ancestorBotIds }),
        },
        messageId: workerPromptMessageId(attemptId, launchMode, snapshot.snapshotId),
        text:
          payload.prompt +
          workerGoalSuffix(payload) +
          workerReportSuffix(payload.requiredArtifacts),
        attachments: [],
        ...(snapshot.workerOutputSchema === undefined
          ? {}
          : { outputSchema: snapshot.workerOutputSchema }),
        modelSelection: prepared.model,
        dispatchMode: { type: "start_immediately" as const },
        ...(originThreadId === undefined || launchMode === "idle_standalone"
          ? {}
          : { senderThreadId: originThreadId }),
        createdBy,
        creationSource,
      },
    },
  };
  return { attemptInput, dispatch };
}
