import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  MessageId,
  RequestId,
  Revision,
  RunId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import {
  SourceReadResult,
  SourceRevisionRef,
  type SourcePageCursor,
} from "@exodus/contracts/source";
import {
  MatterChange,
  MatterQuery,
  RetryWorkResult,
  WorkRetryCommand,
  type MatterChangeResult,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { tombstoneFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import {
  markAttemptDispatchUnknownInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { settleWorkerResultInTx } from "../../../src/work/result/workResultPublication.ts";
import { WorkspaceFileSystem } from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import {
  admitMain,
  bindRun,
  draft,
  makeMatterRuntime,
  now,
  principal,
  runtime,
  seed,
  send,
  startedWork,
  workerRequest,
  workState,
} from "./matterWork.testkit.ts";

const decodeChange = Schema.decodeUnknownEffect(MatterChange);
const decodeQuery = Schema.decodeUnknownEffect(MatterQuery);
const decodeRetry = Schema.decodeUnknownEffect(RetryWorkResult);
const decodeReadResult = Schema.decodeUnknownEffect(
  Schema.Struct({ kind: Schema.Literal("readWorkResult"), page: SourceReadResult }),
);
const readResult = Effect.fn("MatterWorkResultsTest.readResult")(function* (
  matterId: string,
  attemptId: WorkAttemptId,
  result: SourceRevisionRef,
  cursor: SourcePageCursor | null = null,
) {
  return yield* queryMatters(
    principal,
    yield* decodeQuery({ action: "readWorkResult", matterId, attemptId, result, cursor }),
  );
});
const results = Effect.fn("MatterWorkResultsTest.results")(function* (matterId: string) {
  return yield* queryMatters(principal, { action: "workResults", matterId });
});
const acknowledge = Effect.fn("MatterWorkResultsTest.acknowledge")(function* (
  matter: MatterChangeResult,
  attemptId: WorkAttemptId,
  result: SourceRevisionRef | null,
  requestId: string,
) {
  return yield* changeMatter(
    principal,
    yield* decodeChange({
      action: "acknowledgeResult",
      matterId: matter.matterId,
      expectedVersion: matter.version,
      requestId,
      attemptId,
      result,
    }),
  );
});

// These reports declare no artifacts. Unexpected filesystem access fails through the empty mock;
// report publication, source ownership, admission, transactions and reads are production code.
const resultRuntime = runtime.pipe(Layer.provideMerge(Layer.mock(WorkspaceFileSystem)({})));
const settledAt = "2026-12-01T00:05:00.000Z";
type Worker = Pick<RetryWorkResult, "workItem" | "attempt">;
const reportText = (body: string) =>
  [
    body,
    "```work-result",
    JSON.stringify({ status: "completed", artifacts: [], unfinishedItems: [] }),
    "```",
  ].join("\n");

const start = Effect.fn("MatterWorkResultsTest.start")(function* (
  label: string,
  matter?: MatterChangeResult,
) {
  const accepted = yield* admitMain(send(`main:${label}`, matter));
  const actor = yield* bindRun(accepted.result);
  const admitted = startedWork(
    yield* (yield* WorkService).startWorker(
      workerRequest(`worker:${label}`, accepted.result),
      actor,
    ),
  );
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE exodus_runs SET status='completed',completed_at=${now}
    WHERE run_id=${actor.runId}`;
  return admitted;
});

const retry = Effect.fn("MatterWorkResultsTest.retry")(function* (worker: Worker, label: string) {
  const item = yield* readWorkItemInTx(worker.workItem.workItemId);
  if (!item) return yield* Effect.die("Expected admitted WorkItem");
  const receipt = yield* (yield* WorkService).dispatch({
    command: WorkRetryCommand,
    requestId: RequestId.make(`retry:${label}`),
    payload: { workItemId: item.workItemId, expectedVersion: item.version },
  });
  expect(receipt.outcome).toMatchObject({ kind: "success" });
  if (receipt.outcome.kind !== "success") return yield* Effect.die("Expected retry admission");
  return yield* decodeRetry(receipt.outcome.value);
});

const publish = Effect.fn("MatterWorkResultsTest.publish")(function* (
  worker: Worker,
  label: string,
  body: string | null = `${label}: the local summary is complete.`,
  completedAt = settledAt,
) {
  const sql = yield* SqlClient.SqlClient;
  const threadId = worker.attempt.childThreadId;
  const runId = RunId.make(`run:${label}`);
  yield* sql`INSERT INTO exodus_threads(thread_id,payload_json) VALUES (${threadId},
    json_object('id',${threadId},'projectId',NULL,'title','Matter Worker',
      'runtimeMode','full-access','interactionMode','default',
      'createdAt',${now},'updatedAt',${now},'archivedAt',NULL,'deletedAt',NULL))
    ON CONFLICT(thread_id) DO NOTHING`;
  yield* sql`INSERT INTO exodus_runs
    (run_id,thread_id,ordinal,provider,provider_thread_id,status,requested_at,completed_at,payload_json)
    VALUES (${runId},${threadId},1,'pi',NULL,'completed',${now},${completedAt},
      '{"pendingQuestion":false}')`;
  if (body !== null) {
    const text = reportText(body);
    yield* sql`INSERT INTO exodus_messages
      (message_id,thread_id,run_id,node_id,role,streaming,created_at,updated_at,payload_json)
      VALUES (${MessageId.make(`message:${label}`)},${threadId},${runId},NULL,'assistant',0,
        ${completedAt},${completedAt},json_object('text',${text}))`;
  }
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const item = yield* readWorkItemInTx(worker.workItem.workItemId);
      if (!item) return yield* Effect.die("Expected publication WorkItem");
      const settled = yield* settleWorkerResultInTx(threadId, item, runId, completedAt);
      expect(settled.outcome).toBe(body === null ? "failed" : "completed");
      expect(settled.result === null).toBe(body === null);
      return yield* recordAttemptTerminalInTx({
        attemptId: worker.attempt.attemptId,
        ...settled,
        now: completedAt,
      });
    }),
  );
});

const entry = (
  worker: Worker,
  matter: MatterChangeResult,
  result: SourceRevisionRef | null,
  extra: {
    readonly outcome?: "completed" | "failed" | "unknown";
    readonly archived?: boolean;
    readonly isCurrentAttempt?: boolean;
    readonly unavailable?: boolean;
  } = {},
) => ({
  workItemId: worker.workItem.workItemId,
  attemptId: worker.attempt.attemptId,
  responsibleBotId: worker.workItem.responsibleBotId,
  isCurrentAttempt: true,
  ordinal: worker.attempt.attemptOrdinal,
  outcome: "completed",
  archived: false,
  matterVersion: matter.version,
  result,
  unavailable: false,
  ...extra,
});
const matterState = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    matters: yield* sql`SELECT * FROM exodus_matters ORDER BY matter_id`,
    shares: yield* sql`SELECT * FROM exodus_matter_shares ORDER BY matter_id,bot_id`,
    sources: yield* sql`SELECT * FROM exodus_source_refs ORDER BY source_id`,
    sourceReceipts: yield* sql`SELECT * FROM exodus_matter_receipts ORDER BY matter_id,source_id`,
  };
});

it.live(
  "reopens a committed report under its original matter and reconciles a lost review receipt",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "matter-report-recovery-" });
      const path = (yield* Path.Path).join(root, "state.sqlite");
      const open = () =>
        makeMatterRuntime(Sqlite.layerFromPath(path).pipe(Layer.provide(NodeServices.layer))).pipe(
          Layer.provideMerge(Layer.mock(WorkspaceFileSystem)({})),
        );
      const { a, b, worker, result } = yield* Effect.gen(function* () {
        const a = yield* seed();
        const b = yield* changeMatter(principal, {
          action: "organize",
          requestId: RequestId.make("other-matter"),
          draft,
        });
        const worker = yield* start("original", a);
        const { attempt } = yield* publish(worker, "r8");
        if (!attempt.result) return yield* Effect.die("Expected committed report");
        return { a, b, worker, result: attempt.result };
      }).pipe(Effect.provide(open()));
      const edited = yield* Effect.gen(function* () {
        yield* queryMatters(principal, { action: "open", matterId: b.matterId });
        const updated = yield* changeMatter(principal, {
          action: "editText",
          matterId: a.matterId,
          expectedVersion: a.version,
          requestId: RequestId.make("tighten"),
          text: { ...draft.text, decisions: "Do not run again" },
        });
        expect(yield* results(b.matterId)).toEqual({ kind: "workResults", items: [] });
        expect(yield* results(a.matterId)).toEqual({
          kind: "workResults",
          items: [entry(worker, a, result)],
        });
        yield* acknowledge(updated, worker.attempt.attemptId, result, "review-r8");
        return updated;
      }).pipe(Effect.provide(open()));
      yield* Effect.gen(function* () {
        expect(yield* acknowledge(edited, worker.attempt.attemptId, result, "review-r8")).toEqual(
          edited,
        );
        expect(yield* results(a.matterId)).toEqual({ kind: "workResults", items: [] });
        expect(
          yield* queryMatters(principal, { action: "open", matterId: a.matterId }),
        ).toMatchObject({ kind: "open", text: { ...draft.text, decisions: "Do not run again" } });
      }).pipe(Effect.provide(open()));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "lists committed assigned results without treating query or display as acknowledgement",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const worker = yield* start("assigned", matter);
      expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [] });
      const terminal = yield* publish(worker, "assigned");
      const result = terminal.attempt.result;
      if (result === null) return yield* Effect.die("Expected published source revision");
      expect(yield* lookupFormalSource(result.sourceId)).toMatchObject({
        revision: result.revision,
        publicationStatus: "committed",
        owner: { kind: "restricted_work", workItemId: worker.workItem.workItemId },
        author: { kind: "worker", attemptId: worker.attempt.attemptId },
      });
      const before = yield* workState;
      const privateState = yield* matterState;
      const pending = { kind: "workResults", items: [entry(worker, matter, result)] };
      expect(yield* results(matter.matterId)).toEqual(pending);
      expect(
        yield* decodeReadResult(
          yield* readResult(matter.matterId, worker.attempt.attemptId, result),
        ),
      ).toEqual({
        kind: "readWorkResult",
        page: {
          kind: "page",
          source: result,
          text: reportText("assigned: the local summary is complete."),
          nextCursor: null,
        },
      });
      yield* queryMatters(principal, { action: "open", matterId: matter.matterId });
      yield* queryMatters(principal, { action: "list", history: false });
      expect(yield* results(matter.matterId)).toEqual(pending);
      expect(yield* workState).toEqual(before);
      expect(yield* matterState).toEqual(privateState);
      expect(yield* acknowledge(matter, worker.attempt.attemptId, result, "ack-assigned")).toEqual(
        matter,
      );
      expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [] });
      expect(yield* matterState).toEqual(privateState);
      const after = yield* workState;
      expect({ ...after, events: before.events }).toEqual(before);
      expect(terminal.workItem.result).toEqual(result);
    }).pipe(Effect.provide(resultRuntime)),
);

it.effect(
  "keeps same-goal matters and ordinary Workers separate when acknowledging one result",
  () =>
    Effect.gen(function* () {
      const a = yield* seed();
      const b = yield* changeMatter(principal, {
        action: "organize",
        requestId: RequestId.make("organize-b"),
        draft: { ...draft, text: { ...draft.text, title: "Private matter B" } },
      });
      const workerA = yield* start("a", a);
      const workerB = yield* start("b", b);
      const ordinary = yield* start("ordinary");
      const resultA = (yield* publish(workerA, "a")).attempt.result;
      const resultB = (yield* publish(workerB, "b")).attempt.result;
      yield* publish(ordinary, "ordinary");
      if (resultA === null) return yield* Effect.die("Expected matter A report");
      expect(yield* readResult(b.matterId, workerA.attempt.attemptId, resultA)).toEqual({
        kind: "unavailable",
      });
      expect(yield* results(a.matterId)).toEqual({
        kind: "workResults",
        items: [entry(workerA, a, resultA)],
      });
      const pendingB = { kind: "workResults", items: [entry(workerB, b, resultB)] };
      expect(yield* results(b.matterId)).toEqual(pendingB);
      expect(
        yield* Effect.flip(acknowledge(a, workerB.attempt.attemptId, resultB, "cross-matter")),
      ).toEqual({ _tag: "target_invalidated" });
      yield* acknowledge(a, workerA.attempt.attemptId, resultA, "ack-a-only");
      expect(yield* results(a.matterId)).toEqual({ kind: "workResults", items: [] });
      expect(yield* results(b.matterId)).toEqual(pendingB);
    }).pipe(Effect.provide(resultRuntime)),
);

it.effect(
  "retains the frozen matter version after pause and editing and rejects a stale acknowledgement",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const worker = yield* start("before-pause", matter);
      const paused = yield* changeMatter(principal, {
        action: "status",
        requestId: RequestId.make("pause"),
        matterId: matter.matterId,
        expectedVersion: matter.version,
        status: "paused",
      });
      const edited = yield* changeMatter(principal, {
        action: "edit",
        requestId: RequestId.make("edit-paused"),
        matterId: matter.matterId,
        expectedVersion: paused.version,
        draft: { ...draft, text: { ...draft.text, next: "Review the changed plan" } },
      });
      const result = (yield* publish(worker, "after-edit")).attempt.result;
      const pending = { kind: "workResults", items: [entry(worker, matter, result)] };
      const before = yield* matterState;
      expect(yield* results(matter.matterId)).toEqual(pending);
      expect(
        yield* Effect.flip(acknowledge(matter, worker.attempt.attemptId, result, "stale-ack")),
      ).toEqual({
        _tag: "version_conflict",
        expectedVersion: matter.version,
        actualVersion: edited.version,
      });
      expect(yield* results(matter.matterId)).toEqual(pending);
      expect(yield* acknowledge(edited, worker.attempt.attemptId, result, "current-ack")).toEqual(
        edited,
      );
      expect(yield* matterState).toEqual(before);
      expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [] });
    }).pipe(Effect.provide(resultRuntime)),
);

it.effect("acknowledges failed results without a body and leaves the retry result pending", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const first = yield* start("r8", matter);
    const failed = yield* publish(first, "r8", null);
    expect(failed.attempt).toMatchObject({ terminalOutcome: "failed", result: null });
    const r8 = entry(first, matter, null, { outcome: "failed" });
    expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [r8] });
    const second = yield* retry(first, "r9");
    expect(yield* results(matter.matterId)).toEqual({
      kind: "workResults",
      items: [{ ...r8, isCurrentAttempt: false }],
    });
    const result = (yield* publish(second, "r9", undefined, "2026-12-01T00:06:00.000Z")).attempt
      .result;
    const r9 = entry(second, matter, result);
    expect(second.workItem.workItemId).toBe(first.workItem.workItemId);
    expect(second.attempt.attemptOrdinal).toBe(2);
    expect(yield* results(matter.matterId)).toEqual({
      kind: "workResults",
      items: [r9, { ...r8, isCurrentAttempt: false }],
    });
    yield* acknowledge(matter, first.attempt.attemptId, null, "ack-r8");
    expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [r9] });
    yield* acknowledge(matter, first.attempt.attemptId, null, "ack-r8");
    expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [r9] });
    yield* acknowledge(matter, second.attempt.attemptId, result, "ack-r9");
    expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [] });
  }).pipe(Effect.provide(resultRuntime)),
);

it.effect(
  "lists a superseded late result separately in arrival order and keeps it after acknowledging the retry",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const first = yield* start("late-r8", matter);
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        markAttemptDispatchUnknownInTx({
          attemptId: first.attempt.attemptId,
          wait: true,
          now: settledAt,
        }),
      );
      expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [] });
      const second = yield* retry(first, "early-r9");
      const r9 = (yield* publish(second, "early-r9")).attempt.result;
      const late = yield* publish(first, "late-r8", undefined, "2026-12-01T00:07:00.000Z");
      expect(late.attempt.isArchivedLateResult).toBe(true);
      expect(late.delivery?.kind).toBe("archived_late_result");
      const lateEntry = entry(first, matter, late.attempt.result, {
        archived: true,
        isCurrentAttempt: false,
      });
      expect(yield* results(matter.matterId)).toEqual({
        kind: "workResults",
        items: [lateEntry, entry(second, matter, r9)],
      });
      yield* acknowledge(matter, second.attempt.attemptId, r9, "ack-early-r9");
      expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [lateEntry] });
      yield* acknowledge(matter, first.attempt.attemptId, late.attempt.result, "ack-late-r8");
      expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [] });
    }).pipe(Effect.provide(resultRuntime)),
);

it.effect(
  "replays the original acknowledgement after a later edit without changing the draft or adding receipts",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const worker = yield* start("replay", matter);
      const result = (yield* publish(worker, "replay")).attempt.result;
      const acknowledged = yield* acknowledge(
        matter,
        worker.attempt.attemptId,
        result,
        "lost-response",
      );
      expect(acknowledged).toEqual(matter);
      yield* changeMatter(principal, {
        action: "edit",
        requestId: RequestId.make("edit-after-ack"),
        matterId: matter.matterId,
        expectedVersion: matter.version,
        draft: { ...draft, text: { ...draft.text, progress: "Owner edited after reviewing" } },
      });
      const sql = yield* SqlClient.SqlClient;
      const receipts = yield* sql`SELECT * FROM exodus_command_receipts ORDER BY rowid`;
      const before = yield* matterState;
      const beforeWork = yield* workState;
      expect(yield* acknowledge(matter, worker.attempt.attemptId, result, "lost-response")).toEqual(
        acknowledged,
      );
      expect(
        yield* Effect.flip(acknowledge(matter, worker.attempt.attemptId, null, "lost-response")),
      ).toEqual({ _tag: "request_conflict", requestId: "lost-response" });
      expect(yield* sql`SELECT * FROM exodus_command_receipts ORDER BY rowid`).toEqual(receipts);
      expect(yield* matterState).toEqual(before);
      expect(yield* workState).toEqual(beforeWork);
      expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [] });
    }).pipe(Effect.provide(resultRuntime)),
);

it.effect("keeps the result pending when committing its acknowledgement receipt fails", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const worker = yield* start("rollback", matter);
    const result = (yield* publish(worker, "rollback")).attempt.result;
    const sql = yield* SqlClient.SqlClient;
    const pending = yield* results(matter.matterId);
    const before = yield* matterState;
    const beforeWork = yield* workState;
    const receipts = yield* sql`SELECT * FROM exodus_command_receipts ORDER BY rowid`;
    yield* sql`CREATE TRIGGER reject_result_ack BEFORE INSERT ON exodus_command_receipts
      WHEN NEW.command='matter.acknowledgeResult'
      BEGIN SELECT RAISE(ABORT,'Result acknowledgement unavailable'); END`;
    expect(
      yield* Effect.flip(acknowledge(matter, worker.attempt.attemptId, result, "rollback-ack")),
    ).toEqual({ _tag: "internal_fault" });
    expect(yield* results(matter.matterId)).toEqual(pending);
    expect(yield* matterState).toEqual(before);
    expect(yield* workState).toEqual(beforeWork);
    expect(yield* sql`SELECT * FROM exodus_command_receipts ORDER BY rowid`).toEqual(receipts);
    yield* sql`DROP TRIGGER reject_result_ack`;
    expect(yield* acknowledge(matter, worker.attempt.attemptId, result, "rollback-ack")).toEqual(
      matter,
    );
    expect(yield* results(matter.matterId)).toEqual({ kind: "workResults", items: [] });
  }).pipe(Effect.provide(resultRuntime)),
);

it.effect(
  "rejects wrong revisions and unavailable results instead of acknowledging their absence",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const worker = yield* start("revision", matter);
      const result = (yield* publish(worker, "revision")).attempt.result;
      if (result === null) return yield* Effect.die("Expected published revision");
      const pending = yield* results(matter.matterId);
      for (const [label, ref] of [
        ["wrong-revision", { ...result, revision: Revision.make(result.revision + 1) }],
        ["missing-revision", null],
      ] as const) {
        expect(
          yield* Effect.flip(acknowledge(matter, worker.attempt.attemptId, ref, label)),
        ).toEqual({ _tag: "target_invalidated" });
        expect(yield* results(matter.matterId)).toEqual(pending);
      }
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_messages SET payload_json=json_object('text','different')
        WHERE thread_id=${worker.attempt.childThreadId} AND role='assistant'`;
      expect(yield* readResult(matter.matterId, worker.attempt.attemptId, result)).toEqual({
        kind: "readWorkResult",
        page: { kind: "revision_mismatch" },
      });
      expect(
        yield* Effect.flip(
          acknowledge(matter, worker.attempt.attemptId, result, "mismatched-body"),
        ),
      ).toEqual({ _tag: "target_invalidated" });
      expect(
        yield* sql.withTransaction(tombstoneFormalSource({ ...result, deletedAt: settledAt })),
      ).toBe(true);
      const unavailable = {
        kind: "workResults",
        items: [entry(worker, matter, null, { unavailable: true })],
      };
      expect(yield* results(matter.matterId)).toEqual(unavailable);
      for (const [label, ref] of [
        ["deleted-source", result],
        ["deleted-null", null],
      ] as const) {
        expect(
          yield* Effect.flip(acknowledge(matter, worker.attempt.attemptId, ref, label)),
        ).toEqual({ _tag: "target_invalidated" });
        expect(yield* results(matter.matterId)).toEqual(unavailable);
      }
    }).pipe(Effect.provide(resultRuntime)),
);

it.effect(
  "preserves committed unknown outcomes and denies unverified or read-only acknowledgements",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const worker = yield* start("unknown", matter);
      const sql = yield* SqlClient.SqlClient;
      const unknown = yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: worker.attempt.attemptId,
          outcome: "unknown",
          result: null,
          failureReason: "Runtime outcome is not confirmed",
          now: settledAt,
        }),
      );
      expect(unknown.workItem).toMatchObject({
        status: "waiting",
        waitingReason: "unknown_outcome",
      });
      const pending = {
        kind: "workResults",
        items: [entry(worker, matter, null, { outcome: "unknown" })],
      };
      expect(yield* results(matter.matterId)).toEqual(pending);
      expect(
        yield* Effect.flip(acknowledge(matter, worker.attempt.attemptId, null, "ack-unknown")),
      ).toEqual({ _tag: "target_invalidated" });
      const readOnly = verifyHumanReadPrincipal({
        ...principal,
        scopes: [AuthOrchestrationReadScope],
      })!;
      const input = yield* decodeChange({
        action: "acknowledgeResult",
        matterId: matter.matterId,
        expectedVersion: matter.version,
        requestId: "read-only-ack",
        attemptId: worker.attempt.attemptId,
        result: null,
      });
      expect(yield* Effect.flip(changeMatter(readOnly, input))).toEqual({
        _tag: "permission_denied",
      });
      const unverified = {
        kind: "verified_human",
        sessionId: principal.sessionId,
        subject: principal.subject,
        scopes: principal.scopes,
      };
      expect(yield* Effect.flip(changeMatter(unverified as never, input))).toEqual({
        _tag: "permission_denied",
      });
      expect(yield* results(matter.matterId)).toEqual(pending);
    }).pipe(Effect.provide(resultRuntime)),
);

