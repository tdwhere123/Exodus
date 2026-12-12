import { assert, describe, it } from "@effect/vitest";
import {
  ContextHandoffId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  Revision,
  RunId,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  OrchestrationV2ContextHandoff,
  type OrchestrationV2HistoricalMessage,
  type OrchestrationV2ProviderThread,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { deliverContextHandoffs } from "../../../../src/execution/engine/continuity/ContextHandoffDelivery.ts";

const decodeHandoff = Schema.decodeUnknownSync(OrchestrationV2ContextHandoff);

const now = DateTime.makeUnsafe("2026-09-17T00:00:00Z");
const threadId = ThreadId.make("thread:handoff");
const nativeThreadId = "native:target";
const providerThread: OrchestrationV2ProviderThread = {
  id: ProviderThreadId.make("provider-thread:target"),
  driver: ProviderDriverKind.make("pi"),
  providerInstanceId: ProviderInstanceId.make("pi"),
  providerSessionId: null,
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: {
    driver: ProviderDriverKind.make("pi"),
    strength: "strong",
    nativeId: nativeThreadId,
  },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
};
const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
): OrchestrationV2HistoricalMessage => ({
  itemId: TurnItemId.make(id),
  role,
  text,
  threadId,
  runId: RunId.make("run:source"),
  providerThreadId: ProviderThreadId.make("provider-thread:source"),
  status: "interrupted",
  kind: role === "user" ? "user_message" : "assistant_message",
});
const messages = [
  message("item:one", "user", "Preserve every line.\n\n  And this indentation.\n"),
  message("item:two", "assistant", "Partial work: 日本語 🧪 مرحبا\n" + "x".repeat(600)),
];
const handoff: OrchestrationV2ContextHandoff = {
  id: ContextHandoffId.make("handoff:one"),
  threadId,
  targetRunId: RunId.make("run:target"),
  fromProviderThreadIds: [],
  toProviderThreadId: providerThread.id,
  coveredRunOrdinals: { from: 1, to: 2 },
  strategy: "full_thread_summary",
  status: "ready",
  summaryMessageId: null,
  summaryText: "",
  history: {
    messages,
    coverage: "Historical context; retrieve thread:handoff with exodus_thread_read.",
    omittedItems: 0,
  },
  createdByProviderInstanceId: null,
  createdAt: now,
  updatedAt: now,
};

