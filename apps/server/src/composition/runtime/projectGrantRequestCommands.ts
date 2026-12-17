import {
  ApproveProjectGrantRequestCommand,
  ApproveProjectGrantRequestPayload,
  GrantBotProjectCommand,
  ProjectGrantRequestUserCommands,
  RejectProjectGrantRequestCommand,
  RejectProjectGrantRequestPayload,
  type ApproveProjectGrantRequestResult,
  type RejectProjectGrantRequestResult,
} from "@exodus/contracts/access";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import { RequestId, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { grantBotProject, readGrant } from "../../access/project-grants/ProjectGrants.ts";
import {
  decodePendingProjectGrantPayload,
  markProjectGrantRequestApprovedInTx,
  markProjectGrantRequestRejectedInTx,
  readProjectGrantRequestWithPayloadInTx,
  type PendingMainProjectSwitchPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { resumeSegmentProjectSwitchInTx } from "../../conversation/segment/segmentCommands.ts";
import {
  CommandAdmission,
  type PreconditionError,
} from "../../execution/binding/CommandAdmission.ts";
import { readReceipt } from "../../protocol/command/CommandReceipts.ts";
import {
  WorkService,
  rejectWorkItemForProjectGrantInTx,
  type PreparedWorkItemApprovalResume,
} from "../../work/item/workService.ts";

const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const internalFault = { _tag: "internal_fault" } as const;

const decodeApprovePayload = Schema.decodeUnknownEffect(ApproveProjectGrantRequestPayload);
const decodeRejectPayload = Schema.decodeUnknownEffect(RejectProjectGrantRequestPayload);
const approvalGrantReason = Schema.decodeSync(TrimmedNonEmptyString)(
  "Approved pending project grant request",
);

export type ProjectGrantRequestCommandTag =
  | typeof ApproveProjectGrantRequestCommand
  | typeof RejectProjectGrantRequestCommand;

export function isProjectGrantRequestCommand(
  command: string,
): command is ProjectGrantRequestCommandTag {
  return (ProjectGrantRequestUserCommands as ReadonlyArray<string>).includes(command);
}

type PreparedApprovalPlan =
  | {
      readonly kind: "worker_dispatch";
      readonly resume: PreparedWorkItemApprovalResume;
    }
  | PendingMainProjectSwitchPayload;

const prepareGrantApproval = Effect.fn("ProjectGrantRequestCommands.prepareApproval")(function* (
  sql: SqlClient.SqlClient,
  rawPayload: unknown,
  work: WorkService["Service"] | undefined,
): Effect.fn.Return<
  {
    readonly payload: ApproveProjectGrantRequestPayload;
    readonly plan: PreparedApprovalPlan;
  },
  PreconditionError
> {
  const payload = yield* decodeApprovePayload(rawPayload).pipe(Effect.mapError(() => unavailable));
  const found = yield* readProjectGrantRequestWithPayloadInTx(payload.requestId).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(() => internalFault),
  );
  if (found === undefined || found.request.status !== "pending") {
    return yield* Effect.fail(invalidated);
  }
  if (found.request.version !== payload.expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: payload.expectedVersion,
      actualVersion: found.request.version,
    } as const);
  }
  if (found.pendingPayloadJson === null) {
    return yield* Effect.fail(invalidated);
  }
  const pendingPayload = yield* decodePendingProjectGrantPayload(found.pendingPayloadJson).pipe(
    Effect.mapError(() => internalFault),
  );
  if (pendingPayload.kind === "worker_dispatch") {
    if (work === undefined) return yield* Effect.fail(unavailable);
    return {
      payload,
      plan: {
        kind: "worker_dispatch",
        resume: yield* work.prepareWorkItemApprovalResume(found.request, pendingPayload),
      },
    };
  }
  return { payload, plan: pendingPayload };
});

