import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ApproveProjectGrantRequestCommand,
  ApproveProjectGrantRequestResult,
  AuthOrchestrationReadScope,
  ProjectGrantRequest,
  RejectProjectGrantRequestCommand,
  RejectProjectGrantRequestResult,
} from "@exodus/contracts/access";
import { SegmentSwitchProjectCommand, SegmentSwitchResult } from "@exodus/contracts/conversation";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  EntityVersion,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { StartWorkerCommandResult, WorkRetryCommand } from "@exodus/contracts/work";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { RuntimePolicyV2 } from "../../../src/execution/engine/projects/RuntimePolicy.ts";
import { ThreadManagementService } from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { readWorkAttemptInTx, readWorkItemInTx } from "../../../src/work/item/workStore.ts";
import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import {
  botId,
  grantProject,
  insertBinding,
  insertBot,
  insertConversation,
  layerWithManagedFolders,
  mainCaller,
  operatorPrincipal,
  projectA,
  projectB,
  seedMainBot,
} from "../session/Authorization.testkit.ts";

const decodeStartResult = Schema.decodeUnknownSync(StartWorkerCommandResult);
const decodeSegmentSwitch = Schema.decodeUnknownSync(SegmentSwitchResult);
const decodeApproveResult = Schema.decodeUnknownSync(ApproveProjectGrantRequestResult);
const decodeRejectResult = Schema.decodeUnknownSync(RejectProjectGrantRequestResult);
const decodeGrantRequest = Schema.decodeUnknownSync(ProjectGrantRequest);

const piInstanceId = ProviderInstanceId.make("pi-main");
const fixtureTime = "2026-11-26T00:00:00.000Z";

const makeRuntimeTestLayer = (grantChange?: "active" | "revoked") =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "grant-req-state-" });
      const projectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "grant-req-project-" });
      const scratchRoot = yield* fs.makeTempDirectoryScoped({ prefix: "grant-req-scratch-" });
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const scratchProjectId = ProjectId.make("project:scratch");

      const piProvider = {
        provider: "pi",
        instanceId: piInstanceId,
        driver: PI_DRIVER_KIND,
        enabled: true,
        installed: true,
        version: "1.6.0",
        availability: "available",
        status: "ready",
        auth: { status: "authenticated", type: "pi" },
        checkedAt,
        models: [{ slug: "openai/gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
        slashCommands: [],
        skills: [],
      } as unknown as ServerProvider;

      const piInstance = {
        driverKind: PI_DRIVER_KIND,
        enabled: true,
        snapshot: { getSnapshot: Effect.succeed(piProvider) },
        snapshotForCwd: () => Effect.succeed(piProvider),
      } as unknown as ProviderInstance;

      const folders = Layer.mock(ManagedProjectFolders)({
        ensureScratchProject: Effect.succeed({ projectId: scratchProjectId }),
        folderForThread: Effect.fn("GrantRequestTest.folderForThread")(function* ({ threadId }) {
          const path = `${scratchRoot}/${threadId}`;
          yield* fs.makeDirectory(path, { recursive: true }).pipe(Effect.orDie);
          return Option.some(path);
        }),
        isScratchProject: (id) => Effect.succeed(id === scratchProjectId),
        namedProjectsRoot: projectRoot,
        scratchRoot: Effect.succeedSome(scratchRoot),
        createNamedProject: () => Effect.die("Unexpected project creation"),
      });

      const infra = Layer.mergeAll(
        Layer.mock(ServerConfig)({ stateDir } as never),
        Layer.mock(ThreadManagementService)({
          dispatch: (command) =>
            Effect.sync(() => {
              expect(command).toMatchObject({ type: "thread.create", createdBy: "user" });
              return { sequence: 1, storedEvents: [] };
            }),
        }),
        Layer.mock(RuntimePolicyV2)({
          resolve: () =>
            Effect.succeed({
              cwd: projectRoot,
              workspaceResolution: { cwdSource: "projectRoot", multiRootDegraded: false },
            } as never),
        }),
        Layer.mock(ProjectStoreV2)({
          get: (id) =>
            Effect.succeed(
              id === projectB
                ? Option.some({
                    projectId: projectB,
                    title: "Project B",
                    workspaceRoot: projectRoot,
                    defaultModelSelection: null,
                    defaultThreadEnvMode: null,
                    hasCustomTitle: false,
                    autoPull: false,
                    faviconPath: null,
                    projectIcon: null,
                    scripts: [],
                    trackedFolders: [],
                    pinnedAt: null,
                    archivedAt: null,
                    createdAt: fixtureTime as never,
                    updatedAt: fixtureTime as never,
                    deletedAt: null,
                  })
                : Option.none(),
            ),
        }),
        Layer.mock(ProviderInstanceRegistry)({
          getInstance: (id) => Effect.succeed(id === piInstanceId ? piInstance : undefined),
        }),
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([piProvider]),
        }),
        folders,
        layerWorkBotParticipant,
        NodeServices.layer,
      );

      const authAndSql = layerWithManagedFolders(folders);
      const worker =
        grantChange === undefined
          ? workLayer
          : workLayer.pipe(
              Layer.provide(
                Layer.effect(
                  CommandAdmission,
                  Effect.gen(function* () {
                    const admission = yield* CommandAdmission;
                    const sql = yield* SqlClient.SqlClient;
                    let nextGrantStatus: typeof grantChange | undefined = grantChange;
                    return CommandAdmission.of({
                      ...admission,
                      admitInternal: (request, write) =>
                        Effect.gen(function* () {
                          const status = nextGrantStatus;
                          nextGrantStatus = undefined;
                          if (status !== undefined) {
                            yield* sql`
                INSERT INTO exodus_bot_project_grants
                  (bot_id, project_id, status, revision, created_at, updated_at)
                VALUES (${botId}, ${projectB}, ${status}, 1, ${fixtureTime}, ${fixtureTime})
                ON CONFLICT(bot_id, project_id) DO UPDATE
                SET status = excluded.status, revision = revision + 1
              `.pipe(Effect.orDie);
                          }
                          return yield* admission.admitInternal(request, write);
                        }),
                    });
                  }),
                ),
              ),
            );
      return worker.pipe(
        Layer.provide(infra),
        Layer.provide(authAndSql),
        Layer.provideMerge(infra),
        Layer.provideMerge(authAndSql),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer));

