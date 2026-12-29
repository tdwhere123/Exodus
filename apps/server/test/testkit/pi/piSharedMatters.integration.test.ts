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
import * as SqlClient from "effect/sql/SqlClient";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { MatterToolName } from "../../../src/access/tool-policy/toolCatalog.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { seedFeed, subscriptionId } from "../../work/matter/evidenceFeed.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const principal = verifyHumanOperatePrincipal({
  subject: "owner",
  sessionId: "matter-owner",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;
const decodeMainSend = Schema.decodeUnknownEffect(MainSendResult);
const decodeModelMessages = Schema.decodeUnknownSync(
  Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.String,
        tool_call_id: Schema.optionalKey(Schema.String),
        content: Schema.Unknown,
      }),
    ),
  }),
);
const toolName = "mcp__exodus__" + MatterToolName;
const call = (id: string, args: Record<string, unknown>, name = toolName) => ({
  chunks: [{ toolCalls: [{ id, name, arguments: args }] }],
});

it.live(
  "keeps Main proposals pending, hides undisclosed Feed evidence, and denies stale shares",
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
        const feed = yield* seedFeed();
        const newsId = "pi-undisclosed-feed";
        const news = yield* feed.add(newsId);
        const undisclosed = [
          news.source.sourceId,
          news.eventId,
          `New timetable ${newsId}`,
          `Announcement body ${newsId}`,
          `https://example.com/${newsId}`,
        ];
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
        expect(matter).toMatchObject({ sources: [], evidence: [] });
        const snapshotId = matter.shares[0].snapshotId;
        const proposal = { progress: "Forecast checked", next: "Sunday" };
        const events = yield* OrchestrationEventStore;
        const dispatch = yield* makeCommandDispatch(principal);
        const send = Effect.fn("SharedMatters.send")(function* (id: string, text: string) {
          const start = pi.endpoint.requestCount;
          const { outcome } = yield* dispatch({
            command: MainSendCommand,
            requestId: RequestId.make(id),
            expectedVersion: null,
            payload: { botId: bot.botId, text },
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
                  ["completed", "failed", "interrupted", "cancelled"].includes(
                    event.payload.status,
                  ),
              ),
              Stream.runHead,
              Effect.timeout("30 seconds"),
            );
          expect(Option.getOrThrow(result).event.payload).toMatchObject({ status: "completed" });
          const turn = pi.endpoint.requests.slice(start);
          for (const request of turn) {
            expect(request.rawBody).not.toContain(privateText.decisions);
            for (const value of undisclosed) expect(request.rawBody).not.toContain(value);
          }
          return turn;
        });
        const readShare = Effect.fn("SharedMatters.readShare")(function* (id: string) {
          const listId = id + "_list";
          const readId = id + "_read";
          pi.endpoint.enqueue(
            call(id + "_find", { query: MatterToolName }, "tool_search"),
            call(listId, { snapshotId: null, progress: null, next: null }),
            call(readId, { snapshotId, progress: null, next: null }),
            { chunks: [{ text: "The shared plan is available." }] },
          );
          const turn = yield* send(id, "List and read our current shared plan.");
          expect(turn).toHaveLength(4);
          return [listId, readId].map((toolId, index) => {
            const { messages } = decodeModelMessages(turn[index + 2]!.body);
            const content = messages.find(
              (message) => message.role === "tool" && message.tool_call_id === toolId,
            )?.content;
            expect(content).toEqual(expect.any(String));
            expect(content).toContain(snapshotId);
            if (index === 0) expect(content).not.toContain(shared.goal);
            else expect(content).toContain(shared.goal);
            return content;
          });
        });
        const beforeProposal = yield* events.latestExodusSequence;
        pi.endpoint.enqueue(
          call("find", { query: MatterToolName }, "tool_search"),
          call("list", { snapshotId: null, progress: null, next: null }),
          call("read", { snapshotId, progress: null, next: null }),
          call("propose", { snapshotId, ...proposal }),
          { chunks: [{ text: "Please review." }] },
        );
        const first = yield* send("main", "Suggest a change to our shared plan.");
        const requests = first.map((r) => r.rawBody);
        expect(requests).toHaveLength(5);
        expect(requests[2]).toContain(snapshotId);
        expect(requests[2]).not.toContain(shared.goal);
        expect(requests[3]).toContain(shared.goal);
        const pending = yield* queryMatters(principal, read);
        if (pending.kind !== "open") throw new Error("Missing matter");
        expect(pending).toMatchObject({
          card: { pendingSuggestions: 1 },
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

        const beforeLink = yield* readShare("before_link");
        const other = yield* changeMatter(principal, {
          action: "organize",
          requestId: RequestId.make("organize-other"),
          draft: { text: { ...privateText, title: "Unshared plan" }, sources: [], documentIds: [] },
        });
        const callsBeforeLink = pi.endpoint.requestCount;
        const linkOther = {
          action: "linkEvidence",
          requestId: RequestId.make("link-other"),
          matterId: other.matterId,
          expectedVersion: other.version,
          source: news.source,
        } as const;
        const otherLink = yield* changeMatter(principal, linkOther);
        expect(
          yield* changeMatter(principal, {
            ...linkOther,
            requestId: RequestId.make("link-other-again"),
            expectedVersion: otherLink.version,
          }),
        ).toEqual(otherLink);
        const linked = yield* changeMatter(principal, {
          action: "linkEvidence",
          requestId: RequestId.make("link-feed"),
          matterId,
          expectedVersion: pending.card.version,
          source: news.source,
        });
        const linkedMatter = yield* queryMatters(principal, read);
        if (linkedMatter.kind !== "open") throw new Error("Missing linked matter");
        expect(linkedMatter).toMatchObject({
          card: { version: linked.version, pendingSuggestions: 1 },
          sources: [],
          evidence: [{ source: news.source, subscriptionId, eventId: news.eventId }],
          text: privateText,
          shares: [{ snapshotId, text: shared, suggestion: proposal }],
        });
        expect(linkedMatter.evidence).toHaveLength(1);
        yield* changeMatter(principal, {
          ...linkOther,
          action: "unlinkEvidence",
          requestId: RequestId.make("unlink-other"),
          expectedVersion: otherLink.version,
        });
        expect(yield* changeMatter(principal, linkOther)).toEqual(otherLink);
        expect(
          yield* queryMatters(principal, { action: "evidenceMatters", source: news.source }),
        ).toEqual({
          kind: "evidenceMatters",
          items: [{ matterId, version: linked.version, title: privateText.title }],
        });
        expect(pi.endpoint.requestCount).toBe(callsBeforeLink);
        expect(yield* readShare("after_link")).toEqual(beforeLink);

        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE exodus_observation_subscriptions SET status='revoked' WHERE subscription_id=${subscriptionId}`;
        const revokedFeed = yield* queryMatters(principal, read);
        expect(revokedFeed).toMatchObject({
          card: { version: linked.version, pendingSuggestions: 1 },
          sources: [],
          evidence: [{ unavailableIndex: 0 }],
          shares: [{ snapshotId, text: shared, suggestion: proposal }],
        });
        // Compare complete tool results so evidence titles, references and counts stay absent.
        expect(yield* readShare("after_feed_revoke")).toEqual(beforeLink);

        const retry = Effect.fn("SharedMatters.retry")(function* (id: string, key: string) {
          const readId = id + "_read";
          const proposeId = id + "_propose";
          pi.endpoint.enqueue(
            call(id + "_find", { query: MatterToolName }, "tool_search"),
            call(readId, { snapshotId: key, progress: null, next: null }),
            call(proposeId, { snapshotId: key, ...proposal }),
            { chunks: [{ text: "The previous share is unavailable." }] },
          );
          const turn = yield* send(id, "Check the previous snapshot and retry the suggestion.");
          expect(turn).toHaveLength(4);
          for (const [index, toolId] of [readId, proposeId].entries()) {
            expect(turn[index + 2]?.body).toMatchObject({
              messages: expect.arrayContaining([
                expect.objectContaining({
                  role: "tool",
                  tool_call_id: toolId,
                  content: expect.stringContaining(
                    "Use a current Main share with no conflicting pending suggestion.",
                  ),
                }),
              ]),
            });
          }
          return turn;
        });
        yield* retry("matter_id", matterId);
        expect(yield* queryMatters(principal, read)).toEqual(revokedFeed);
        const accepted = yield* changeMatter(principal, {
          action: "review",
          decision: "accept",
          requestId: RequestId.make("accept"),
          matterId,
          botId: bot.botId,
          snapshotId,
          expectedVersion: linked.version,
        });
        const reviewed = yield* queryMatters(principal, read);
        if (reviewed.kind !== "open" || !reviewed.shares[0]) throw new Error("Missing share");
        const rotated = reviewed.shares[0].snapshotId;
        expect(rotated).not.toBe(snapshotId);
        expect(reviewed).toMatchObject({
          card: { version: accepted.version },
          text: { ...privateText, ...proposal },
          shares: [{ text: shared, suggestion: null }],
        });
        expect(reviewed.card.pendingSuggestions).toBeUndefined();
        yield* retry("after_accept", snapshotId);
        expect(yield* queryMatters(principal, read)).toEqual(reviewed);

        const revoked = yield* changeMatter(principal, {
          action: "revoke",
          requestId: RequestId.make("revoke"),
          matterId,
          botId: bot.botId,
          expectedVersion: accepted.version,
        });
        const withdrawn = yield* queryMatters(principal, read);
        expect(withdrawn).toMatchObject({
          card: { version: revoked.version },
          shares: [],
        });
        yield* retry("after_revoke", rotated);
        expect(yield* queryMatters(principal, read)).toEqual(withdrawn);

        // Earlier tool results remain in Main history. Only the replacement goal is unseen.
        const replacement = { ...shared, goal: "Pack the cobalt compass" };
        const reshared = yield* changeMatter(principal, {
          action: "share",
          requestId: RequestId.make("reshare"),
          matterId,
          botId: bot.botId,
          expectedVersion: revoked.version,
          text: replacement,
        });
        const current = yield* queryMatters(principal, read);
        if (current.kind !== "open" || !current.shares[0]) throw new Error("Missing new share");
        expect(current).toMatchObject({
          card: { version: reshared.version },
          shares: [{ text: replacement, suggestion: null }],
        });
        expect(current.card.pendingSuggestions).toBeUndefined();
        expect([snapshotId, rotated]).not.toContain(current.shares[0].snapshotId);
        const retried = yield* retry("after_reshare", rotated);
        for (const request of retried) expect(request.rawBody).not.toContain(replacement.goal);
        expect(yield* queryMatters(principal, read)).toEqual(current);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
