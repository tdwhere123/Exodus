// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the pinned local Pi fixture.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import { CommandId, ProjectId, RequestId } from "@exodus/contracts/protocol/identity";
import { StartWorkerResult, type StartWorkerPayload } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeWorkLocationCommands } from "../../../src/conversation/location/workLocationCommands.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { runDaemonWithOptions } from "../../../src/execution/engine/effects/EffectWorker.ts";
import { ProjectionStoreV2 } from "../../../src/execution/engine/projection/ProjectionStore.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { readWorkAttemptByChildThreadInTx } from "../../../src/work/item/workStore.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject, operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { productionPiLayer } from "./executionRuntime.testkit.ts";
import { waitForExodusCommit } from "./waitForExodusCommit.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeWorkerResult = Schema.decodeUnknownEffect(StartWorkerResult);

it.live(
  "admits a locked Worker through human confirmation once and dispatches the original run to Pi",
  () =>
    Effect.gen(function* () {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [{ text: "Parent finished." }],
            beforeReply: () => {
              entered.resolve();
              return release.promise;
            },
          },
          { chunks: [{ text: "Confirmed Worker completed." }] },
        ],
      });
      yield* Effect.addFinalizer(() => Effect.sync(release.resolve));
      const targetCwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "worker-approved-location-",
      });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const work = yield* WorkService;
        const main = yield* MainService;
        const { bot, mainConversation } = yield* (yield* BotService).createBot({
          name: "Locked Worker Origin",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const projectId = ProjectId.make("approved-worker-location");
        yield* (yield* ProjectService).create({
          projectId,
          workspaceRoot: targetCwd,
          title: "Approved Worker project",
          commandId: CommandId.make("create-approved-worker-project"),
        });
        expect(
          (yield* grantProject("grant-worker-location", {
            botId: bot.botId,
            projectId,
            access: "work",
          })).outcome.kind,
        ).toBe("success");
        yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const { result } = yield* main.send({
          requestId: RequestId.make("locked-worker-parent"),
          botId: bot.botId,
          text: "Prepare the approved report in a Worker",
        });
        yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("15 seconds"));
        const caller = yield* (yield* SourceAuthorization).readLiveCallerByThread(result.threadId);
        assert(caller);
        const parent = (yield* (yield* ProjectionStoreV2).getThreadProjection(result.threadId))
          .runs[0];
        assert(parent);
        const [binding] = yield* sql<{ version: number }>`SELECT version
        FROM exodus_execution_bindings WHERE binding_id = ${caller.bindingId}`;
        assert(binding);
        const conversationId = mainConversation.conversationId;
        const commands = yield* makeWorkLocationCommands();
        const setLock = (requestId: string, expectedVersion: number) =>
          commands(
            {
              action: "set_lock",
              requestId: RequestId.make(requestId),
              conversationId,
              expectedVersion,
              bindingId: caller.bindingId,
              bindingVersion: binding.version,
              locked: true,
            },
            operatorPrincipal,
          );
        const locked = yield* setLock("lock-worker-origin", 1);
        assert("outcome" in locked && locked.outcome.kind === "success");
        const payload: StartWorkerPayload = {
          origin: {
            conversationId,
            bindingId: caller.bindingId,
            messageId: null,
            initiator: { kind: "bot", botId: bot.botId },
            audience: { kind: "bot_private", botId: bot.botId },
          },
          responsibleBotId: bot.botId,
          projectId,
          parentRunId: parent.id,
          goal: "Prepare the approved report",
          completionCondition: "Return the report",
          prompt: "Prepare only the approved report in the target project.",
        };
        const actor = { kind: "bot", caller, runId: parent.id } as const;
        const start = (requestId: string, proposed = payload) =>
          work.startWorker({ requestId: RequestId.make(requestId), payload: proposed }, actor);
        const confirm = (requestId: string, expectedVersion: number) =>
          commands(
            {
              action: "confirm",
              requestId: RequestId.make(requestId),
              conversationId,
              expectedVersion,
              target: {
                action: "worker",
                bindingId: caller.bindingId,
                bindingVersion: binding.version,
                environmentId: "local",
                cwd: targetCwd,
                runId: parent.id,
                payload,
              },
            },
            operatorPrincipal,
          );
        const denied = { kind: "error", error: { _tag: "permission_denied" } };
        expect((yield* start("locked-without-confirmation")).outcome).toMatchObject(denied);
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(1);

        const expiring = yield* confirm("confirm-expiring-worker", 2);
        expect(expiring).toMatchObject({ outcome: { kind: "success" } });
        // Expire only the fixture's consent; production confirmation and admission remain real.
        yield* sql`UPDATE exodus_work_location_confirmations
        SET expires_at = '2000-01-01T00:00:00.000Z' WHERE conversation_id = ${conversationId}`;
        expect((yield* start("expired-worker-confirmation")).outcome).toMatchObject(denied);

        const stale = yield* confirm("confirm-before-lock-change", 2);
        assert("outcome" in stale && stale.outcome.kind === "success");
        const relocked = yield* setLock("renew-worker-lock", 2);
        assert("outcome" in relocked && relocked.outcome.kind === "success");
        expect((yield* start("stale-worker-confirmation")).outcome).toMatchObject(denied);

        const approved = yield* confirm("confirm-current-worker", 3);
        assert("outcome" in approved && approved.outcome.kind === "success");
        expect(yield* confirm("confirm-current-worker", 3)).toEqual(approved);
        expect(yield* confirm("duplicate-before-consumption", 3)).toMatchObject({
          outcome: { kind: "error", error: { _tag: "target_invalidated" } },
        });
        expect(
          (yield* start("changed-worker-prompt", { ...payload, prompt: "Do something else" }))
            .outcome,
        ).toMatchObject(denied);
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
        expect(
          yield* sql`SELECT confirmation_id FROM exodus_work_location_confirmations
        WHERE conversation_id = ${conversationId} AND consumed_at IS NOT NULL`,
        ).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(1);

        const receipt = yield* start("accepted-confirmed-worker");
        assert(receipt.outcome.kind === "success");
        const accepted = yield* decodeWorkerResult(receipt.outcome.value);
        expect(accepted.attempt.parentRunId).toBe(parent.id);
        expect(yield* start("accepted-confirmed-worker")).toEqual(receipt);
        expect((yield* start("duplicate-confirmed-worker")).outcome).toMatchObject(denied);
        const repeated = yield* confirm("confirm-consumed-worker-again", 3);
        expect(repeated).toMatchObject({
          outcome: { kind: "error", error: { _tag: "target_invalidated" } },
        });
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([
          { attempt_id: accepted.attempt.attemptId },
        ]);
        expect(
          yield* sql`SELECT resource_id FROM exodus_work_location_confirmations
        WHERE conversation_id = ${conversationId} AND consumed_at IS NOT NULL`,
        ).toEqual([{ resource_id: accepted.attempt.attemptId }]);
        const terminal = yield* waitForExodusCommit(
          readWorkAttemptByChildThreadInTx(accepted.childThreadId),
          (attempt) => attempt?.phase === "result_committed",
          "10 seconds",
        );
        expect(terminal).toMatchObject({
          terminalOutcome: "completed",
          parentRunId: parent.id,
          attemptId: accepted.attempt.attemptId,
        });
        expect(pi.endpoint.requests).toHaveLength(2);
        expect(JSON.stringify(pi.endpoint.requests[1]?.body)).toContain(payload.prompt);
      }).pipe(Effect.ensuring(Effect.sync(release.resolve)), Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
