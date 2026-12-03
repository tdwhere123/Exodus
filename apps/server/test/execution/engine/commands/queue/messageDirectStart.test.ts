import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { makeMessageDirectStart } from "../../../../../src/execution/engine/commands/queue/messageDirectStart.ts";
import type { MessageDispatchCommand } from "../../../../../src/execution/engine/commands/dispatch/messageDispatchPlanning.ts";

const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");
const threadId = ThreadId.make("thread:direct-start");
const runId = RunId.make("run:direct-start");
const instanceId = ProviderInstanceId.make("pi");

const command = {
  type: "message.dispatch",
  commandId: CommandId.make("cmd:direct-start"),
  threadId,
  messageId: MessageId.make("msg:direct-start"),
  text: "Hello",
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  createdBy: "user",
  creationSource: "web",
} as MessageDispatchCommand;

describe("direct message run start", () => {
  it.effect("skips checkpoint scope when the start is deferred", () =>
    Effect.gen(function* () {
      let prepared = 0;
      const prepareDirectStart = makeMessageDirectStart({
        idAllocator: {
          derive: {
            providerThread: ({ nativeThreadId }: { nativeThreadId: string }) =>
              `provider-thread:${nativeThreadId}` as never,
            runAttempt: () => "attempt:direct" as never,
            rootNode: () => "node:direct" as never,
          },
        } as never,
        providerAdapters: {
          get: () =>
            Effect.succeed({
              driver: "pi",
            }),
        } as never,
        providerSessionIdFor: () => Effect.succeed("session:direct" as never),
        runtimePolicy: {
          resolve: () => Effect.succeed({ cwd: "/tmp" }),
        } as never,
        checkpointService: {
          prepareRootRunScope: () =>
            Effect.sync(() => {
              prepared += 1;
              return { id: "scope:direct" };
            }),
        } as never,
      });
      const started = yield* prepareDirectStart({
        command,
        projection: {
          thread: { id: threadId, worktreePath: "/tmp" },
        } as OrchestrationV2ThreadProjection,
        modelSelection: { instanceId, model: "test" },
        now,
        ordinal: 1,
        runId,
        freshContext: true,
        activeProviderThread: undefined,
        deferred: true,
      });
      assert.equal(started.checkpointScope, null);
      assert.equal(prepared, 0);
    }).pipe(Effect.provide(Layer.empty)),
  );
});
