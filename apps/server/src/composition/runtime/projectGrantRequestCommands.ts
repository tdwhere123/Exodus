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
import {
  CommandId,
  ProjectId,
  RequestId,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  grantBotProject,
  readStoredGrant,
  readGrant,
} from "../../access/project-grants/ProjectGrants.ts";
import {
  decodePendingProjectGrantPayload,
  markProjectGrantRequestApprovedInTx,
  markProjectGrantRequestRejectedInTx,
  readProjectGrantRequestWithPayloadInTx,
  type PendingMainProjectSwitchPayload,
  type PendingProjectAccessPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { validateDirectoryAccessPath } from "../../conversation/segment/projectAccessRequest.ts";
import {
  resumeProjectAccessMainSwitchInTx,
  resumeSegmentProjectSwitchInTx,
} from "../../conversation/segment/segmentCommands.ts";
import {
  CommandAdmission,
  type PreconditionError,
} from "../../execution/binding/CommandAdmission.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { readReceipt } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  WorkService,
  rejectWorkItemForProjectGrantInTx,
  type PreparedWorkItemApprovalResume,
} from "../../work/item/workService.ts";
import { ProjectService } from "../../workspace/project/store/ProjectService.ts";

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
  | PendingMainProjectSwitchPayload
  | {
      readonly kind: "project_access";
      readonly pending: PendingProjectAccessPayload;
      readonly resolvedProjectId: ProjectId;
    };

