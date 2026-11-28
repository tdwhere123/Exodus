import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ProviderTurn } from "@exodus/contracts/execution";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type { ProviderAdapterV2Event } from "@exodus/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { providerRef } from "../../../src/server/execution/streamProjection.ts";
import {
  createPiAsyncSubagentState,
  emitSubagentTasks,
  parsePiAsyncSubagentSnapshots,
  piAsyncSubagentStatus,
  piSubagentOutput,
  piSyncSubagentTask,
  updateAsyncSubagents,
  type PiSubagentProjectionContext,
  type PiSubagentTurnState,
} from "../../../src/server/execution/subagentProjection.ts";

const INSTANCE_ID = ProviderInstanceId.make("pi");
const THREAD_ID = ThreadId.make("thread-subagent-proj-test");
const RUN_ID = RunId.make("run-subagent-proj-test");
const ROOT_NODE_ID = NodeId.make("node-root-subagent-proj-test");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread-subagent-proj-test");
const PROVIDER_TURN_ID = ProviderTurnId.make("provider-turn-subagent-proj-test");
const RUN_ATTEMPT_ID = RunAttemptId.make("attempt-subagent-proj-test");
const STARTED_AT = DateTime.makeUnsafe(1_700_000_000_000);

function makeTurnState(): PiSubagentTurnState {
  const providerTurn: OrchestrationV2ProviderTurn = {
    id: PROVIDER_TURN_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    nodeId: ROOT_NODE_ID,
    runAttemptId: RUN_ATTEMPT_ID,
    nativeTurnRef: providerRef("native-turn-1", "weak"),
    ordinal: 1,
    status: "running",
    startedAt: STARTED_AT,
    completedAt: null,
  };
  return {
    turnInput: {
      threadId: THREAD_ID,
      runId: RUN_ID,
      rootNodeId: ROOT_NODE_ID,
      providerThread: { id: PROVIDER_THREAD_ID },
    },
    providerTurn,
    itemOrdinals: new Map(),
    nextItemOrdinal: 101,
    toolStartedAt: new Map(),
  };
}

