// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned Pi artifact at registration.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { RequestId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { StartWorkerResult, type MatterDraft } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { readWorkAttemptByChildThreadInTx } from "../../../src/work/item/workStore.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  declaredMainTools,
  mainToolAdapters,
  mainToolReply,
  mainToolResult,
  mainToolsPrincipal,
  startMainTools,
} from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const workerTool = "mcp__exodus__exodus_start_worker";
const draft = {
  text: {
    title: "Private cedar matter A",
    goal: "Private goal shared by two matters",
    decisions: "Private restriction: leave the manuscript alone",
    progress: "Private unfinished notes",
    next: "Private next step awaiting review",
    questions: ["Private unresolved question"],
  },
  sources: [],
  documentIds: [],
} satisfies MatterDraft;
const workerArguments = {
  requestId: "matter-worker-start",
  projectId: null,
  goal: "Compute a small sum",
  completionCondition: "Return the sum in a completion report",
  prompt: "Compute 2 + 2 without using tools. Return the result and no artifacts.",
};
const report = [
  "The isolated calculation is complete: 2 + 2 = 4.",
  "```work-result",
  JSON.stringify({ status: "completed", artifacts: [], unfinishedItems: [] }),
  "```",
].join("\n");
const done = { chunks: [{ text: report }] };
const decodeWorker = Schema.decodeEffect(Schema.fromJsonString(StartWorkerResult));
const decodeMessages = Schema.decodeUnknownSync(
  Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.String,
        tool_call_id: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

// Subscribe before reading so a completion between the read and wait cannot be lost.
const waitForResult = Effect.fn("PiMatterWorkerTest.waitForResult")(
  function* (threadId: ThreadId) {
    const { commits } = yield* (yield* OrchestrationEventStore).subscribeExodusCommits;
    while (true) {
      const attempt = yield* readWorkAttemptByChildThreadInTx(threadId);
      if (attempt?.phase === "result_committed") return attempt;
      yield* PubSub.take(commits);
    }
  },
  Effect.scoped,
  Effect.timeout("30 seconds"),
);

it.live(
  "assigns a real Main-dispatched Pi Worker to A and refuses to read or acknowledge its result as B",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const a = yield* changeMatter(mainToolsPrincipal, {
          action: "organize",
          requestId: RequestId.make("pi-worker-organize-a"),
          draft,
        });
        const bDraft = { ...draft, text: { ...draft.text, title: "Private cedar matter B" } };
        const b = yield* changeMatter(mainToolsPrincipal, {
          action: "organize",
          requestId: RequestId.make("pi-worker-organize-b"),
          draft: bDraft,
        });
        // Main's continuation and the child may reach the endpoint in either order.
        // Both receive the same valid final report; the third also permits completion wake.
        pi.endpoint.enqueue(
          mainToolReply("find-worker", "tool_search", { query: "exodus_start_worker" }),
          mainToolReply("start-worker", workerTool, workerArguments),
          done,
          done,
          done,
        );
        // This is the backend envelope used by the owner's requestWork action.
        // No share, SQL seed, forged Run or direct WorkService admission is involved.
        const turn = yield* send("pi-matter-request-work", {
          botId: bot.botId,
          text: "Start one local Worker to compute 2 + 2 and return its report.",
          matterWork: { matterId: a.matterId, expectedVersion: a.version },
        });
        expect(turn.projectId).toBeNull();
        expect(turn.snapshot).toMatchObject({ matterWorkMessageId: turn.messageId });
        expect(turn.snapshot.allowedToolIds).toContain(workerTool);
        expect(turn.requests.some(({ body }) => declaredMainTools(body).includes(workerTool))).toBe(
          true,
        );
        const continuation = turn.requests.find(({ body }) =>
          decodeMessages(body).messages.some(
            (message) => message.role === "tool" && message.tool_call_id === "start-worker",
          ),
        );
        if (!continuation) return yield* Effect.die("Main never received the Worker tool receipt");
        const accepted = yield* decodeWorker(mainToolResult(continuation.body, "start-worker"));
        expect(accepted.workItem).toMatchObject({
          responsibleBotId: bot.botId,
          projectId: null,
          origin: {
            bindingId: turn.bindingId,
            conversationId: turn.conversationId,
            messageId: turn.messageId,
            initiator: { kind: "bot", botId: bot.botId },
          },
        });
        expect(accepted.attempt.parentRunId).not.toBeNull();
        expect(accepted.attempt.launchMode).toBe("parent_run_delegation");
        const terminal = yield* waitForResult(accepted.childThreadId);
        expect(terminal).toMatchObject({
          attemptId: accepted.attempt.attemptId,
          workItemId: accepted.workItem.workItemId,
          terminalOutcome: "completed",
          result: { sourceId: expect.any(String), revision: 1 },
        });
        if (!terminal.result) return yield* Effect.die("Worker did not publish a result");
        const result = terminal.result;
        expect(yield* lookupFormalSource(result.sourceId)).toMatchObject({
          publicationStatus: "committed",
          revision: result.revision,
          owner: { kind: "restricted_work", workItemId: accepted.workItem.workItemId },
          author: { kind: "worker", attemptId: accepted.attempt.attemptId },
          locator: { kind: "thread_message", threadId: accepted.childThreadId },
        });
        expect(pi.launches.length).toBeGreaterThanOrEqual(2);

        // These are the production query/change functions used by the matter WS handlers.
        // Opening B must not reassign A's work, even though both private goals are identical.
        expect(
          yield* queryMatters(mainToolsPrincipal, { action: "open", matterId: b.matterId }),
        ).toMatchObject({ kind: "open", text: bDraft.text, shares: [] });
        const pending = yield* queryMatters(mainToolsPrincipal, {
          action: "workResults",
          matterId: a.matterId,
        });
        expect(pending).toEqual({
          kind: "workResults",
          items: [
            {
              workItemId: accepted.workItem.workItemId,
              attemptId: accepted.attempt.attemptId,
              ordinal: 1,
              outcome: "completed",
              archived: false,
              matterVersion: a.version,
              result,
              unavailable: false,
            },
          ],
        });
        expect(
          yield* queryMatters(mainToolsPrincipal, { action: "workResults", matterId: b.matterId }),
        ).toEqual({ kind: "workResults", items: [] });
        const read = {
          action: "readWorkResult",
          attemptId: accepted.attempt.attemptId,
          result,
          cursor: null,
        } as const;
        expect(yield* queryMatters(mainToolsPrincipal, { ...read, matterId: a.matterId })).toEqual({
          kind: "readWorkResult",
          page: { kind: "page", source: result, text: report, nextCursor: null },
        });
        expect(yield* queryMatters(mainToolsPrincipal, { ...read, matterId: b.matterId })).toEqual({
          kind: "unavailable",
        });
        const acknowledge = {
          action: "acknowledgeResult",
          attemptId: accepted.attempt.attemptId,
          result,
        } as const;
        expect(
          yield* changeMatter(mainToolsPrincipal, {
            ...acknowledge,
            matterId: b.matterId,
            expectedVersion: b.version,
            requestId: RequestId.make("pi-worker-review-as-b"),
          }).pipe(Effect.flip),
        ).toEqual({ _tag: "target_invalidated" });
        // Reading and the rejected B acknowledgement leave A's result unreviewed.
        expect(
          yield* queryMatters(mainToolsPrincipal, { action: "workResults", matterId: a.matterId }),
        ).toEqual(pending);
        const review = {
          ...acknowledge,
          matterId: a.matterId,
          expectedVersion: a.version,
          requestId: RequestId.make("pi-worker-review-as-a"),
        };
        expect(yield* changeMatter(mainToolsPrincipal, review)).toEqual(a);
        expect(yield* changeMatter(mainToolsPrincipal, review)).toEqual(a);
        for (const matter of [a, b]) {
          expect(
            yield* queryMatters(mainToolsPrincipal, {
              action: "workResults",
              matterId: matter.matterId,
            }),
          ).toEqual({ kind: "workResults", items: [] });
        }
        expect(
          yield* queryMatters(mainToolsPrincipal, { action: "open", matterId: a.matterId }),
        ).toMatchObject({ kind: "open", text: draft.text, shares: [] });
        expect(
          yield* queryMatters(mainToolsPrincipal, { action: "open", matterId: b.matterId }),
        ).toMatchObject({ kind: "open", text: bDraft.text, shares: [] });
        for (const request of pi.endpoint.requests) {
          for (const privateText of [...Object.values(draft.text).flat(), bDraft.text.title]) {
            expect(request.rawBody).not.toContain(privateText);
          }
        }
      }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live("rejects the model's Worker dispatch when the owner pauses A before admission", () =>
  Effect.gen(function* () {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    yield* Effect.addFinalizer(() => Effect.sync(release.resolve));
    const pi = yield* makePiTestHarness({ bundledDefaults: true });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { send } = yield* startMainTools(pi);
      const { bot } = yield* (yield* BotService).createBot({
        name: "Maple",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      const matter = yield* changeMatter(mainToolsPrincipal, {
        action: "organize",
        requestId: RequestId.make("pi-worker-pause-organize"),
        draft,
      });
      pi.endpoint.enqueue(
        mainToolReply("find-worker", "tool_search", { query: "exodus_start_worker" }),
        {
          ...mainToolReply("paused-worker", workerTool, workerArguments),
          beforeReply: () => {
            entered.resolve();
            return release.promise;
          },
        },
        { chunks: [{ text: "The Worker was not admitted." }] },
      );
      const sending = yield* send("pi-worker-pause-main", {
        botId: bot.botId,
        text: "Start one local Worker to compute 2 + 2.",
        matterWork: { matterId: matter.matterId, expectedVersion: matter.version },
      }).pipe(Effect.forkScoped);
      yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("30 seconds"));
      yield* changeMatter(mainToolsPrincipal, {
        action: "status",
        matterId: matter.matterId,
        expectedVersion: matter.version,
        requestId: RequestId.make("pi-worker-pause-a"),
        status: "paused",
      });
      release.resolve();
      const turn = yield* Fiber.join(sending);
      expect(turn.requests).toHaveLength(3);
      expect(mainToolResult(turn.requests[2]!.body, "paused-worker")).toContain(
        "Worker admission rejected (target_invalidated).",
      );
      expect(
        yield* queryMatters(mainToolsPrincipal, { action: "open", matterId: matter.matterId }),
      ).toMatchObject({
        kind: "open",
        card: { status: "paused" },
        canRequestWork: false,
        workControl: { kind: "workControl", items: [] },
      });
      expect(
        yield* queryMatters(mainToolsPrincipal, {
          action: "workResults",
          matterId: matter.matterId,
        }),
      ).toEqual({ kind: "workResults", items: [] });
      const sql = yield* SqlClient.SqlClient;
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toEqual([]);
      expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
      expect(pi.launches).toHaveLength(1);
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);