it.effect("keeps each report page readable when a surrogate pair straddles the limit", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const worker = yield* start("paged", matter);
    const body = "R😀".repeat(3000);
    const text = reportText(body);
    const result = (yield* publish(worker, "paged", body)).attempt.result;
    if (result === null) return yield* Effect.die("Expected paged report source");
    const first = yield* decodeReadResult(
      yield* readResult(matter.matterId, worker.attempt.attemptId, result),
    );
    expect(first.page.kind).toBe("page");
    if (first.page.kind !== "page") return yield* Effect.die("Expected first report page");
    expect(first.page.source).toEqual(result);
    expect(first.page.text.length).toBe(8191);
    expect(first.page.text.isWellFormed()).toBe(true);
    expect(first.page.nextCursor).not.toBeNull();
    if (first.page.nextCursor === null) return yield* Effect.die("Expected report continuation");
    const second = yield* decodeReadResult(
      yield* readResult(matter.matterId, worker.attempt.attemptId, result, first.page.nextCursor),
    );
    if (second.page.kind !== "page") return yield* Effect.die("Expected last report page");
    expect(second.page.source).toEqual(result);
    expect(second.page.nextCursor).toBeNull();
    expect(second.page.text.isWellFormed()).toBe(true);
    expect(first.page.text + second.page.text).toBe(text);
    expect(yield* results(matter.matterId)).toEqual({
      kind: "workResults",
      items: [entry(worker, matter, result)],
    });
  }).pipe(Effect.provide(resultRuntime)),
);

