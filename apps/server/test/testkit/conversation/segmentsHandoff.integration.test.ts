import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics nodeBuiltinImport:off - verify the installed pinned test runtime at suite registration.
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderThreadId,
  EntityVersion,
  RequestId,
  Revision,
  type MessageId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  CompactionId,
  RestartSummaryConfirmationCardL1,
  SegmentConfirmRestartSummaryCommand,
  SegmentRestartCommand,
  SegmentSwitchProjectCommand,
  SegmentSwitchResult,
  type SegmentSwitchSuccess,
} from "@exodus/contracts/conversation";
import { GrantBotProjectCommand, RevokeBotProjectCommand } from "@exodus/contracts/access";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import * as BotService from "../../../src/bot/identity/BotService.ts";
import {
  insertCompactionRecordInTx,
  readHandoffEvidenceByBinding,
} from "../../../src/conversation/chapter/chapterStore.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { listExecutionAdoptions } from "../../../src/execution/binding/executionAdoption.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { mainMessageSourceId } from "../../../src/source/reader/mainMessageSources.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeSwitch = Schema.decodeUnknownSync(SegmentSwitchResult);
const decodeCard = Schema.decodeUnknownSync(RestartSummaryConfirmationCardL1);

const persistCompaction = Effect.fn("SegmentHandoffIntegration.persistCompaction")(function* (
  binding: SegmentSwitchSuccess["binding"],
  id: string,
  text: string,
  sources: ReadonlyArray<SourceRevisionRef>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* insertCompactionRecordInTx(sql, {
    compactionId: CompactionId.make(id),
    conversationId: binding.conversationId,
    bindingId: binding.bindingId,
    threadId: binding.threadId,
    settledRunId: null,
    providerThreadId: ProviderThreadId.make("persisted-pi-provider-thread"),
    sessionFile: null,
    piEntryId: id,
    firstKeptEntryId: null,
    summaryText: text,
    coveredRunOrdinalFrom: 1,
    coveredRunOrdinalTo: 1,
    constituentSources: sources,
    beforeTokenCount: 2000,
    afterTokenCount: 100,
    createdAt: DateTime.formatIso(yield* DateTime.now),
  });
});

const terminal = Effect.fn("SegmentHandoffIntegration.terminal")(function* (
  orchestrator: InternalCommandWrites["Service"],
  send: { readonly threadId: ThreadId; readonly messageId: MessageId },
) {
  return Option.getOrThrow(
    yield* (yield* EventSinkV2)
      .stream({
        bounded: true,
        threadId: send.threadId,
        afterSequence: 0,
        eventType: "run.updated",
      })
      .pipe(
        Stream.filterMap(({ event }) =>
          event.type === "run.updated" &&
          event.payload.userMessageId === send.messageId &&
          ["completed", "interrupted", "failed", "cancelled"].includes(event.payload.status)
            ? Result.succeed(event.payload)
            : Result.failVoid,
        ),
        Stream.runHead,
        Effect.timeout("20 seconds"),
      ),
  );
});