describe("Pi subagentProjection", () => {
  it("maps async subagent states and extracts failure or last assistant output", () => {
    assert.equal(piAsyncSubagentStatus("queued"), "pending");
    assert.equal(piAsyncSubagentStatus("running"), "running");
    assert.equal(piAsyncSubagentStatus("paused"), "waiting");
    assert.equal(piAsyncSubagentStatus("complete"), "completed");
    assert.equal(piAsyncSubagentStatus("partial"), "completed");
    assert.equal(piAsyncSubagentStatus("failed"), "failed");
    assert.equal(piAsyncSubagentStatus("rejected"), "failed");
    assert.equal(piAsyncSubagentStatus("stopped"), "interrupted");
    assert.isUndefined(piAsyncSubagentStatus("unknown"));

    assert.equal(
      piSubagentOutput({ exitCode: 1, errorMessage: "boom", stderr: "ignored" }),
      "boom",
    );
    assert.equal(piSubagentOutput({ stopReason: "error", stderr: "stderr trace" }), "stderr trace");
    assert.equal(
      piSubagentOutput({
        exitCode: 0,
        messages: [
          { role: "assistant", content: [{ type: "text", text: "earlier" }] },
          { role: "user", content: [{ type: "text", text: "follow-up" }] },
          { role: "assistant", content: [{ type: "text", text: "final answer" }] },
        ],
      }),
      "final answer",
    );
  });

  it("projects sync subagent tasks with bounded progress and result strings", () => {
    assert.isNull(piSyncSubagentTask({ task: "missing agent" }, false));

    const running = piSyncSubagentTask(
      {
        agent: "scout",
        task: "inspect",
        model: "sonnet",
        messages: [{ role: "assistant", content: "x".repeat(300) }],
      },
      false,
    );
    assert.deepEqual(running, {
      agent: "scout",
      task: "inspect",
      model: "sonnet",
      status: "running",
      progress: "x".repeat(200),
      result: null,
    });

    const aborted = piSyncSubagentTask(
      {
        agent: "scout",
        task: "inspect",
        stopReason: "aborted",
        errorMessage: "cancelled",
      },
      true,
    );
    assert.equal(aborted?.status, "interrupted");
    assert.equal(aborted?.result, "cancelled");
  });

  it("parses async subagent widget snapshots and ignores malformed lines", () => {
    const snapshots = parsePiAsyncSubagentSnapshots({
      widgetLines: [
        "unrelated line",
        "PI_SUBAGENT_ASYNC_JSON:{bad json",
        `PI_SUBAGENT_ASYNC_JSON:${JSON.stringify({ runs: [{ id: "run-1", state: "running" }] })}`,
      ],
    });
    assert.deepEqual(snapshots, [[{ id: "run-1", state: "running" }]]);
  });

  it.effect("projects native child telemetry on the parent run without a workspace binding", () =>
    Effect.gen(function* () {
      const emitted: Array<ProviderAdapterV2Event> = [];
      const ctx: PiSubagentProjectionContext = {
        derive: IdAllocator.derive,
        emit: (event) => Effect.sync(() => void emitted.push(event)),
        instanceId: INSTANCE_ID,
        asyncSubagents: createPiAsyncSubagentState(),
      };
      yield* emitSubagentTasks(
        ctx,
        makeTurnState(),
        "tool-subagent",
        {
          details: {
            results: [
              {
                agent: "scout",
                task: "inspect",
                childThreadId: "untrusted-child",
                cwd: "/tmp/untrusted-workspace",
                projectId: "untrusted-project",
                worktreePath: "/tmp/untrusted-worktree",
              },
            ],
          },
        },
        true,
      );
      const task = emitted.find((event) => event.type === "subagent.updated")?.subagent;
      const item = emitted.find((event) => event.type === "turn_item.updated")?.turnItem;
      for (const record of [task, item]) {
        assert.include(record!, {
          threadId: THREAD_ID,
          runId: RUN_ID,
          origin: "provider_native",
          childThreadId: null,
        });
        assert.doesNotHaveAnyKeys(record!, ["projectId", "cwd", "worktreePath", "branch"]);
      }
    }),
  );

  it.effect(
    "tracks async subagent widgets, deduplicates unchanged steps, and clears on settle",
    () =>
      Effect.gen(function* () {
        const emitted: Array<ProviderAdapterV2Event> = [];
        const ctx: PiSubagentProjectionContext = {
          derive: IdAllocator.derive,
          emit: (event) => Effect.sync(() => void emitted.push(event)),
          instanceId: INSTANCE_ID,
          asyncSubagents: createPiAsyncSubagentState(),
        };
        const turn = makeTurnState();

        // Snapshot arrives before tool result registers the async run.
        yield* updateAsyncSubagents(ctx, {
          widgetLines: [
            `PI_SUBAGENT_ASYNC_JSON:${JSON.stringify({
              runs: [
                {
                  id: "async-1",
                  state: "running",
                  children: [
                    {
                      id: "step-1",
                      kind: "step",
                      agent: "alpha",
                      state: "running",
                      model: "haiku",
                    },
                  ],
                },
              ],
            })}`,
          ],
        });
        assert.lengthOf(emitted, 0);

        // Registering the async launch emits background_work pending=true and replays buffered snapshot.
        yield* emitSubagentTasks(
          ctx,
          turn,
          "tool-subagent-1",
          { details: { results: [], asyncId: "async-1" } },
          true,
        );
        assert.isTrue(
          emitted.some((e) => e.type === "background_work.updated" && e.pending === true),
        );
        assert.equal(
          emitted.filter((e) => e.type === "subagent.updated" && e.subagent.title === "alpha")
            .length,
          1,
        );

        // Duplicate snapshot does not re-emit unchanged child; run settling before child keeps pending=true.
        const beforeDup = emitted.length;
        yield* updateAsyncSubagents(ctx, {
          widgetLines: [
            `PI_SUBAGENT_ASYNC_JSON:${JSON.stringify({
              runs: [
                {
                  id: "async-1",
                  state: "complete",
                  children: [
                    {
                      id: "step-1",
                      kind: "step",
                      agent: "alpha",
                      state: "running",
                      model: "haiku",
                    },
                  ],
                },
              ],
            })}`,
          ],
        });
        assert.lengthOf(emitted, beforeDup);
        assert.isTrue(ctx.asyncSubagents.runs.has("async-1"));

        // Settling the last child clears the tracked run and emits pending=false.
        yield* updateAsyncSubagents(ctx, {
          widgetLines: [
            `PI_SUBAGENT_ASYNC_JSON:${JSON.stringify({
              runs: [
                {
                  id: "async-1",
                  state: "complete",
                  children: [
                    {
                      id: "step-1",
                      kind: "step",
                      agent: "alpha",
                      state: "complete",
                      model: "haiku",
                    },
                  ],
                },
              ],
            })}`,
          ],
        });
        assert.isFalse(ctx.asyncSubagents.runs.has("async-1"));
        const settledBg = emitted.at(-1);
        assert.deepEqual(settledBg, {
          type: "background_work.updated",
          driver: ProviderDriverKind.make("pi"),
          providerTurnId: PROVIDER_TURN_ID,
          pending: false,
        });
      }),
  );
});