const runtimeTestLayer = makeRuntimeTestLayer();

const seedBotAndProject = Effect.fn("GrantRequestTest.seedBotAndProject")(function* (input?: {
  readonly includeInitialMainBinding?: boolean;
}) {
  const sql = yield* SqlClient.SqlClient;
  const project = yield* (yield* ProjectStoreV2).get(projectB);
  const root = Option.getOrThrow(project).workspaceRoot;
  if (input?.includeInitialMainBinding === false) {
    yield* insertBot(botId);
    yield* insertConversation(mainCaller.conversationId, "main", botId, null);
  } else {
    yield* seedMainBot();
    yield* sql`
      UPDATE exodus_execution_bindings
      SET project_id = NULL, cwd = ${root}
      WHERE binding_id = ${mainCaller.bindingId}
    `;
  }
  yield* sql`
    UPDATE exodus_bots
    SET default_provider_instance_id = ${piInstanceId},
        default_model = 'openai/gpt-5',
        default_effort = 'off'
    WHERE bot_id = ${botId}
  `;
  yield* sql`
    INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectB}, 'Project B', ${root}, '[]', ${fixtureTime}, ${fixtureTime})
  `;
  return root;
});

const seedMainOriginRun = Effect.fn("GrantRequestTest.seedMainOriginRun")(function* (
  runId: RunId,
  status: "running" | "completed" = "running",
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, payload_json
    ) VALUES (
      ${mainCaller.threadId}, ${projectA}, 'Origin', 'pi', 'approval-required',
      'default', ${fixtureTime}, ${fixtureTime}, '{}'
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
    ) VALUES (
      ${runId}, ${mainCaller.threadId}, 1, 'pi', ${status},
      ${fixtureTime}, '{"rootNodeId":"node-root-1"}', ${piInstanceId}
    )
  `;
});

const startUngrantedWorker = (
  work: WorkService["Service"],
  requestId: string,
  parentRunId: RunId,
) =>
  work.startWorker(
    {
      requestId: RequestId.make(requestId),
      payload: {
        origin: {
          conversationId: mainCaller.conversationId,
          bindingId: mainCaller.bindingId,
          messageId: null,
          initiator: { kind: "bot", botId: mainCaller.botId },
          audience: { kind: "bot_private", botId: mainCaller.botId },
        },
        responsibleBotId: mainCaller.botId,
        projectId: projectB,
        title: "Audit Project B",
        goal: "Check test health",
        completionCondition: "Report test findings",
        prompt: "Inspect Project B tests",
      },
    },
    { kind: "bot", caller: mainCaller, runId: parentRunId },
  );

it.effect(
  "blocks Bot Worker dispatch until human approval, then atomically grants access, resumes parent-linked attempt, and lets subsequent dispatches run directly",
  () =>
    Effect.gen(function* () {
      yield* seedBotAndProject();
      const parentRunId = RunId.make(`run:${mainCaller.threadId}`);
      yield* seedMainOriginRun(parentRunId, "running");

      const sql = yield* SqlClient.SqlClient;
      const events = yield* OrchestrationEventStore;
      const work = yield* WorkService;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);

      const pendingReceipt = yield* startUngrantedWorker(work, "req-start-pending", parentRunId);
      expect(pendingReceipt.outcome.kind).toBe("success");
      if (pendingReceipt.outcome.kind !== "success") return;
      const pending = decodeStartResult(pendingReceipt.outcome.value);
      expect("kind" in pending && pending.kind === "project_grant_pending").toBe(true);
      if (!("kind" in pending) || pending.kind !== "project_grant_pending") return;

      const beforeSeq = yield* events.latestExodusSequence;
      const approveReceipt = yield* dispatch({
        requestId: RequestId.make("req-approve-worker"),
        command: ApproveProjectGrantRequestCommand,
        payload: {
          access: "work",
          requestId: pending.request.requestId,
          expectedVersion: pending.request.version,
        },
      });
      expect(approveReceipt.outcome.kind).toBe("success");
      if (approveReceipt.outcome.kind !== "success") return;
      const approved = decodeApproveResult(approveReceipt.outcome.value);
      expect(decodeGrantRequest(approved.request)).toMatchObject({
        requestId: pending.request.requestId,
        status: "approved",
        version: 2,
      });
      expect(approved.grant).toMatchObject({
        botId,
        access: "work",
        projectId: projectB,
        status: "active",
        revision: 1,
      });
      expect(approved.resumedSegmentBindingId).toBeNull();
      expect(approved.resumedWorkItem).toMatchObject({
        workItemId: pending.workItem.workItemId,
        status: "running",
        version: 2,
      });
      expect(approved.resumedWorkItem?.currentAttemptId).not.toBeNull();

      const resumedItem = yield* readWorkItemInTx(pending.workItem.workItemId);
      const resumedAttempt = yield* readWorkAttemptInTx(
        approved.resumedWorkItem!.currentAttemptId!,
      );
      expect(resumedItem?.status).toBe("running");
      expect(resumedAttempt).toMatchObject({
        attemptOrdinal: 1,
        launchMode: "parent_run_delegation",
        parentRunId,
      });

      expect(
        yield* sql`SELECT status FROM exodus_execution_bindings WHERE binding_id = ${resumedAttempt!.bindingId}`,
      ).toEqual([{ status: "valid" }]);
      expect(
        yield* sql`SELECT thread_id FROM orchestration_v2_effect_outbox WHERE effect_type = 'exodus.native.dispatch'`,
      ).toEqual([{ thread_id: resumedAttempt!.childThreadId }]);

      const afterPage = yield* events.readExodusEventsPage({
        afterSequence: beforeSeq,
        throughSequence: yield* events.latestExodusSequence,
        limit: 20,
      });
      expect(
        afterPage.map(({ event }) =>
          event.change.kind === "upsert"
            ? event.change.entity.entity
            : event.change.kind === "remove"
              ? event.change.key.entity
              : event.change.scope,
        ),
      ).toEqual(["grant", "project_grant_request", "binding", "work_item", "work_attempt"]);

      // Replaying the same approval requestId returns the exact stored receipt without duplicating effects.
      expect(
        yield* dispatch({
          requestId: RequestId.make("req-approve-worker"),
          command: ApproveProjectGrantRequestCommand,
          payload: {
            access: "work",
            requestId: pending.request.requestId,
            expectedVersion: pending.request.version,
          },
        }),
      ).toEqual(approveReceipt);

      // Reusing the same approval requestId with a different payload conflicts.
      expect(
        yield* Effect.flip(
          dispatch({
            requestId: RequestId.make("req-approve-worker"),
            command: ApproveProjectGrantRequestCommand,
            payload: {
              requestId: pending.request.requestId,
              expectedVersion: EntityVersion.make(2),
            },
          }),
        ),
      ).toEqual({ _tag: "request_conflict", requestId: "req-approve-worker" });

      // Subsequent dispatch on the newly granted project launches immediately without parking.
      const directReceipt = yield* startUngrantedWorker(work, "req-start-direct", parentRunId);
      expect(directReceipt.outcome.kind).toBe("success");
      if (directReceipt.outcome.kind !== "success") return;
      const direct = decodeStartResult(directReceipt.outcome.value);
      expect("workItem" in direct && !("kind" in direct)).toBe(true);
      if ("kind" in direct) return;
      expect(direct.attempt.attemptOrdinal).toBe(1);
      expect(direct.workItem.status).toBe("open");
    }).pipe(Effect.provide(runtimeTestLayer)),
);

it.effect(
  "resumes Worker dispatch under its completed origin Run and rejects Worker requests without granting access",
  () =>
    Effect.gen(function* () {
      yield* seedBotAndProject();
      const parentRunId = RunId.make(`run:${mainCaller.threadId}`);
      yield* seedMainOriginRun(parentRunId, "running");

      const sql = yield* SqlClient.SqlClient;
      const work = yield* WorkService;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);

      const postTurnReceipt = yield* startUngrantedWorker(work, "req-post-turn", parentRunId);
      expect(postTurnReceipt.outcome.kind).toBe("success");
      if (postTurnReceipt.outcome.kind !== "success") return;
      const postTurnPending = decodeStartResult(postTurnReceipt.outcome.value);
      expect("kind" in postTurnPending && postTurnPending.kind === "project_grant_pending").toBe(
        true,
      );
      if (!("kind" in postTurnPending) || postTurnPending.kind !== "project_grant_pending") return;

      const toRejectReceipt = yield* startUngrantedWorker(work, "req-to-reject", parentRunId);
      expect(toRejectReceipt.outcome.kind).toBe("success");
      if (toRejectReceipt.outcome.kind !== "success") return;
      const toRejectPending = decodeStartResult(toRejectReceipt.outcome.value);
      expect("kind" in toRejectPending && toRejectPending.kind === "project_grant_pending").toBe(
        true,
      );
      if (!("kind" in toRejectPending) || toRejectPending.kind !== "project_grant_pending") return;

      // Rejecting before granting marks both request and WorkItem rejected without writing a grant or attempt.
      const rejectReceipt = yield* dispatch({
        requestId: RequestId.make("req-reject-worker"),
        command: RejectProjectGrantRequestCommand,
        payload: {
          requestId: toRejectPending.request.requestId,
          expectedVersion: toRejectPending.request.version,
          reason: "Project access denied",
        },
      });
      expect(rejectReceipt.outcome.kind).toBe("success");
      if (rejectReceipt.outcome.kind !== "success") return;
      const rejected = decodeRejectResult(rejectReceipt.outcome.value);
      expect(rejected.request).toMatchObject({
        status: "rejected",
        reason: "Project access denied",
        version: 2,
      });
      expect(rejected.rejectedWorkItem).toMatchObject({
        workItemId: toRejectPending.workItem.workItemId,
        status: "rejected",
        rejectionReason: "Project access denied",
        currentAttemptId: null,
      });
      expect(
        yield* sql`SELECT status FROM exodus_bot_project_grants WHERE bot_id = ${botId} AND project_id = ${projectB}`,
      ).toEqual([]);
      expect(
        yield* sql`SELECT attempt_id FROM exodus_work_attempts WHERE work_item_id = ${toRejectPending.workItem.workItemId}`,
      ).toEqual([]);

      yield* sql`
        UPDATE orchestration_v2_projection_runs SET status = 'completed' WHERE run_id = ${parentRunId}
      `;
      const approvePostTurn = yield* dispatch({
        requestId: RequestId.make("req-approve-post-turn"),
        command: ApproveProjectGrantRequestCommand,
        payload: {
          requestId: postTurnPending.request.requestId,
          expectedVersion: postTurnPending.request.version,
        },
      });
      expect(approvePostTurn.outcome.kind).toBe("success");
      if (approvePostTurn.outcome.kind !== "success") return;
      const approved = decodeApproveResult(approvePostTurn.outcome.value);
      const attempt = yield* readWorkAttemptInTx(approved.resumedWorkItem!.currentAttemptId!);
      expect(attempt).toMatchObject({
        attemptOrdinal: 1,
        launchMode: "parent_run_delegation",
        parentRunId,
      });
    }).pipe(Effect.provide(runtimeTestLayer)),
);

it.effect(
  "keeps Attempt 1 behind the pending Worker grant decision after an independent grant",
  () =>
    Effect.gen(function* () {
      yield* seedBotAndProject();
      const parentRunId = RunId.make("pending-worker-origin");
      yield* seedMainOriginRun(parentRunId);
      const sql = yield* SqlClient.SqlClient;
      const work = yield* WorkService;
      const receipt = yield* startUngrantedWorker(work, "pending-worker", parentRunId);
      if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
      const pending = decodeStartResult(receipt.outcome.value);
      if (!("kind" in pending) || pending.kind !== "project_grant_pending") {
        return yield* Effect.die("expected project_grant_pending");
      }

      expect(
        (yield* grantProject("independent-project-grant", { projectId: projectB })).outcome.kind,
      ).toBe("success");
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const retry = yield* Effect.result(
        dispatch({
          requestId: RequestId.make("retry-before-grant-decision"),
          command: WorkRetryCommand,
          payload: {
            workItemId: pending.workItem.workItemId,
            expectedVersion: pending.workItem.version,
          },
        }),
      );
      expect(retry).toMatchObject({ _tag: "Failure", failure: { _tag: "target_invalidated" } });
      expect(yield* readWorkItemInTx(pending.workItem.workItemId)).toMatchObject({
        status: "waiting",
        waitingReason: "project_grant_approval",
        currentAttemptId: null,
      });
      expect(
        yield* sql`
      SELECT attempt_id FROM exodus_work_attempts WHERE work_item_id = ${pending.workItem.workItemId}
    `,
      ).toEqual([]);
      expect(
        yield* sql`
      SELECT status FROM exodus_project_grant_requests WHERE request_id = ${pending.request.requestId}
    `,
      ).toEqual([{ status: "pending" }]);
    }).pipe(Effect.provide(runtimeTestLayer)),
);

it.effect.each(["active", "revoked"] as const)(
  "reconciles a grant becoming %s between Worker preflight and admission",
  (status) =>
    Effect.gen(function* () {
      yield* seedBotAndProject();
      const parentRunId = RunId.make("grant-race-origin");
      yield* seedMainOriginRun(parentRunId);
      if (status === "revoked") {
        expect(
          (yield* grantProject("initial-project-grant", { projectId: projectB })).outcome.kind,
        ).toBe("success");
      }
      const work = yield* WorkService;
      const sql = yield* SqlClient.SqlClient;
      const requestId = "worker-grant-race";
      const receipt = yield* startUngrantedWorker(work, requestId, parentRunId);
      expect(receipt.outcome.kind).toBe("success");
      if (receipt.outcome.kind !== "success") return;
      const result = decodeStartResult(receipt.outcome.value);
      if (status === "active") {
        expect(result).toMatchObject({ attempt: { attemptOrdinal: 1, parentRunId } });
        expect(yield* sql`SELECT request_id FROM exodus_project_grant_requests`).toEqual([]);
      } else {
        expect(result).toMatchObject({
          kind: "project_grant_pending",
          workItem: { waitingReason: "project_grant_approval", currentAttemptId: null },
        });
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
      }
      expect(yield* startUngrantedWorker(work, requestId, parentRunId)).toEqual(receipt);
      expect(
        yield* sql`
      SELECT json_extract(outcome_json, '$.kind') AS outcome
      FROM exodus_command_receipts WHERE request_id = ${requestId}
    `,
      ).toEqual([{ outcome: "success" }]);
    }).pipe(Effect.provide(makeRuntimeTestLayer(status))),
);

it.effect(
  "supersedes a pending Main switch when the user changes from reuse to creating a segment",
  () =>
    Effect.gen(function* () {
      yield* seedBotAndProject({ includeInitialMainBinding: false });
      const existingBindingId = BindingId.make("previous-project-segment");
      yield* insertBinding({
        bindingId: existingBindingId,
        conversationId: mainCaller.conversationId,
        botId,
        kind: "bot_main",
        projectId: projectB,
        threadId: ThreadId.make("previous-project-thread"),
      });
      const sql = yield* SqlClient.SqlClient;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const switchProject = (createNew: boolean) =>
        dispatch({
          requestId: RequestId.make(`switch-create-new-${createNew}`),
          command: SegmentSwitchProjectCommand,
          expectedVersion: null,
          payload: { botId, projectId: projectB, createNew },
        });
      const first = yield* switchProject(false);
      const second = yield* switchProject(true);
      if (first.outcome.kind !== "success" || second.outcome.kind !== "success") {
        return yield* Effect.die("Expected both switch intents to enter grant approval.");
      }
      const superseded = decodeSegmentSwitch(first.outcome.value);
      const latest = decodeSegmentSwitch(second.outcome.value);
      if (superseded.kind !== "project_grant_pending" || latest.kind !== "project_grant_pending") {
        return yield* Effect.die("Expected two project grant requests.");
      }
      expect(latest.request.requestId).not.toBe(superseded.request.requestId);
      expect(
        yield* sql`
      SELECT status, reason, version FROM exodus_project_grant_requests
      WHERE request_id = ${superseded.request.requestId}
    `,
      ).toEqual([
        { status: "cancelled", reason: "Superseded by updated project switch request", version: 2 },
      ]);
      expect(
        yield* sql`
      SELECT json_extract(pending_payload_json, '$.createNew') AS createNew
      FROM exodus_project_grant_requests WHERE request_id = ${latest.request.requestId}
    `,
      ).toEqual([{ createNew: 1 }]);
      const approved = yield* dispatch({
        requestId: RequestId.make("approve-updated-switch"),
        command: ApproveProjectGrantRequestCommand,
        payload: { requestId: latest.request.requestId, expectedVersion: latest.request.version },
      });
      if (approved.outcome.kind !== "success") return yield* Effect.die(approved.outcome);
      const result = decodeApproveResult(approved.outcome.value);
      expect(result.resumedSegmentBindingId).not.toBeNull();
      expect(result.resumedSegmentBindingId).not.toBe(existingBindingId);
      expect(
        yield* sql`
      SELECT binding_id FROM exodus_current_bindings WHERE conversation_id = ${mainCaller.conversationId}
    `,
      ).toEqual([{ binding_id: result.resumedSegmentBindingId }]);
    }).pipe(Effect.provide(runtimeTestLayer)),
);

it.effect(
  "handles Main segment.switchProject blocking requests: idempotency, rejection, stale pointer invalidation with rollback, and approved switch",
  () =>
    Effect.gen(function* () {
      yield* seedBotAndProject({ includeInitialMainBinding: false });
      const sql = yield* SqlClient.SqlClient;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);

      const switchToB = (requestId: string, expectedVersion: number | null) =>
        dispatch({
          requestId: RequestId.make(requestId),
          expectedVersion: expectedVersion === null ? null : EntityVersion.make(expectedVersion),
          command: SegmentSwitchProjectCommand,
          payload: { botId, projectId: projectB },
        } as CommandEnvelope<typeof SegmentSwitchProjectCommand>);

      const first = yield* switchToB("switch-b-1", null);
      expect(first.outcome.kind).toBe("success");
      if (first.outcome.kind !== "success") return;
      const firstValue = decodeSegmentSwitch(first.outcome.value);
      expect(firstValue.kind).toBe("project_grant_pending");
      if (firstValue.kind !== "project_grant_pending") return;

      // Repeated switch with a distinct requestId while pending returns the same pending request.
      const second = yield* switchToB("switch-b-2", null);
      expect(second.outcome.kind).toBe("success");
      if (second.outcome.kind !== "success") return;
      const secondValue = decodeSegmentSwitch(second.outcome.value);
      expect(secondValue.kind).toBe("project_grant_pending");
      if (secondValue.kind !== "project_grant_pending") return;
      expect(secondValue.request.requestId).toBe(firstValue.request.requestId);
      expect(
        yield* sql`SELECT request_id FROM exodus_project_grant_requests WHERE status = 'pending'`,
      ).toHaveLength(1);

      // Rejecting leaves no grant and no Main binding.
      const rejected = yield* dispatch({
        requestId: RequestId.make("reject-switch-1"),
        command: RejectProjectGrantRequestCommand,
        payload: {
          requestId: firstValue.request.requestId,
          expectedVersion: firstValue.request.version,
          reason: "Stay in scratch mode",
        },
      });
      expect(rejected.outcome).toMatchObject({
        kind: "success",
        value: {
          rejectedWorkItem: null,
          request: {
            requestId: firstValue.request.requestId,
            status: "rejected",
            reason: "Stay in scratch mode",
          },
        },
      });
      expect(yield* sql`SELECT binding_id FROM exodus_current_bindings`).toEqual([]);

      // Create a second pending switch, move Main to projectless (bumping pointer version), then verify stale approval invalidates atomically.
      const staleCandidate = yield* switchToB("switch-b-stale-src", null);
      expect(staleCandidate.outcome.kind).toBe("success");
      if (staleCandidate.outcome.kind !== "success") return;
      const stalePending = decodeSegmentSwitch(staleCandidate.outcome.value);
      if (stalePending.kind !== "project_grant_pending") return;

      const movedToPersonal = yield* dispatch({
        requestId: RequestId.make("move-personal"),
        expectedVersion: null,
        command: SegmentSwitchProjectCommand,
        payload: { botId, projectId: null },
      } as CommandEnvelope<typeof SegmentSwitchProjectCommand>);
      expect(movedToPersonal.outcome.kind).toBe("success");
      expect(
        yield* sql`SELECT status FROM exodus_project_grant_requests WHERE request_id = ${stalePending.request.requestId}`,
      ).toEqual([{ status: "cancelled" }]);

      const staleApprove = yield* dispatch({
        requestId: RequestId.make("approve-stale-switch"),
        command: ApproveProjectGrantRequestCommand,
        payload: {
          requestId: stalePending.request.requestId,
          expectedVersion: stalePending.request.version,
        },
      });
      expect(staleApprove.outcome).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      expect(
        yield* sql`SELECT status FROM exodus_bot_project_grants WHERE bot_id = ${botId} AND project_id = ${projectB}`,
      ).toEqual([]);

      // Clean pending switch at pointer version 1, followed by approval switches Main to projectB.
      const freshSwitch = yield* switchToB("switch-b-fresh", 1);
      expect(freshSwitch.outcome.kind).toBe("success");
      if (freshSwitch.outcome.kind !== "success") return;
      const freshPending = decodeSegmentSwitch(freshSwitch.outcome.value);
      expect(freshPending.kind).toBe("project_grant_pending");
      if (freshPending.kind !== "project_grant_pending") return;
      expect(freshPending.request.requestId).not.toBe(stalePending.request.requestId);

      const approved = yield* dispatch({
        requestId: RequestId.make("approve-fresh-switch"),
        command: ApproveProjectGrantRequestCommand,
        payload: {
          requestId: freshPending.request.requestId,
          expectedVersion: freshPending.request.version,
        },
      });
      expect(approved.outcome.kind).toBe("success");
      if (approved.outcome.kind !== "success") return;
      const result = decodeApproveResult(approved.outcome.value);
      expect(result.request.status).toBe("approved");
      expect(result.grant).toMatchObject({ botId, projectId: projectB, status: "active" });
      expect(result.resumedWorkItem).toBeNull();
      expect(result.resumedSegmentBindingId).not.toBeNull();
      expect(
        yield* sql`SELECT binding_id FROM exodus_current_bindings WHERE conversation_id = ${mainCaller.conversationId}`,
      ).toEqual([{ binding_id: result.resumedSegmentBindingId }]);
      expect(
        yield* sql`SELECT project_id, status FROM exodus_execution_bindings WHERE binding_id = ${result.resumedSegmentBindingId!}`,
      ).toEqual([{ project_id: projectB, status: "valid" }]);
    }).pipe(Effect.provide(runtimeTestLayer)),
);

it.effect(
  "enforces human operate authorization, optimistic version conflicts, and terminal request invalidation",
  () =>
    Effect.gen(function* () {
      yield* seedBotAndProject({ includeInitialMainBinding: false });
      const operator = yield* makeCommandDispatch(operatorPrincipal);
      const unauthenticated = yield* makeCommandDispatch();
      const readOnly = yield* makeCommandDispatch(
        verifyHumanReadPrincipal({
          sessionId: "read-only-grant-session",
          subject: "owner",
          scopes: [AuthOrchestrationReadScope],
        }),
      );

      const pendingReceipt = yield* operator({
        requestId: RequestId.make("auth-switch"),
        expectedVersion: null,
        command: SegmentSwitchProjectCommand,
        payload: { botId, projectId: projectB },
      } as CommandEnvelope<typeof SegmentSwitchProjectCommand>);
      expect(pendingReceipt.outcome.kind).toBe("success");
      if (pendingReceipt.outcome.kind !== "success") return;
      const pending = decodeSegmentSwitch(pendingReceipt.outcome.value);
      if (pending.kind !== "project_grant_pending") return;

      const approveEnv: CommandEnvelope<typeof ApproveProjectGrantRequestCommand> = {
        requestId: RequestId.make("auth-approve"),
        command: ApproveProjectGrantRequestCommand,
        payload: {
          requestId: pending.request.requestId,
          expectedVersion: pending.request.version,
        },
      };
      const rejectEnv: CommandEnvelope<typeof RejectProjectGrantRequestCommand> = {
        requestId: RequestId.make("auth-reject"),
        command: RejectProjectGrantRequestCommand,
        payload: {
          requestId: pending.request.requestId,
          expectedVersion: pending.request.version,
        },
      };

      expect(yield* Effect.flip(unauthenticated(approveEnv))).toEqual({
        _tag: "permission_denied",
      });
      expect(yield* Effect.flip(unauthenticated(rejectEnv))).toEqual({ _tag: "permission_denied" });
      expect(yield* Effect.flip(readOnly(approveEnv))).toEqual({ _tag: "permission_denied" });
      expect(yield* Effect.flip(readOnly(rejectEnv))).toEqual({ _tag: "permission_denied" });

      const staleReject = yield* operator({
        requestId: RequestId.make("stale-reject"),
        command: RejectProjectGrantRequestCommand,
        payload: {
          requestId: pending.request.requestId,
          expectedVersion: EntityVersion.make(9),
        },
      });
      expect(staleReject.outcome).toEqual({
        kind: "error",
        error: { _tag: "version_conflict", expectedVersion: 9, actualVersion: 1 },
      });

      const staleApprove = yield* operator({
        requestId: RequestId.make("stale-approve"),
        command: ApproveProjectGrantRequestCommand,
        payload: {
          requestId: pending.request.requestId,
          expectedVersion: EntityVersion.make(9),
        },
      });
      expect(staleApprove.outcome).toEqual({
        kind: "error",
        error: { _tag: "version_conflict", expectedVersion: 9, actualVersion: 1 },
      });

      const approved = yield* operator(approveEnv);
      expect(approved.outcome.kind).toBe("success");

      // Further approve/reject calls on an already-terminal request fail with target_invalidated.
      const afterApproveReject = yield* operator(rejectEnv);
      expect(afterApproveReject.outcome).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      const secondApprove = yield* operator({
        ...approveEnv,
        requestId: RequestId.make("auth-approve-again"),
      });
      expect(secondApprove.outcome).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
    }).pipe(Effect.provide(runtimeTestLayer)),
);