it.live(
  "runs segments independently and delivers authorized continuity only on the destination prompt",
  () =>
    Effect.gen(function* () {
      const aArrived = Promise.withResolvers<void>();
      const aGate = Promise.withResolvers<void>();
      const bArrived = Promise.withResolvers<void>();
      const bGate = Promise.withResolvers<void>();
      const queuedArrived = Promise.withResolvers<void>();
      const queuedGate = Promise.withResolvers<void>();
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [{ text: "Project A original reply" }],
            beforeReply: () => {
              aArrived.resolve();
              return aGate.promise;
            },
          },
          {
            chunks: [{ text: "PROJECT_B_INTERVENING_REPLY" }],
            beforeReply: () => {
              bArrived.resolve();
              return bGate.promise;
            },
          },
          {
            chunks: [{ text: "A queued reply held for stop" }],
            beforeReply: () => {
              queuedArrived.resolve();
              return queuedGate.promise;
            },
          },
          { chunks: [{ text: "A resumed reply" }] },
          { chunks: [{ text: "Clean restart reply" }] },
          { chunks: [{ text: "Authorized summary reply" }] },
          { chunks: [{ text: "Restart with summary reply" }] },
          { chunks: [{ text: "Replacement reply" }] },
          { chunks: [{ text: "Projectless rescue reply" }] },
        ],
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          aGate.resolve();
          bGate.resolve();
          queuedGate.resolve();
        }),
      );
      const provider = {
        instanceId: pi.instanceId,
        driver: PI_DRIVER_KIND,
        enabled: true,
        installed: true,
        version: "1.6.0",
        status: "ready",
        auth: { status: "authenticated", type: "pi" },
        checkedAt: "2026-11-20T00:00:00.000Z",
        models: [
          {
            slug: "local-contract/baseline",
            name: "Baseline",
            isCustom: false,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      } satisfies ServerProvider;

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
        const bots = yield* BotService.BotService;
        const main = yield* MainService;
        const dispatchCommand = yield* makeCommandDispatch(operatorPrincipal);
        const projects = yield* ProjectService;
        const orchestrator = yield* InternalCommandWrites;
        const projectionReads = yield* ProjectionStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const fs = yield* FileSystem.FileSystem;
        const cwdA = yield* fs.makeTempDirectoryScoped({ prefix: "main-segment-a-" });
        const cwdB = yield* fs.makeTempDirectoryScoped({ prefix: "main-segment-b-" });
        const projectA = ProjectId.make("segment-project-a");
        const projectB = ProjectId.make("segment-project-b");
        for (const [projectId, workspaceRoot] of [
          [projectA, cwdA],
          [projectB, cwdB],
        ] as const) {
          yield* projects.create({
            commandId: CommandId.make(`create-${projectId}`),
            projectId,
            workspaceRoot,
            title: projectId,
          });
        }
        const { bot } = yield* bots.createBot({
          name: "Segment continuity",
          identityColor: "green",
          defaultModel: {
            instanceId: pi.instanceId,
            model: "local-contract/baseline",
            effort: "off",
          },
        });
        type SegmentHandoffCommandTag =
          | typeof SegmentSwitchProjectCommand
          | typeof SegmentRestartCommand
          | typeof SegmentConfirmRestartSummaryCommand
          | typeof GrantBotProjectCommand
          | typeof RevokeBotProjectCommand;
        const dispatch = <K extends SegmentHandoffCommandTag>(
          name: string,
          expectedVersion: CommandEnvelope<K>["expectedVersion"],
          command: K,
          payload: Omit<CommandEnvelope<K>["payload"], "botId"> = {} as Omit<
            CommandEnvelope<K>["payload"],
            "botId"
          >,
        ) =>
          dispatchCommand<K>({
            requestId: RequestId.make(name),
            expectedVersion,
            command,
            payload: { botId: bot.botId, ...payload },
          } as CommandEnvelope<K>);
        const change = Effect.fn("SegmentHandoffIntegration.change")(function* <
          K extends SegmentHandoffCommandTag,
        >(
          name: string,
          version: CommandEnvelope<K>["expectedVersion"],
          command: K,
          payload?: Omit<CommandEnvelope<K>["payload"], "botId">,
        ) {
          const count = pi.endpoint.requestCount;
          const receipt = yield* dispatch(name, version, command, payload);
          expect(pi.endpoint.requestCount).toBe(count);
          if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome.error);
          return receipt.outcome.value;
        });

        // Project selection is explicit and read access is implicit.
        expect(yield* sql`SELECT request_id FROM exodus_project_grant_requests`).toEqual([]);
        expect(yield* sql`SELECT binding_id FROM exodus_execution_bindings`).toEqual([]);
        expect(yield* sql`SELECT thread_id FROM exodus_threads`).toEqual([]);
        const grant = yield* dispatch("grant-a", null, GrantBotProjectCommand, {
          projectId: projectA,
          reason: "Allow segment execution",
        });
        expect(grant.outcome.kind).toBe("success");
        const a = decodeSwitch(
          yield* change("enter-a", null, "segment.switchProject", { projectId: projectA }),
        );
        assert(a.kind === "switched");
        const firstA = (yield* main.send({ botId: bot.botId, text: "Project A original question" }))
          .result;
        yield* Effect.promise(() => aArrived.promise).pipe(Effect.timeout("12 seconds"));
        const queuedA = (yield* main.send({ botId: bot.botId, text: "Run from A after switching" }))
          .result;

        const b = decodeSwitch(
          yield* change("enter-b", a.binding.version, "segment.switchProject", {
            projectId: projectB,
          }),
        );
        assert(b.kind === "switched");
        expect(yield* sql`SELECT request_id FROM exodus_project_grant_requests`).toEqual([]);
        expect(
          yield* sql`SELECT access FROM exodus_bot_project_grants WHERE project_id=${projectB}`,
        ).toEqual([]);
        const sentB = (yield* main.send({
          botId: bot.botId,
          text: "PROJECT_B_INTERVENING_QUESTION",
        })).result;
        yield* Effect.promise(() => bArrived.promise).pipe(Effect.timeout("12 seconds"));
        aGate.resolve();
        const completedA = yield* terminal(orchestrator, firstA);
        expect(completedA.status).toBe("completed");
        yield* Effect.promise(() => queuedArrived.promise).pipe(Effect.timeout("12 seconds"));
        const recordsA = yield* projectionReads.getThreadRecords(a.binding.threadId, ["runs"]);
        const runningA = recordsA.runs.find(
          ({ userMessageId }) => userMessageId === queuedA.messageId,
        );
        assert(runningA?.activeAttemptId != null);
        // The current Main pointer is B. Check Pi's observed process location before Stop.
        const host = NodeOS.hostname();
        expect(runningA.executionLocation).toEqual({ host, cwd: NodeFS.realpathSync(cwdA) });
        const stopped = yield* main.stopRun({
          botId: bot.botId,
          runId: runningA.id,
          expectedVersion: runningA.activeAttemptId,
        });
        expect(stopped.result.threadId).toBe(a.binding.threadId);
        const interrupted = yield* terminal(orchestrator, queuedA);
        expect(interrupted.status).toBe("interrupted");
        const recordsB = yield* projectionReads.getThreadRecords(b.binding.threadId, ["runs"]);
        const runningB = recordsB.runs.find(
          ({ userMessageId }) => userMessageId === sentB.messageId,
        );
        expect(runningB).toMatchObject({
          status: "running",
          executionLocation: { host, cwd: NodeFS.realpathSync(cwdB) },
        });
        bGate.resolve();
        const completedB = yield* terminal(orchestrator, sentB);
        expect(completedB.status).toBe("completed");
        expect(yield* listExecutionAdoptions(completedA.id)).toMatchObject([
          { workspaceIdentity: { cwd: cwdA } },
        ]);
        expect(yield* listExecutionAdoptions(interrupted.id)).toMatchObject([
          { workspaceIdentity: { cwd: cwdA } },
        ]);
        expect(yield* listExecutionAdoptions(completedB.id)).toMatchObject([
          { workspaceIdentity: { cwd: cwdB } },
        ]);

        const back = decodeSwitch(
          yield* change("resume-a", b.binding.version, "segment.switchProject", {
            projectId: projectA,
          }),
        );
        assert(back.kind === "switched");
        expect(back.binding.threadId).toBe(a.binding.threadId);
        const pause = (yield* projectionReads.getThreadRecords(a.binding.threadId, ["runs"])).thread
          .queuePause;
        const resumed = (yield* main.send({
          botId: bot.botId,
          text: "Continue in A",
          ...(pause?.hold == null
            ? {}
            : {
                heldQueueDisposition: {
                  action: "clear_and_send",
                  expectedPauseVersion: pause.version,
                } as const,
              }),
        })).result;
        const resumedRun = yield* terminal(orchestrator, resumed);
        expect(resumedRun.status).toBe("completed");
        const resumedPrompt = JSON.stringify(pi.endpoint.requests[3]?.body);
        expect(resumedPrompt).toContain("PROJECT_B_INTERVENING_QUESTION");
        expect(resumedPrompt).toContain("PROJECT_B_INTERVENING_REPLY");
        const evidence = yield* readHandoffEvidenceByBinding(sql, a.binding.bindingId);
        expect(evidence.find(({ handoffId }) => handoffId === back.handoffId)).toMatchObject({
          targetRunId: resumedRun.id,
          deliveredAt: expect.any(String),
          includedSources: expect.arrayContaining([
            expect.objectContaining({ sourceId: mainMessageSourceId(sentB.messageId) }),
          ]),
        });

        const clean = decodeSwitch(
          yield* change("clean-restart", back.binding.version, "segment.restart"),
        );
        assert(clean.kind === "switched");
        expect(clean.binding.threadId).not.toBe(a.binding.threadId);
        const cleanSend = (yield* main.send({ botId: bot.botId, text: "CLEAN_CONTEXT_SURVIVES" }))
          .result;
        expect((yield* terminal(orchestrator, cleanSend)).status).toBe("completed");
        expect(JSON.stringify(pi.endpoint.requests[4]?.body)).not.toContain(
          "PROJECT_B_INTERVENING",
        );
        const cleanSource = yield* lookupFormalSource(mainMessageSourceId(cleanSend.messageId));
        const bSource = yield* lookupFormalSource(mainMessageSourceId(sentB.messageId));
        assert(cleanSource !== undefined && bSource !== undefined);
        const authorizedCompaction = yield* persistCompaction(
          clean.binding,
          "authorized-summary",
          "AUTHORIZED_COMPACTION_SUMMARY",
          [cleanSource],
        );
        const authorizedCard = decodeCard(
          yield* change("preview-authorized-restart", clean.binding.version, "segment.restart", {
            mode: "with_summary",
          }),
        );
        expect(authorizedCard.compactionId).toBe(authorizedCompaction.compactionId);
        const authorizedRestart = decodeSwitch(
          yield* change(
            "confirm-authorized-restart",
            clean.binding.version,
            "segment.confirmRestartSummary",
            {
              sourceBindingId: authorizedCard.sourceBindingId,
              compactionId: authorizedCard.compactionId,
              includeRecentHistory: false,
            },
          ),
        );
        assert(authorizedRestart.kind === "switched");
        const authorizedSend = (yield* main.send({
          botId: bot.botId,
          text: "Continue the authorized summary",
        })).result;
        expect((yield* terminal(orchestrator, authorizedSend)).status).toBe("completed");
        expect(JSON.stringify(pi.endpoint.requests[5]?.body)).toContain(
          "AUTHORIZED_COMPACTION_SUMMARY",
        );
        const authorizedSource = yield* lookupFormalSource(
          mainMessageSourceId(authorizedSend.messageId),
        );
        assert(authorizedSource !== undefined);
        const mixed = yield* persistCompaction(
          authorizedRestart.binding,
          "mixed-summary",
          "MIXED_SUMMARY_MUST_NOT_LEAK",
          [authorizedSource, bSource],
        );
        const card = decodeCard(
          yield* change("preview-restart", authorizedRestart.binding.version, "segment.restart", {
            mode: "with_summary",
          }),
        );
        expect(card.compactionId).toBe(mixed.compactionId);
        expect(card.compactionSummaryPreview).toBe("MIXED_SUMMARY_MUST_NOT_LEAK");
        const continued = decodeSwitch(
          yield* change(
            "confirm-restart",
            authorizedRestart.binding.version,
            "segment.confirmRestartSummary",
            {
              sourceBindingId: card.sourceBindingId,
              compactionId: card.compactionId,
              includeRecentHistory: false,
              explicitSources: [{ sourceId: cleanSource.sourceId, revision: cleanSource.revision }],
            },
          ),
        );
        assert(continued.kind === "switched");
        expect(continued.binding.threadId).not.toBe(authorizedRestart.binding.threadId);
        const revoked = yield* dispatch("revoke-b", null, RevokeBotProjectCommand, {
          projectId: projectB,
          reason: "Revoke before the first destination prompt",
        });
        expect(revoked.outcome.kind).toBe("success");
        const next = (yield* main.send({ botId: bot.botId, text: "Continue authorized context" }))
          .result;
        const continuedRun = yield* terminal(orchestrator, next);
        expect(continuedRun.status).toBe("completed");
        expect(JSON.stringify(pi.endpoint.requests[6]?.body)).toContain("CLEAN_CONTEXT_SURVIVES");
        expect(JSON.stringify(pi.endpoint.requests[6]?.body)).not.toContain(
          "MIXED_SUMMARY_MUST_NOT_LEAK",
        );
        expect(yield* readHandoffEvidenceByBinding(sql, continued.binding.bindingId)).toMatchObject(
          [
            {
              targetRunId: continuedRun.id,
              droppedMixedSummary: true,
              summaryDroppedReason: "project_grant_revoked",
              includedSources: [{ sourceId: cleanSource.sourceId, revision: cleanSource.revision }],
            },
          ],
        );

        yield* sql`
        UPDATE exodus_source_refs SET deleted_at = created_at WHERE source_id = ${cleanSource.sourceId}
      `;
        const replacement = (yield* main.send({
          botId: bot.botId,
          text: "Send after invalidation",
        })).result;
        expect(replacement.bindingCreated).toBe(true);
        expect(replacement.projectId).toBe(projectA);
        expect(replacement.threadId).not.toBe(continued.binding.threadId);
        const replacedRun = yield* terminal(orchestrator, replacement);
        expect(replacedRun.status).toBe("completed");
        expect(
          yield* sql`
            SELECT target_snapshot_id, target_run_id FROM exodus_handoff_evidence
            WHERE target_binding_id = ${replacement.bindingId}
          `,
        ).toEqual([{ target_snapshot_id: replacement.snapshotId, target_run_id: replacedRun.id }]);
        expect(JSON.stringify(pi.endpoint.requests[7]?.body)).not.toContain(
          "CLEAN_CONTEXT_SURVIVES",
        );
        expect(
          yield* sql`
        SELECT status, invalidation_reason FROM exodus_execution_bindings
        WHERE binding_id = ${continued.binding.bindingId}
      `,
        ).toEqual([{ status: "invalidated", invalidation_reason: "handoff_source_changed" }]);
        expect(yield* readHandoffEvidenceByBinding(sql, replacement.bindingId)).toMatchObject([
          {
            reason: "invalidation_replacement",
            sourceBindingId: continued.binding.bindingId,
            targetRunId: replacedRun.id,
            includedSources: [],
          },
        ]);
        const revokeCurrent = yield* dispatch(
          "revoke-a",
          Revision.make(1),
          RevokeBotProjectCommand,
          {
            projectId: projectA,
            reason: "Revoke the active project",
          },
        );
        expect(revokeCurrent.outcome.kind).toBe("success");
        const rejectedSend = yield* main
          .send({ botId: bot.botId, text: "Cannot target revoked scope" })
          .pipe(Effect.flip);
        expect(rejectedSend.reason).toBe("project_grant_required");
        expect(pi.endpoint.requestCount).toBe(8);
        const personal = decodeSwitch(
          yield* change(
            "resume-in-personal",
            EntityVersion.make(continued.binding.version + 1),
            "segment.switchProject",
            { projectId: null },
          ),
        );
        assert(personal.kind === "switched");
        const personalSend = (yield* main.send({
          botId: bot.botId,
          text: "Continue in personal space",
        })).result;
        expect(personalSend.projectId).toBeNull();
        expect((yield* terminal(orchestrator, personalSend)).status).toBe("completed");
        expect(pi.endpoint.requestCount).toBe(9);
      }).pipe(Effect.provide(productionPiLayer(pi, { provider })));
    }).pipe(Effect.provide(piTestServices)),
);