it.effect.each(["source", "body"] as const)(
  "refuses the next page and acknowledgement when the report %s disappears",
  (missing) =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const worker = yield* start(missing, matter);
      const result = (yield* publish(worker, missing, "x".repeat(9000))).attempt.result;
      if (!result) return yield* Effect.die("Expected published report");
      const { attemptId, childThreadId } = worker.attempt;
      const first = yield* decodeReadResult(yield* readResult(matter.matterId, attemptId, result));
      if (first.page.kind !== "page" || !first.page.nextCursor)
        return yield* Effect.die("Expected report continuation");
      const sql = yield* SqlClient.SqlClient;
      if (missing === "source") {
        expect(
          yield* sql.withTransaction(tombstoneFormalSource({ ...result, deletedAt: settledAt })),
        ).toBe(true);
      } else {
        yield* sql`DELETE FROM exodus_messages WHERE thread_id=${childThreadId} AND role='assistant'`;
      }
      expect(yield* readResult(matter.matterId, attemptId, result, first.page.nextCursor)).toEqual(
        missing === "source"
          ? { kind: "unavailable" }
          : { kind: "readWorkResult", page: { kind: "not_found" } },
      );
      expect(yield* Effect.flip(acknowledge(matter, attemptId, result, missing))).toEqual({
        _tag: "target_invalidated",
      });
    }).pipe(Effect.provide(resultRuntime)),
);