const prepareProjectAccessApproval = Effect.fn("ProjectGrantRequestCommands.prepareProjectAccess")(
  function* (
    pending: PendingProjectAccessPayload,
    services: {
      readonly projects: ProjectService["Service"] | undefined;
      readonly fileSystem: FileSystem.FileSystem | undefined;
      readonly path: Path.Path | undefined;
      readonly config: ServerConfig["Service"] | undefined;
    },
  ): Effect.fn.Return<PreparedApprovalPlan, PreconditionError> {
    if (services.fileSystem === undefined || services.path === undefined) {
      return yield* Effect.fail(unavailable);
    }
    const baseValidation = validateDirectoryAccessPath(pending.requestedWorkspaceRoot).pipe(
      Effect.provideService(FileSystem.FileSystem, services.fileSystem),
      Effect.provideService(Path.Path, services.path),
    );
    const validated = yield* (
      services.config !== undefined
        ? baseValidation.pipe(Effect.provideService(ServerConfig, services.config))
        : baseValidation
    ).pipe(Effect.mapError(() => invalidated));
    const { target } = pending;
    if (
      validated.realPath !== target.realPath ||
      validated.device !== target.device ||
      validated.inode !== target.inode ||
      validated.birthtime !== target.birthtime
    ) {
      return yield* Effect.fail(invalidated);
    }
    if (pending.projectId !== null) {
      return { kind: "project_access", pending, resolvedProjectId: pending.projectId };
    }
    if (services.projects === undefined) return yield* Effect.fail(unavailable);
    const snapshot = yield* services.projects.snapshot.pipe(Effect.mapError(() => internalFault));
    for (const existing of snapshot.projects) {
      if (existing.deletedAt !== null) continue;
      const root = yield* services.fileSystem
        .realPath(existing.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (root === validated.realPath) {
        return { kind: "project_access", pending, resolvedProjectId: existing.id };
      }
    }
    const bootstrapped = yield* services.projects
      .bootstrap({
        commandId: CommandId.make(uuidV4Unsafe()),
        projectId: ProjectId.make(uuidV4Unsafe()),
        title: services.path.basename(validated.realPath) || validated.realPath,
        workspaceRoot: validated.realPath,
      })
      .pipe(Effect.mapError(() => internalFault));
    return { kind: "project_access", pending, resolvedProjectId: bootstrapped.project.id };
  },
);

const ensureLiveOperation = Effect.fn("ProjectGrantRequestCommands.ensureLiveOperation")(function* (
  sql: SqlClient.SqlClient,
  pending: PendingProjectAccessPayload,
  op: NonNullable<PendingProjectAccessPayload["operation"]>,
) {
  const [live] = yield* sql`SELECT 1 FROM exodus_execution_bindings
              WHERE EXISTS (SELECT 1 FROM exodus_runs r JOIN exodus_execution_snapshots e ON e.run_id = r.run_id
              WHERE e.binding_id = ${op.bindingId} AND r.run_id = ${op.runId} AND r.status IN ('starting','running','waiting'))
              AND binding_id = ${op.bindingId} AND bot_id = ${pending.botId}
              AND conversation_id = ${pending.conversationId} AND status = 'valid'`;
  if (!live) return yield* Effect.fail(invalidated);
});

const prepareGrantApproval = Effect.fn("ProjectGrantRequestCommands.prepareApproval")(function* (
  sql: SqlClient.SqlClient,
  rawPayload: unknown,
  services: {
    readonly work: WorkService["Service"] | undefined;
    readonly projects: ProjectService["Service"] | undefined;
    readonly fileSystem: FileSystem.FileSystem | undefined;
    readonly path: Path.Path | undefined;
    readonly config: ServerConfig["Service"] | undefined;
  },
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
  if (
    payload.once &&
    (pendingPayload.kind !== "project_access" ||
      !pendingPayload.operation ||
      pendingPayload.operation.projectOnly ||
      !pendingPayload.projectId ||
      pendingPayload.requestedAccess !== "work" ||
      payload.access !== "work")
  ) {
    return yield* Effect.fail(invalidated);
  }
  if (pendingPayload.kind === "worker_dispatch") {
    if (services.work === undefined) return yield* Effect.fail(unavailable);
    return {
      payload,
      plan: {
        kind: "worker_dispatch",
        resume: yield* services.work.prepareWorkItemApprovalResume(found.request, pendingPayload),
      },
    };
  }
  if (pendingPayload.kind === "project_access") {
    if (pendingPayload.operation) {
      if (payload.access !== pendingPayload.requestedAccess) return yield* Effect.fail(invalidated);
      yield* ensureLiveOperation(sql, pendingPayload, pendingPayload.operation).pipe(
        Effect.mapError(() => invalidated),
      );
    }
    return {
      payload,
      plan: yield* prepareProjectAccessApproval(pendingPayload, services),
    };
  }
  return { payload, plan: pendingPayload };
});

export const makeProjectGrantRequestDispatch = Effect.fn("ProjectGrantRequestDispatch.make")(
  function* () {
    const admission = yield* CommandAdmission;
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    const work = Option.getOrUndefined(yield* Effect.serviceOption(WorkService));
    const projects = Option.getOrUndefined(yield* Effect.serviceOption(ProjectService));
    const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
    const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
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

      const prepared = yield* Effect.result(
        prepareGrantApproval(sql, envelope.payload, { work, projects, fileSystem, path, config }),
      );
      return yield* admission.admit(
        envelope,
        Effect.gen(function* () {
          if (Result.isFailure(prepared)) return yield* Effect.fail(prepared.failure);
          const { payload, plan } = prepared.success;
          const resolvedProjectId =
            plan.kind === "project_access"
              ? plan.resolvedProjectId
              : plan.kind === "main_project_switch"
                ? plan.projectId
                : null;
          if (plan.kind === "main_project_switch") {
            const prior = yield* readStoredGrant(plan.botId, plan.projectId);
            if ((prior?.revision ?? null) !== plan.target?.grantRevision) {
              return yield* Effect.fail(invalidated);
            }
          } else if (plan.kind === "project_access") {
            const [registered] = yield* sql<{
              root: string;
            }>`SELECT workspace_root AS root FROM exodus_projects
              WHERE project_id=${plan.resolvedProjectId} AND deleted_at IS NULL`;
            if (
              !registered ||
              !fileSystem ||
              (yield* fileSystem
                .realPath(registered.root)
                .pipe(Effect.orElseSucceed(() => undefined))) !== plan.pending.target.realPath
            )
              return yield* Effect.fail(invalidated);
            const prior = yield* readStoredGrant(plan.pending.botId, plan.resolvedProjectId);
            if ((prior?.revision ?? null) !== plan.pending.target.grantRevision) {
              return yield* Effect.fail(invalidated);
            }
          }
          if (plan.kind === "project_access" && plan.pending.operation) {
            yield* ensureLiveOperation(sql, plan.pending, plan.pending.operation);
          }
          const approved = yield* markProjectGrantRequestApprovedInTx(
            payload.requestId,
            payload.expectedVersion,
            resolvedProjectId === null ? undefined : { resolvedProjectId, once: !!payload.once },
          );
          const targetProjectId = approved.request.projectId ?? resolvedProjectId;
          if (targetProjectId === null) return yield* Effect.fail(invalidated);
          if (payload.once) {
            const grant = yield* readGrant(approved.request.botId, targetProjectId);
            if (grant?.status !== "active") return yield* Effect.fail(invalidated);
            return {
              value: {
                request: approved.request,
                grant,
                resumedWorkItem: null,
                resumedSegmentBindingId: null,
              } satisfies ApproveProjectGrantRequestResult,
              changes: approved.changes,
              effects: [] as const,
            };
          }
          const current = yield* readStoredGrant(approved.request.botId, targetProjectId);
          const granted = yield* grantBotProject({
            requestId: RequestId.make(`grant-request-approval:${envelope.requestId}`),
            expectedVersion: current?.revision ?? null,
            command: GrantBotProjectCommand,
            payload: {
              botId: approved.request.botId,
              projectId: targetProjectId,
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
          if (plan.kind === "project_access") {
            const switched = plan.pending.switchMainConversation
              ? yield* resumeProjectAccessMainSwitchInTx(
                  envelope.requestId,
                  approved.request,
                  targetProjectId,
                  plan.pending.target,
                  authorization,
                  fileSystem,
                )
              : null;
            return {
              value: {
                request: approved.request,
                grant: granted.value,
                resumedWorkItem: null,
                resumedSegmentBindingId: switched?.bindingId ?? null,
              } satisfies ApproveProjectGrantRequestResult,
              changes: [...granted.changes, ...approved.changes, ...(switched?.changes ?? [])],
              effects: [] as const,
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
