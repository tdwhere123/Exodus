// @effect-diagnostics nodeBuiltinImport:off - check only the pinned Pi executable.
import { MessageId as ConversationMessageId } from "@exodus/contracts/conversation";
import * as NodeFS from "node:fs";
import { assert, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  mcpClientScopes,
} from "@exodus/contracts/access";
import {
  AuthSessionId,
  MessageId,
  ProjectId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import {
  BotHostGrants,
  layer as hostGrantsLayer,
} from "../../../src/access/project-grants/BotHostGrants.ts";
import * as HostResources from "../../../src/host/perception/telemetry/HostResources.ts";
import { putInboundPeerWorkerGrant } from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { WorkOriginNoticeWrites } from "../../../src/execution/kernel/BindingExecution.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { PeerMcpClient } from "../../../src/host/connection/peer/PeerMcpClient.ts";
import { flushOwedOriginConfirmations } from "../../../src/work/attempt/originConfirmation.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { readWorkAttemptInTx } from "../../../src/work/item/workStore.ts";
import { driveRemoteAttempt } from "../../../src/work/remote/remoteWorkerDriver.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
} from "../../host/connection/peer/PeerLinks.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { makeRemotePiHost, waitUntil } from "./remotePiHost.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const projectId = ProjectId.make("main-return-receiver");
const owner = verifyHumanOperatePrincipal({
  sessionId: "main-return-owner",
  subject: "owner",
  scopes: [AuthAccessWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;

it.live("returns a paired Host's Pi result to the production Main that started its Worker", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const parentEntered = Promise.withResolvers<void>();
      const releaseParent = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => releaseParent.resolve()));
      const senderPi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [{ text: "The remote work is delegated." }],
            beforeReply: () => {
              parentEntered.resolve();
              return releaseParent.promise;
            },
          },
          { chunks: [{ text: "I received the remote conclusion." }] },
        ],
      });
      const receiverPi = yield* makePiTestHarness({
        replies: [{ chunks: [{ text: "Remote Main return evidence." }] }],
      });
      const receiver = yield* makeRemotePiHost(receiverPi);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const bots = yield* BotService;
        const main = yield* MainService;
        const projections = yield* ProjectionStoreV2;
        const { bot } = yield* bots.createBot({
          name: "Remote Main",
          identityColor: "sage",
          defaultModel: { instanceId: senderPi.instanceId, model: senderPi.model, effort: "off" },
        });
        const linked = yield* Layer.build(
          layerLinkingEnvironment(
            descriptorOf("main-sender", "Main sender"),
            undefined,
            Layer.succeed(SqlClient.SqlClient, sql),
            senderPi.home,
          ),
        );
        const links = Context.get(linked, PeerLinks);
        const pairing = yield* receiver.auth.issuePairingCredential({
          scopes: mcpClientScopes("full-access"),
        });
        yield* links.link({
          url: receiver.url,
          pairingCode: pairing.credential,
          access: "full-access",
        });
        const peerSession = (yield* receiver.auth.listSessions()).find(
          (session) => session.subject === "mcp-client",
        );
        assert.isDefined(peerSession);
        const receiverSql = Context.get(receiver.context, SqlClient.SqlClient);
        yield* receiverSql`INSERT INTO exodus_projects
        (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectId}, 'Receiver', ${receiverPi.cwd}, '[]', '2026-12-26', '2026-12-26')`;
        yield* putInboundPeerWorkerGrant(
          {
            peerSessionId: AuthSessionId.make(peerSession!.sessionId),
            delegatedAlias: bot.botId,
            projectId,
            expectedRevision: null,
            profile: {
              modelSelection: {
                instanceId: receiverPi.instanceId,
                model: receiverPi.model,
                effort: "off",
              },
              workspaceStrategy: "project_root",
              access: "auto-accept-edits",
              allowedToolIds: [],
            },
          },
          owner,
        ).pipe(Effect.provide(receiver.context));
        yield* (yield* BotHostGrants).grant({
          botId: bot.botId,
          environmentId: receiver.descriptor.environmentId,
          projectId,
          capabilityCeiling: ["read", "dispatch"],
          expectedRevision: null,
        });
        const sent = yield* main.send({
          requestId: RequestId.make("main-return-prompt"),
          botId: bot.botId,
          text: "Delegate the remote check, then report back here.",
        });
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        yield* Effect.promise(() => parentEntered.promise).pipe(Effect.timeout("15 seconds"));
        const parentState = yield* projections.getThreadRecords(sent.result.threadId, ["runs"]);
        const parent = parentState.runs[0]!;
        const caller = yield* (yield* SourceAuthorization).readLiveCallerByThread(
          sent.result.threadId,
        );
        if (caller?.conversationId == null) return yield* Effect.die("Main has no live caller");
        // Invoke the same WorkService entry as the Bot tool with the actual Main Run credential.
        const receipt = yield* (yield* WorkService)
          .startWorker(
            {
              requestId: RequestId.make("main-return-worker"),
              payload: {
                responsibleBotId: bot.botId,
                parentRunId: parent.id,
                projectId: null,
                targetEnvironmentId: receiver.descriptor.environmentId,
                remoteProjectId: projectId,
                workspaceStrategy: "project_root",
                goal: "Check the remote tree",
                completionCondition: "A conclusion",
                prompt: "Report the remote conclusion",
                origin: {
                  bindingId: caller.bindingId,
                  conversationId: caller.conversationId,
                  messageId: ConversationMessageId.make(sent.result.messageId),
                  initiator: { kind: "bot", botId: bot.botId },
                  audience: { kind: "bot_private", botId: bot.botId },
                },
              },
            },
            { kind: "bot", caller, runId: parent.id },
          )
          .pipe(Effect.provideService(PeerMcpClient, Context.get(linked, PeerMcpClient)));
        if (receipt.outcome.kind !== "success" || !("attempt" in receipt.outcome.value))
          return yield* Effect.die(receipt.outcome);
        const attemptId = receipt.outcome.value.attempt.attemptId;
        yield* waitUntil(
          Effect.gen(function* () {
            yield* driveRemoteAttempt(attemptId).pipe(
              Effect.provideService(PeerMcpClient, Context.get(linked, PeerMcpClient)),
            );
            const attempt = yield* readWorkAttemptInTx(attemptId);
            return attempt?.phase === "result_committed" ? attempt : undefined;
          }),
        );
        const notices = yield* WorkOriginNoticeWrites;
        yield* flushOwedOriginConfirmations(notices.deliver);
        releaseParent.resolve();
        const resultId = MessageId.make(`worker-result:${attemptId}`);
        const state = yield* waitUntil(
          projections
            .getThreadRecords(sent.result.threadId, ["messages", "runs"])
            .pipe(
              Effect.map((state) =>
                state.runs.some(
                  (run) => run.userMessageId === resultId && run.status === "completed",
                )
                  ? state
                  : undefined,
              ),
            ),
        );
        assert.equal(state.messages.filter((message) => message.id === resultId).length, 1);
        assert.equal(state.runs.filter((run) => run.userMessageId === resultId).length, 1);
        assert.include(
          state.messages.find((message) => message.id === resultId)!.text,
          "Remote Main return evidence.",
        );
        assert.equal(receiverPi.endpoint.requests.length, 1);
        assert.equal(senderPi.endpoint.requests.length, 2);
        assert.include(
          JSON.stringify(senderPi.endpoint.requests[1]!.body),
          "Remote Main return evidence.",
        );
        yield* flushOwedOriginConfirmations(notices.deliver);
        assert.equal(
          (yield* projections.getThreadRecords(sent.result.threadId, ["runs"])).runs.length,
          2,
        );
      }).pipe(
        Effect.provide(hostGrantsLayer.pipe(Layer.provideMerge(productionPiLayer(senderPi)))),
      );
    }),
  ).pipe(
    Effect.provide(HostResources.layer.pipe(Layer.provideMerge(piTestServices))),
    Effect.timeout("90 seconds"),
  ),
);
