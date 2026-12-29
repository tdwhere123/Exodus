import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import { workerDelegationCommandId } from "../../execution/binding/DispatchEffect.ts";
import type { ExecutionSnapshotAdmission } from "../../execution/binding/executionSnapshots.ts";
import {
  workerGoalSuffix,
  workerPromptMessageId,
  workerReportSuffix,
} from "../result/workCompletion.ts";
import type { ParentContext, PreparedWorkerAttempt, WorkerActor } from "./workAdmission.ts";

// The persisted attempt and its dispatch must share the same launch mode and identities.
export function planWorkerDispatch(
  prepared: PreparedWorkerAttempt,
  snapshot: ExecutionSnapshotAdmission,
  payload: StartWorkerPayload,
  actor: WorkerActor,
  originThreadId: ThreadId | undefined,
  parent: ParentContext,
  now: string,
) {
  const launchMode =
    parent === null ? ("idle_standalone" as const) : ("parent_run_delegation" as const);
  const attemptInput = {
    attemptId: prepared.attemptId,
    bindingId: prepared.bindingId,
    childThreadId: prepared.childThreadId,
    launchMode,
    parentRunId: parent?.runId ?? null,
    // This names the intended dispatch. Only a committed receipt and Run prove admission.
    delegatedTaskId:
      parent === null
        ? null
        : derive.delegatedTaskNode({ commandId: workerDelegationCommandId(snapshot.snapshotId) }),
    executionSnapshotId: snapshot.snapshotId,
    // The local projectless preparation selected a per-attempt scratch directory.
    ...(prepared.projectId === null ? { workspaceStrategy: "isolated_scratch" as const } : {}),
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
        worktreePath: prepared.projectId === null ? prepared.cwd : null,
        createdBy,
        creationSource,
      },
      message: {
        type: "message.dispatch" as const,
        worker: {
          attemptId,
          launchMode,
          ...(actor.kind === "workflow_step" && actor.ancestorBotIds !== undefined
            ? { ancestorBotIds: actor.ancestorBotIds }
            : {}),
        },
        messageId: workerPromptMessageId(attemptId, launchMode, snapshot.snapshotId),
        text:
          payload.prompt +
          workerGoalSuffix(payload) +
          workerReportSuffix(payload.requiredArtifacts),
        attachments: [],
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