describe("handoff delivery", () => {
  it.effect("records omitted recovery coverage separately from inline text", () =>
    Effect.gen(function* () {
      const omittedBeforeDelivery = TurnItemId.make("item:omitted-during-preparation");
      const oversized = message("item:oversized", "user", "x".repeat(20_000));
      let durable: OrchestrationV2ContextHandoff = {
        ...handoff,
        history: {
          ...handoff.history!,
          messages: [...messages, oversized],
          omittedItems: 1,
          omittedItemIds: [omittedBeforeDelivery],
        },
      };
      const result = yield* deliverContextHandoffs({
        handoffs: [durable],
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set(),
        persist: (value) =>
          Effect.sync(() => {
            durable = value;
          }),
      });
      assert.include(result.context, "omitted 2 items");
      assert.notInclude(result.context, oversized.text);
      assert.equal(durable.delivery?.status, "pending");
      yield* result.delivered;
      assert.equal(durable.delivery?.status, "inline");
      assert.deepEqual(
        durable.delivery?.itemIds,
        messages.map((item) => item.itemId),
      );
      assert.deepEqual(durable.delivery?.omittedItemIds, [omittedBeforeDelivery, oversized.itemId]);
      assert.deepEqual(decodeHandoff(durable).delivery, durable.delivery);
    }),
  );

  it.effect("does not repeat inline history after acceptance on the same native thread", () =>
    Effect.gen(function* () {
      let durable = handoff;
      const statuses: string[] = [];
      const input = {
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set<string>(),
        persist: (value: OrchestrationV2ContextHandoff) =>
          Effect.sync(() => {
            durable = value;
            statuses.push(value.delivery!.status);
          }),
      };
      const first = yield* deliverContextHandoffs({ ...input, handoffs: [durable] });
      assert.include(first.context, messages[0]!.text);
      assert.deepEqual(statuses, ["pending"]);
      yield* first.delivered;
      const second = yield* deliverContextHandoffs({ ...input, handoffs: [durable] });
      assert.equal(second.context, "");
      assert.deepEqual(statuses, ["pending", "inline"]);
    }),
  );

  it.effect("keeps user and assistant text exact and marks only accepted inline input", () =>
    Effect.gen(function* () {
      let durable = handoff;
      const result = yield* deliverContextHandoffs({
        handoffs: [handoff],
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set(),
        persist: (value) =>
          Effect.sync(() => {
            durable = value;
          }),
      });
      assert.include(result.context, messages[0]!.text);
      assert.include(result.context, messages[1]!.text);
      assert.equal(durable.delivery?.status, "pending");
      yield* result.delivered;
      assert.equal(durable.delivery?.status, "inline");
    }),
  );

  it.effect("defers handoff history during compaction until a normal turn", () =>
    Effect.gen(function* () {
      let durable = handoff;
      const persist = (value: OrchestrationV2ContextHandoff) =>
        Effect.sync(() => {
          durable = value;
        });
      const compact = yield* deliverContextHandoffs({
        handoffs: [durable],
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set(),
        deferInline: true,
        persist,
      });
      yield* compact.delivered;
      assert.equal(compact.context, "");
      assert.isUndefined((() => durable.delivery)());
      const next = yield* deliverContextHandoffs({
        handoffs: [durable],
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set(),
        persist,
      });
      assert.include(next.context, messages[0]!.text);
      yield* next.delivered;
      assert.equal(durable.delivery?.status, "inline");
    }),
  );

  it.effect("bounds accumulated recovery markers while keeping omitted history discoverable", () =>
    Effect.gen(function* () {
      const many = Array.from({ length: 100 }, (_, index) => ({
        ...handoff,
        id: ContextHandoffId.make(`handoff:retry:${index}`),
      }));
      const result = yield* deliverContextHandoffs({
        handoffs: many,
        providerThread,
        budget: 2_500,
        alreadyDeliveredItemIds: new Set(),
        persist: () => Effect.void,
      });
      assert.include(result.context, "detailed coverage references omitted");
      assert.include(result.context, "exodus_thread_read");
      assert.include(result.context, threadId);
      assert.isAtMost(Buffer.byteLength(result.context), 2_500);
      assert.include(result.context, messages[0]!.text);
    }),
  );

  it.effect("passes prepared references to a protected turn without rendering raw history", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:handoff");
      const preparedReference = {
        category: "handoff_exchange",
        text: "Prepared source material",
        source: {
          sourceId: SourceId.make("source:handoff"),
          revision: Revision.make(1),
          owner: { kind: "project", projectId },
          locator: { kind: "project_file", projectId, path: "fixture.md" },
          author: { kind: "user" },
          digest: "fixture-digest",
          publicationStatus: "committed",
          createdAt: "2026-09-17T00:00:00.000Z",
          deletedAt: null,
        },
      } as const;
      let prepared = 0;
      const input = {
        handoffs: [handoff],
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set<string>(),
        requireSourceAuthorization: true,
        prepareProtectedReferences: Effect.sync(() => {
          prepared++;
          return [preparedReference];
        }),
        persist: () => Effect.die("raw historical handoff must not be marked as delivered"),
      };
      const protectedTurn = yield* deliverContextHandoffs(input);
      assert.equal(protectedTurn.context, "");
      assert.deepEqual(protectedTurn.inlineHandoffs, []);
      assert.deepEqual(protectedTurn.protectedReferences, [preparedReference]);
      assert.isTrue(protectedTurn.excludedUnverifiedHistory);
      assert.equal(prepared, 1);
      yield* protectedTurn.delivered;
      const compact = yield* deliverContextHandoffs({ ...input, deferInline: true });
      assert.equal(compact.context, "");
      assert.deepEqual(compact.protectedReferences, []);
      assert.equal(prepared, 1);
    }),
  );

  it.effect("honors existing injected evidence for the same native thread", () =>
    Effect.gen(function* () {
      const result = yield* deliverContextHandoffs({
        handoffs: [
          {
            ...handoff,
            delivery: {
              nativeThreadId,
              status: "injected",
              itemIds: messages.map(({ itemId }) => itemId),
            },
          },
        ],
        providerThread,
        budget: 16_000,
        alreadyDeliveredItemIds: new Set(),
        persist: () => Effect.die("older accepted evidence must not be rewritten"),
      });
      assert.equal(result.context, "");
      yield* result.delivered;
    }),
  );

  it.effect("budgets multiple handoffs together and skips previously delivered items", () =>
    Effect.gen(function* () {
      const extra = {
        ...handoff,
        id: ContextHandoffId.make("handoff:two"),
        history: {
          ...handoff.history!,
          messages: [...messages, message("item:three", "assistant", "Latest result")],
        },
      };
      const result = yield* deliverContextHandoffs({
        handoffs: [handoff, extra],
        providerThread,
        budget: 2_500,
        alreadyDeliveredItemIds: new Set(["item:one"]),
        persist: () => Effect.void,
      });
      assert.isAtMost(Buffer.byteLength(result.context), 2_500);
      assert.notInclude(result.context, "Preserve every line");
      assert.equal(result.context.split("Partial work").length - 1, 1);
      assert.include(result.context, "Latest result");
    }),
  );

  it.effect("fails before delivery when even the coverage marker cannot fit", () =>
    Effect.gen(function* () {
      let calls = 0;
      const result = yield* deliverContextHandoffs({
        handoffs: [handoff],
        providerThread,
        budget: 0,
        alreadyDeliveredItemIds: new Set(),
        persist: () =>
          Effect.sync(() => {
            calls++;
          }),
      }).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.equal(calls, 0);
    }),
  );
});
