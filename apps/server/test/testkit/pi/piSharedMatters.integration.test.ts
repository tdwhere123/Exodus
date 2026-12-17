// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the pinned Pi executable at registration.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { MatterToolName } from "../../../src/access/tool-policy/toolExposurePolicy.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { runDaemonWithOptions } from "../../../src/execution/engine/effects/EffectWorker.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const principal = verifyHumanOperatePrincipal({
  subject: "owner",
  sessionId: "matter-owner",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;
const decodeMainSend = Schema.decodeUnknownEffect(MainSendResult);
const toolName = "mcp__exodus__" + MatterToolName;
const call = (id: string, args: Record<string, unknown>, name = toolName) => ({
  chunks: [{ toolCalls: [{ id, name, arguments: args }] }],
});

it.live(
  "delivers the reviewed snapshot to a projectless Main and keeps Pi's proposed update pending",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({});
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const shared = {
          title: "Lake trail",
          goal: "Bring a thermos",
          decisions: "",
          progress: "",
          next: "Saturday",
          questions: [],
        };
        const privateText = { ...shared, decisions: "Secret location: pine cabin" };
        const { matterId, version } = yield* changeMatter(principal, {
          action: "organize",
          requestId: RequestId.make("organize"),
          draft: { text: privateText, sources: [], documentIds: [] },
        });
        yield* changeMatter(principal, {
          action: "share",
          requestId: RequestId.make("share"),
          matterId,
          expectedVersion: version,
          botId: bot.botId,
          text: shared,
        });
        const read = { action: "open", matterId } as const;
        const matter = yield* queryMatters(principal, read);
        if (matter.kind !== "open" || !matter.shares[0]) throw new Error("Missing share");
        const snapshotId = matter.shares[0].snapshotId;
        const proposal = { progress: "Forecast checked", next: "Sunday" };
        const events = yield* OrchestrationEventStore;
        const beforeProposal = yield* events.latestExodusSequence;
        pi.endpoint.enqueue(
          call("find", { query: MatterToolName }, "tool_search"),
          call("list", { snapshotId: null, progress: null, next: null }),
          call("read", { snapshotId, progress: null, next: null }),
          call("propose", { snapshotId, ...proposal }),
          { chunks: [{ text: "Please review." }] },
        );
        const dispatch = yield* makeCommandDispatch(principal);
        const { outcome } = yield* dispatch({
          command: MainSendCommand,
          requestId: RequestId.make("main"),
          expectedVersion: null,
          payload: { botId: bot.botId, text: "Suggest a change to our shared plan." },
        });
        if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
        const { threadId, messageId } = yield* decodeMainSend(outcome.value);
        const result = yield* (yield* EventSinkV2)
          .stream({ bounded: true, threadId, afterSequence: 0 })
          .pipe(
            Stream.filter(
              ({ event }) =>
                (event.type === "run.created" || event.type === "run.updated") &&
                event.payload.userMessageId === messageId &&
                ["completed", "failed", "interrupted", "cancelled"].includes(event.payload.status),
            ),
            Stream.runHead,
            Effect.timeout("30 seconds"),
          );
        expect(Option.getOrThrow(result).event.payload).toMatchObject({ status: "completed" });
        const requests = pi.endpoint.requests.map((r) => r.rawBody);
        expect(requests).toHaveLength(5);
        expect(requests[2]).toContain(snapshotId);
        expect(requests[2]).not.toContain(shared.goal);
        expect(requests[3]).toContain(shared.goal);
        expect(requests.join("")).not.toContain(privateText.decisions);
        expect(yield* queryMatters(principal, read)).toMatchObject({
          text: privateText,
          shares: [{ snapshotId, suggestion: proposal }],
        });
        const throughSequence = yield* events.latestExodusSequence;
        const deltas = yield* events.readExodusEventsPage({
          afterSequence: beforeProposal,
          throughSequence,
          limit: 100,
        });
        expect(
          deltas.map(({ event }) => event.change).filter((change) => change.kind === "invalidate"),
        ).toEqual([{ kind: "invalidate", scope: "matters" }]);
        expect(JSON.stringify(deltas)).not.toContain(privateText.decisions);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
