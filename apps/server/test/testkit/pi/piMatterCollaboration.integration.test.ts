// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the pinned Pi executable at registration.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import { RequestId, type BotId } from "@exodus/contracts/protocol/identity";
import type { MatterText } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../../src/access/session/HumanPrincipal.ts";
import { MatterToolName } from "../../../src/access/tool-policy/toolCatalog.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { seedFeed } from "../../work/matter/evidenceFeed.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const principal = verifyHumanOperatePrincipal({
  subject: "owner",
  sessionId: "matter-collab-owner",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;
const readOnlyPrincipal = verifyHumanReadPrincipal({
  subject: "viewer",
  sessionId: "matter-collab-viewer",
  scopes: [AuthOrchestrationReadScope],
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

interface FrozenShareItem {
  readonly snapshotId: string;
  readonly title: string;
  readonly text: MatterText | null;
  readonly pending: boolean;
}

interface CollaborationItem {
  readonly collaborationId: string;
  readonly version: number;
  readonly fields: Partial<MatterText>;
  readonly permissions: {
    readonly appendProgress: boolean;
    readonly replaceNext: boolean;
  };
}

type MatterToolItem = FrozenShareItem | CollaborationItem;

const toolName = "mcp__exodus__" + MatterToolName;
const call = (id: string, args: Record<string, unknown>, name = toolName) => ({
  chunks: [{ toolCalls: [{ id, name, arguments: args }] }],
});

const isCollaborationItem = (item: MatterToolItem): item is CollaborationItem =>
  "collaborationId" in item;

const isFrozenShareItem = (item: MatterToolItem): item is FrozenShareItem => "snapshotId" in item;

const toolResultText = (turn: ReadonlyArray<{ readonly body: unknown }>, toolCallId: string) => {
  const { messages } = decodeModelMessages(turn.at(-1)!.body);
  const content = messages.find(
    (message) => message.role === "tool" && message.tool_call_id === toolCallId,
  )?.content;
  expect(content).toEqual(expect.any(String));
  return content as string;
};

const parseMatterItems = (raw: string): ReadonlyArray<MatterToolItem> => {
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed as ReadonlyArray<MatterToolItem>;
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "items" in parsed &&
    Array.isArray((parsed as { items: unknown }).items)
  ) {
    return (parsed as { items: ReadonlyArray<MatterToolItem> }).items;
  }
  throw new Error(`Expected exodus_matters items array, got: ${raw}`);
};

const assertRejectedToolResult = (raw: string) => {
  expect(raw).toMatch(
    /OrchestratorMcpFailure|capability_denied|invalid_request|Validation failed/i,
  );
};

const singleCollaborationItem = (
  turn: ReadonlyArray<{ readonly body: unknown }>,
  toolCallId: string,
): CollaborationItem => {
  const items = parseMatterItems(toolResultText(turn, toolCallId));
  expect(items).toHaveLength(1);
  const item = items[0]!;
  if (!isCollaborationItem(item)) throw new Error(`Expected collaboration item for ${toolCallId}`);
  return item;
};

const assertCollaborationShape = (
  item: CollaborationItem,
  expectedFields: ReadonlyArray<keyof MatterText>,
  expectedPermissions: { readonly appendProgress: boolean; readonly replaceNext: boolean },
) => {
  expect(Object.keys(item).sort()).toEqual(["collaborationId", "fields", "permissions", "version"]);
  expect(Object.keys(item.fields).sort()).toEqual([...expectedFields].sort());
  expect(item.permissions).toEqual(expectedPermissions);
};

it.live(
  "enforces conditional collaboration grants, scoped reads, versioned writes, revocation, and frozen share independence",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({});
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const bots = yield* BotService;
        const { bot } = yield* bots.createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const { bot: outsider } = yield* bots.createBot({
          name: "Cedar",
          identityColor: "slate",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });

        const feed = yield* seedFeed();
        const newsId = "pi-collab-undisclosed-feed";
        const news = yield* feed.add(newsId);
        const undisclosedFeed = [
          news.source.sourceId,
          news.eventId,
          `New timetable ${newsId}`,
          `Announcement body ${newsId}`,
          `https://example.com/${newsId}`,
        ];

        const privateText: MatterText = {
          title: "Alpine ridge survey",
          goal: "Map safe crossing before Friday",
          decisions: "SECRET_DECISION_CABIN_77",
          progress: "Trailhead checked",
          next: "Confirm weather window",
          questions: ["SECRET_QUESTION_PERMIT_99"],
        };
        const frozenShared: MatterText = {
          title: "Alpine ridge survey",
          goal: "Frozen snapshot goal",
          decisions: "",
          progress: "Frozen snapshot progress",
          next: "Frozen snapshot next",
          questions: [],
        };

        const organized = yield* changeMatter(principal, {
          action: "organize",
          requestId: RequestId.make("collab-organize"),
          draft: { text: privateText, sources: [], documentIds: [] },
        });
        const matterId = organized.matterId;
        const linked = yield* changeMatter(principal, {
          action: "linkEvidence",
          requestId: RequestId.make("collab-link-evidence"),
          matterId,
          expectedVersion: organized.version,
          source: news.source,
        });
        const shared = yield* changeMatter(principal, {
          action: "share",
          requestId: RequestId.make("collab-share"),
          matterId,
          expectedVersion: linked.version,
          botId: bot.botId,
          text: frozenShared,
        });

        const readOpen = { action: "open", matterId } as const;
        const openAfterShare = yield* queryMatters(principal, readOpen);
        if (openAfterShare.kind !== "open" || !openAfterShare.shares[0]) {
          throw new Error("Missing frozen share");
        }
        const snapshotId = openAfterShare.shares[0].snapshotId;

        const secretTextAndSources = [
          privateText.decisions,
          privateText.questions[0]!,
          ...undisclosedFeed,
        ];
        const baseForbidden = [matterId, ...secretTextAndSources];

        // Only a verified human operate principal with current expectedVersion may grant collaboration.
        const initialGrant = {
          action: "collaborate" as const,
          matterId,
          expectedVersion: shared.version,
          requestId: RequestId.make("collab-grant-1"),
          botId: bot.botId,
          readFields: ["title", "goal", "progress", "next"] as (keyof MatterText)[],
          appendProgress: true,
          replaceNext: false,
        };
        expect(
          yield* Effect.flip(
            changeMatter(readOnlyPrincipal, {
              ...initialGrant,
              requestId: RequestId.make("collab-grant-readonly"),
            }),
          ),
        ).toMatchObject({ _tag: "permission_denied" });
        expect(
          yield* Effect.flip(
            changeMatter(principal, {
              ...initialGrant,
              requestId: RequestId.make("collab-grant-stale"),
              expectedVersion: organized.version,
            }),
          ),
        ).toMatchObject({ _tag: "version_conflict" });

        const granted = yield* changeMatter(principal, initialGrant);
        // Same requestId and payload replays idempotently without bumping version again.
        expect(yield* changeMatter(principal, initialGrant)).toEqual(granted);

        const events = yield* OrchestrationEventStore;
        const dispatch = yield* makeCommandDispatch(principal);
        const send = Effect.fn("MatterCollaboration.send")(function* (
          targetBotId: BotId,
          id: string,
          text: string,
          extraForbidden: ReadonlyArray<string> = [],
          forbidden: ReadonlyArray<string> = baseForbidden,
        ) {
          const start = pi.endpoint.requestCount;
          const { outcome } = yield* dispatch({
            command: MainSendCommand,
            requestId: RequestId.make(id),
            expectedVersion: null,
            payload: { botId: targetBotId, text },
          });
          if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
          const { threadId, messageId } = yield* decodeMainSend(outcome.value);
          const terminal = yield* (yield* EventSinkV2)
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
          expect(Option.getOrThrow(terminal).event.payload).toMatchObject({ status: "completed" });
          const turn = pi.endpoint.requests.slice(start);
          for (const request of turn) {
            for (const secret of [...forbidden, ...extraForbidden]) {
              expect(request.rawBody).not.toContain(secret);
            }
          }
          return turn;
        });

        // 1. Three-null list returns both the unchanged frozen item and the scoped collaboration item.
        pi.endpoint.enqueue(
          call("t1_find", { query: MatterToolName }, "tool_search"),
          call("t1_list", { snapshotId: null, progress: null, next: null }),
          { chunks: [{ text: "Listed current matters." }] },
        );
        const listTurn = yield* send(bot.botId, "main-list", "List my matters.");
        expect(listTurn).toHaveLength(3);
        const listedItems = parseMatterItems(toolResultText(listTurn, "t1_list"));
        expect(listedItems).toHaveLength(2);

        const frozenEntry = listedItems.find(isFrozenShareItem);
        const collabEntry = listedItems.find(isCollaborationItem);
        expect(frozenEntry).toEqual({
          snapshotId,
          title: frozenShared.title,
          text: null,
          pending: false,
        });
        if (!collabEntry) throw new Error("Missing collaboration item in list");
        expect(collabEntry.collaborationId).not.toBe(matterId);
        expect(collabEntry.version).toBe(granted.version);
        assertCollaborationShape(collabEntry, ["title", "goal", "progress", "next"], {
          appendProgress: true,
          replaceNext: false,
        });
        expect(collabEntry.fields).toEqual({
          title: privateText.title,
          goal: privateText.goal,
          progress: privateText.progress,
          next: privateText.next,
        });
        const collaborationId = collabEntry.collaborationId;

        // 2. Ungranted Bot sees nothing and cannot read or write the granted collaborationId.
        pi.endpoint.enqueue(
          call("out_find", { query: MatterToolName }, "tool_search"),
          call("out_list", { snapshotId: null, progress: null, next: null }),
          call("out_read", { snapshotId: null, collaborationId, progress: null, next: null }),
          call("out_write", {
            snapshotId: null,
            collaborationId,
            expectedVersion: granted.version,
            progress: "Outsider unauthorized append",
            next: null,
          }),
          { chunks: [{ text: "No shared or collaborative matters." }] },
        );
        const outsiderTurn = yield* send(
          outsider.botId,
          "outsider-probe",
          "Check collaborative matters.",
          [privateText.title, privateText.goal, frozenShared.goal],
        );
        expect(outsiderTurn).toHaveLength(5);
        expect(parseMatterItems(toolResultText(outsiderTurn, "out_list"))).toEqual([]);
        assertRejectedToolResult(toolResultText(outsiderTurn, "out_read"));
        assertRejectedToolResult(toolResultText(outsiderTurn, "out_write"));

        // 3. Scoped read, parameter guards, permission denial, valid progress append, and replay/stale rejection.
        const beforeAppendSeq = yield* events.latestExodusSequence;
        const appendedNote = "North col clear at 08:00";
        pi.endpoint.enqueue(
          call("t2_find", { query: MatterToolName }, "tool_search"),
          call("t2_read", { snapshotId: null, collaborationId, progress: null, next: null }),
          call("t2_both_ids", { snapshotId, collaborationId, progress: null, next: null }),
          call("t2_no_version", {
            snapshotId: null,
            collaborationId,
            progress: "Missing expectedVersion",
            next: null,
          }),
          call("t2_denied_next", {
            snapshotId: null,
            collaborationId,
            expectedVersion: granted.version,
            progress: null,
            next: "Unauthorized next replacement",
          }),
          call("t2_append", {
            snapshotId: null,
            collaborationId,
            expectedVersion: granted.version,
            progress: appendedNote,
            next: null,
          }),
          call("t2_replay", {
            snapshotId: null,
            collaborationId,
            expectedVersion: granted.version,
            progress: appendedNote,
            next: null,
          }),
          call("t2_stale", {
            snapshotId: null,
            collaborationId,
            expectedVersion: granted.version,
            progress: "Stale concurrent append",
            next: null,
          }),
          { chunks: [{ text: "Progress recorded." }] },
        );
        const writeTurn = yield* send(
          bot.botId,
          "main-write",
          "Read the matter, record progress, and check boundaries.",
        );
        expect(writeTurn).toHaveLength(9);

        const directRead = singleCollaborationItem(writeTurn, "t2_read");
        assertCollaborationShape(directRead, ["title", "goal", "progress", "next"], {
          appendProgress: true,
          replaceNext: false,
        });
        expect(directRead.fields).toEqual(collabEntry.fields);

        assertRejectedToolResult(toolResultText(writeTurn, "t2_both_ids"));
        assertRejectedToolResult(toolResultText(writeTurn, "t2_no_version"));
        assertRejectedToolResult(toolResultText(writeTurn, "t2_denied_next"));

        const appendedItem = singleCollaborationItem(writeTurn, "t2_append");
        assertCollaborationShape(appendedItem, ["title", "goal", "progress", "next"], {
          appendProgress: true,
          replaceNext: false,
        });
        expect(appendedItem.version).toBe(granted.version + 1);
        expect(appendedItem.fields.progress).toContain(privateText.progress);
        expect(appendedItem.fields.progress).toContain(appendedNote);

        expect(singleCollaborationItem(writeTurn, "t2_replay")).toEqual(appendedItem);
        assertRejectedToolResult(toolResultText(writeTurn, "t2_stale"));

        const openAfterAppend = yield* queryMatters(principal, readOpen);
        if (openAfterAppend.kind !== "open") throw new Error("Missing matter after append");
        expect(openAfterAppend.card.version).toBe(granted.version + 1);
        expect(openAfterAppend.text.progress).toContain(privateText.progress);
        expect(openAfterAppend.text.progress.split(appendedNote)).toHaveLength(2);
        expect(openAfterAppend.text.progress).not.toContain("Missing expectedVersion");
        expect(openAfterAppend.text.progress).not.toContain("Stale concurrent append");
        expect(openAfterAppend.text.progress).not.toContain("Outsider unauthorized append");
        expect(openAfterAppend.text.next).toBe(privateText.next);
        expect(openAfterAppend.text.decisions).toBe(privateText.decisions);
        expect(openAfterAppend.text.questions).toEqual(privateText.questions);
        expect(openAfterAppend.shares).toEqual([
          { botId: bot.botId, snapshotId, text: frozenShared, suggestion: null },
        ]);

        const afterAppendSeq = yield* events.latestExodusSequence;
        const deltas = yield* events.readExodusEventsPage({
          afterSequence: beforeAppendSeq,
          throughSequence: afterAppendSeq,
          limit: 100,
        });
        expect(
          deltas.map(({ event }) => event.change).filter((change) => change.kind === "invalidate"),
        ).toContainEqual({ kind: "invalidate", scope: "matters" });
        for (const secret of secretTextAndSources) {
          expect(JSON.stringify(deltas)).not.toContain(secret);
        }

        // 4. Narrow readFields (removing goal), edit goal privately, enable replaceNext, and verify live bounds.
        const unseenGoal = "UNSEEN_GOAL_AFTER_NARROW";
        const editedGoal = yield* changeMatter(principal, {
          action: "editText",
          requestId: RequestId.make("collab-edit-goal"),
          matterId,
          expectedVersion: openAfterAppend.card.version,
          text: { ...openAfterAppend.text, goal: unseenGoal },
        });
        const narrowedGrant = yield* changeMatter(principal, {
          action: "collaborate",
          matterId,
          expectedVersion: editedGoal.version,
          requestId: RequestId.make("collab-grant-narrow"),
          botId: bot.botId,
          readFields: ["title", "progress", "next"],
          appendProgress: true,
          replaceNext: true,
        });

        pi.endpoint.enqueue(
          call("t3_find", { query: MatterToolName }, "tool_search"),
          call("t3_list", { snapshotId: null, progress: null, next: null }),
          { chunks: [{ text: "Checked narrowed collaboration scope." }] },
        );
        const narrowedListTurn = yield* send(
          bot.botId,
          "main-narrowed-list",
          "Re-list my matters after the updated permissions.",
          [unseenGoal],
        );
        expect(narrowedListTurn).toHaveLength(3);
        const narrowedCollab = parseMatterItems(toolResultText(narrowedListTurn, "t3_list")).find(
          isCollaborationItem,
        );
        if (!narrowedCollab) throw new Error("Missing narrowed collaboration item");
        assertCollaborationShape(narrowedCollab, ["title", "progress", "next"], {
          appendProgress: true,
          replaceNext: true,
        });
        expect(narrowedCollab.version).toBe(narrowedGrant.version);
        const activeCollabId = narrowedCollab.collaborationId;

        pi.endpoint.enqueue(
          call("t4_find", { query: MatterToolName }, "tool_search"),
          call("t4_stale_next", {
            snapshotId: null,
            collaborationId: activeCollabId,
            expectedVersion: openAfterAppend.card.version,
            progress: null,
            next: "Stale next replacement",
          }),
          call("t4_replace_next", {
            snapshotId: null,
            collaborationId: activeCollabId,
            expectedVersion: narrowedGrant.version,
            progress: null,
            next: "Depart at dawn",
          }),
          { chunks: [{ text: "Updated next step." }] },
        );
        const replaceNextTurn = yield* send(
          bot.botId,
          "main-replace-next",
          "Update the next step.",
          [unseenGoal],
        );
        expect(replaceNextTurn).toHaveLength(4);
        assertRejectedToolResult(toolResultText(replaceNextTurn, "t4_stale_next"));
        const replacedCollab = singleCollaborationItem(replaceNextTurn, "t4_replace_next");
        assertCollaborationShape(replacedCollab, ["title", "progress", "next"], {
          appendProgress: true,
          replaceNext: true,
        });
        expect(replacedCollab.version).toBe(narrowedGrant.version + 1);
        expect(replacedCollab.fields.next).toBe("Depart at dawn");

        const openAfterNext = yield* queryMatters(principal, readOpen);
        if (openAfterNext.kind !== "open") throw new Error("Missing matter after next update");
        expect(openAfterNext.card.version).toBe(narrowedGrant.version + 1);
        expect(openAfterNext.text.next).toBe("Depart at dawn");
        expect(openAfterNext.text.goal).toBe(unseenGoal);

        // 5. Revoke collaboration with expectedVersion check; collaboration becomes unreadable/unwritable while frozen share stays independent.
        expect(
          yield* Effect.flip(
            changeMatter(readOnlyPrincipal, {
              action: "revokeCollaboration",
              matterId,
              expectedVersion: openAfterNext.card.version,
              requestId: RequestId.make("collab-revoke-readonly"),
              botId: bot.botId,
            }),
          ),
        ).toMatchObject({ _tag: "permission_denied" });
        expect(
          yield* Effect.flip(
            changeMatter(principal, {
              action: "revokeCollaboration",
              matterId,
              expectedVersion: narrowedGrant.version,
              requestId: RequestId.make("collab-revoke-stale"),
              botId: bot.botId,
            }),
          ),
        ).toMatchObject({ _tag: "version_conflict" });

        const revokeCommand = {
          action: "revokeCollaboration" as const,
          matterId,
          expectedVersion: openAfterNext.card.version,
          requestId: RequestId.make("collab-revoke-1"),
          botId: bot.botId,
        };
        const revoked = yield* changeMatter(principal, revokeCommand);
        expect(yield* changeMatter(principal, revokeCommand)).toEqual(revoked);

        pi.endpoint.enqueue(
          call("t5_find", { query: MatterToolName }, "tool_search"),
          call("t5_list", { snapshotId: null, progress: null, next: null }),
          call("t5_read_revoked", {
            snapshotId: null,
            collaborationId: activeCollabId,
            progress: null,
            next: null,
          }),
          call("t5_write_revoked", {
            snapshotId: null,
            collaborationId: activeCollabId,
            expectedVersion: revoked.version,
            progress: "Post-revoke progress must fail",
            next: null,
          }),
          call("t5_read_frozen", { snapshotId, progress: null, next: null }),
          { chunks: [{ text: "Collaboration ended; frozen share remains readable." }] },
        );
        const postRevokeTurn = yield* send(
          bot.botId,
          "main-post-revoke",
          "Check collaboration and frozen share after revocation.",
          [unseenGoal],
        );
        expect(postRevokeTurn).toHaveLength(6);

        expect(parseMatterItems(toolResultText(postRevokeTurn, "t5_list"))).toEqual([
          {
            snapshotId,
            title: frozenShared.title,
            text: null,
            pending: false,
          },
        ]);
        assertRejectedToolResult(toolResultText(postRevokeTurn, "t5_read_revoked"));
        assertRejectedToolResult(toolResultText(postRevokeTurn, "t5_write_revoked"));
        expect(parseMatterItems(toolResultText(postRevokeTurn, "t5_read_frozen"))).toEqual([
          {
            snapshotId,
            title: frozenShared.title,
            text: frozenShared,
            pending: false,
          },
        ]);

        const openAfterRevoke = yield* queryMatters(principal, readOpen);
        if (openAfterRevoke.kind !== "open") throw new Error("Missing matter after revoke");
        expect(openAfterRevoke.card.version).toBe(revoked.version);
        expect(openAfterRevoke.text.progress).not.toContain("Post-revoke progress must fail");
        expect(openAfterRevoke.shares).toEqual([
          { botId: bot.botId, snapshotId, text: frozenShared, suggestion: null },
        ]);

        // 6. Private matterId cannot be passed as collaborationId even after revocation.
        pi.endpoint.enqueue(
          call("t6_find", { query: MatterToolName }, "tool_search"),
          call("t6_matter_id", {
            snapshotId: null,
            collaborationId: matterId,
            progress: null,
            next: null,
          }),
          { chunks: [{ text: "Private matter ID was rejected." }] },
        );
        const matterIdProbeTurn = yield* send(
          bot.botId,
          "main-matter-id-probe",
          "Attempt to read by raw matter ID.",
          [unseenGoal],
          secretTextAndSources,
        );
        expect(matterIdProbeTurn).toHaveLength(3);
        const matterIdResult = toolResultText(matterIdProbeTurn, "t6_matter_id");
        assertRejectedToolResult(matterIdResult);
        expect(matterIdResult).not.toContain(matterId);
        expect(matterIdResult).not.toContain(unseenGoal);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
