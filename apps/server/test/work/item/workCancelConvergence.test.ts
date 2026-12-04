import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { ProviderInstanceId, RequestId, RunId } from "@exodus/contracts/protocol/identity";
import { WorkCancelCommand } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  layer,
  layerNoScratchProjects,
  projectA,
  seedMainBot,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import { ThreadManagementProviderInstanceDisabledError } from "../../../src/execution/engine/threads/management/threadManagementTypes.ts";
import { ThreadManagementService } from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { RuntimePolicyV2 } from "../../../src/execution/engine/projects/RuntimePolicy.ts";
import { layer as eventStoreLayer } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { layer as workReconcilerLayer } from "../../../src/work/attempt/workReconciler.ts";
import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
} from "../../../src/work/item/workStore.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";

const runId = RunId.make("run:cancel-fault");
const snapshotId = ExecutionSnapshotId.make("snapshot:cancel-fault");

it.effect(
  "a failed worker stop still converges when the cancelled run emits no later events",
  () => {
    const stops = Ref.makeUnsafe(0);
    const sqlHolder = Ref.makeUnsafe<SqlClient.SqlClient | undefined>(undefined);
    return Effect.gen(function* () {
      yield* Ref.set(sqlHolder, yield* SqlClient.SqlClient);
      yield* seedMainBot();
      yield* seedWorker();
      const created = yield* createWorkItemWithInitialAttemptInTx({
        goal: "Hold a long tool",
        completionCondition: "The tool finishes",
        origin: {
          conversationId: workerCaller.conversationId,
          bindingId: workerCaller.bindingId,
          initiator: { kind: "bot", botId: workerCaller.botId },
          audience: { kind: "bot_private", botId: workerCaller.botId },
          messageId: null,
        },
        responsibleBotId: workerCaller.botId,
        projectId: workerCaller.projectId,
        bindingId: workerCaller.bindingId,
        childThreadId: workerCaller.threadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
      });
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-11-26T00:00:00.000Z";
      yield* sql`
        INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id) VALUES (
          ${snapshotId},
          ${JSON.stringify({
            snapshotId,
            bindingId: workerCaller.bindingId,
            bindingGeneration: 1,
            t3ThreadId: workerCaller.threadId,
          })},
          ${runId}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES (
          ${runId}, ${workerCaller.threadId}, 1, 'pi', 'running', ${now}, '{}'
        )
      `;
      yield* sql`
        UPDATE exodus_work_attempts
        SET run_id = ${runId},
            execution_snapshot_id = ${snapshotId},
            phase = 'result_pending',
            version = version + 1,
            updated_at = ${now}
        WHERE attempt_id = ${created.attempt.attemptId}
      `;

      const service = yield* WorkService;
      const receipt = yield* service.dispatch({
        command: WorkCancelCommand,
        requestId: RequestId.make("cancel-stop-fault"),
        payload: {
          workItemId: created.workItem.workItemId,
          expectedVersion: created.workItem.version,
        },
      });
      expect(receipt.outcome.kind).toBe("success");
      expect(yield* readWorkItemInTx(created.workItem.workItemId)).toMatchObject({
        status: "cancelled",
      });

      let settled = yield* readWorkAttemptInTx(created.attempt.attemptId);
      for (let step = 0; settled?.phase !== "result_committed" && step < 20; step++) {
        yield* TestClock.adjust("1 second");
        settled = yield* readWorkAttemptInTx(created.attempt.attemptId);
      }
      if (settled?.phase !== "result_committed") {
        const seen = yield* Ref.get(stops);
        return yield* Effect.die(`Cancelled worker stop did not converge (stops=${seen})`);
      }
      expect(settled).toMatchObject({
        phase: "result_committed",
        terminalOutcome: "interrupted",
        runId,
      });
      expect(yield* Ref.get(stops)).toBeGreaterThanOrEqual(2);
      expect(
        yield* sql<{ readonly status: string }>`
          SELECT status FROM orchestration_v2_projection_runs WHERE run_id = ${runId}
        `,
      ).toEqual([{ status: "interrupted" }]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(workLayer, workReconcilerLayer).pipe(
          Layer.provide(
            Layer.mergeAll(
              eventStoreLayer,
              Layer.mock(ThreadManagementService)({
                dispatch: (command) =>
                  Effect.gen(function* () {
                    if (command.type !== "thread.stop") return { sequence: 0, storedEvents: [] };
                    const seen = yield* Ref.updateAndGet(stops, (count) => count + 1);
                    if (seen === 1) {
                      return yield* new ThreadManagementProviderInstanceDisabledError({
                        projectId: projectA,
                        instanceId: ProviderInstanceId.make("stop-injected"),
                      });
                    }
                    const current = yield* Ref.get(sqlHolder);
                    if (current === undefined) return yield* Effect.die("SQLite client is missing");
                    yield* current`
                      UPDATE orchestration_v2_projection_runs
                      SET status = 'interrupted'
                      WHERE run_id = ${runId}
                    `.pipe(Effect.orDie);
                    return { sequence: seen, storedEvents: [] };
                  }),
              }),
              Layer.mock(RuntimePolicyV2)({}),
              Layer.mock(ProjectStoreV2)({}),
              Layer.mock(ProviderInstanceRegistry)({}),
              Layer.mock(ProviderRegistry)({}),
              layerNoScratchProjects,
              layerWorkBotParticipant,
              NodeServices.layer,
            ),
          ),
          Layer.provideMerge(layer),
        ),
      ),
    );
  },
);