export const makeProjectGrantRequestDispatch = Effect.fn("ProjectGrantRequestDispatch.make")(
  function* () {
    const admission = yield* CommandAdmission;
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    const work = Option.getOrUndefined(yield* Effect.serviceOption(WorkService));
    const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
    const authorization = Option.getOrUndefined(yield* Effect.serviceOption(SourceAuthorization));

    const dispatchApprove = Effect.fn("ProjectGrantRequestDispatch.approve")(function* (
      envelope: CommandEnvelope<typeof ApproveProjectGrantRequestCommand>,
    ): Effect.fn.Return<CommandReceipt<typeof ApproveProjectGrantRequestCommand>, CommandError> {
      if (sql === undefined) return yield* Effect.fail(unavailable);
      const stored = yield* readReceipt(sql, envelope.requestId).pipe(
        Effect.mapError(() => internalFault),
      );
      if (stored !== undefined) {
        return yield* admission.admit(envelope, Effect.fail(internalFault));
      }

      const prepared = yield* Effect.result(prepareGrantApproval(sql, envelope.payload, work));
      return yield* admission.admit(
        envelope,
        Effect.gen(function* () {
          if (Result.isFailure(prepared)) return yield* Effect.fail(prepared.failure);
          const { payload, plan } = prepared.success;
          if (plan.kind === "main_project_switch") {
            const prior = yield* readGrant(plan.botId, plan.projectId);
            if ((prior?.revision ?? null) !== plan.target?.grantRevision) {
              return yield* Effect.fail(invalidated);
            }
          }
          const approved = yield* markProjectGrantRequestApprovedInTx(
            payload.requestId,
            payload.expectedVersion,
          );
          const current = yield* readGrant(approved.request.botId, approved.request.projectId);
          const granted = yield* grantBotProject({
            requestId: RequestId.make(`grant-request-approval:${envelope.requestId}`),
            expectedVersion: current?.revision ?? null,
            command: GrantBotProjectCommand,
            payload: {
              botId: approved.request.botId,
              projectId: approved.request.projectId,
              reason: approvalGrantReason,
              ...(payload.access ? { access: payload.access } : {}),
            },
          });
          if (plan.kind === "worker_dispatch") {
            if (work === undefined) return yield* Effect.fail(unavailable);
            const resumed = yield* work.admitResumedWorkerInTx(plan.resume);
            return {
              attemptId: resumed.attemptId,
              value: {
                request: approved.request,
                grant: granted.value,
                resumedWorkItem: resumed.value.workItem,
                resumedSegmentBindingId: null,
              } satisfies ApproveProjectGrantRequestResult,
              changes: [...granted.changes, ...approved.changes, ...resumed.changes],
              effects: resumed.effects,
            };
          }
          const switched = yield* resumeSegmentProjectSwitchInTx(
            envelope.requestId,
            approved.request,
            plan,
            authorization,
            fileSystem,
          );
          return {
            value: {
              request: approved.request,
              grant: granted.value,
              resumedWorkItem: null,
              resumedSegmentBindingId: switched.bindingId,
            } satisfies ApproveProjectGrantRequestResult,
            changes: [...granted.changes, ...approved.changes, ...switched.changes],
            effects: [] as const,
          };
        }),
      );
    });

    const dispatchReject = Effect.fn("ProjectGrantRequestDispatch.reject")(function* (
      envelope: CommandEnvelope<typeof RejectProjectGrantRequestCommand>,
    ): Effect.fn.Return<CommandReceipt<typeof RejectProjectGrantRequestCommand>, CommandError> {
      return yield* admission.admit(
        envelope,
        Effect.gen(function* () {
          const payload = yield* decodeRejectPayload(envelope.payload).pipe(
            Effect.mapError(() => unavailable),
          );
          const rejected = yield* markProjectGrantRequestRejectedInTx(
            payload.requestId,
            payload.expectedVersion,
            payload.reason,
          );
          if (rejected.request.targetKind === "worker_dispatch") {
            if (rejected.request.workItemId === null) return yield* Effect.fail(invalidated);
            const rejectedWork = yield* rejectWorkItemForProjectGrantInTx({
              workItemId: rejected.request.workItemId,
              reason: rejected.request.reason,
            }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) }));
            return {
              value: {
                request: rejected.request,
                rejectedWorkItem: rejectedWork.workItem,
              } satisfies RejectProjectGrantRequestResult,
              changes: [...rejected.changes, ...rejectedWork.changes],
              effects: [] as const,
            };
          }
          return {
            value: {
              request: rejected.request,
              rejectedWorkItem: null,
            } satisfies RejectProjectGrantRequestResult,
            changes: rejected.changes,
            effects: [] as const,
          };
        }),
      );
    });

    function dispatch<K extends ProjectGrantRequestCommandTag>(
      envelope: CommandEnvelope<K>,
    ): Effect.Effect<CommandReceipt<K>, CommandError>;
    function dispatch(envelope: CommandEnvelope<ProjectGrantRequestCommandTag>) {
      switch (envelope.command) {
        case ApproveProjectGrantRequestCommand:
          return dispatchApprove(envelope);
        case RejectProjectGrantRequestCommand:
          return dispatchReject(envelope);
      }
    }
    return dispatch;
  },
);
