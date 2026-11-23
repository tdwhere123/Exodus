// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the artifact availability synchronously.
import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as NodeFS from "node:fs";

import { BUILT_IN_DRIVERS } from "../../provider/builtInDrivers.ts";
import { makePiTestHarness, piTestExecutable, piTestServices } from "./piTestHarness.ts";

const threadId = ThreadId.make("local-pi-production-thread");

describe.skipIf(!process.env.EXODUS_TEST_PI_EXECUTABLE && !NodeFS.existsSync(piTestExecutable))(
  "Pinned Pi production driver orchestration",
  () => {
    it.live(
      "routes an explicit instance, model, and thinking level through the registered Pi driver",
      () =>
        Effect.gen(function* () {
          const harness = yield* makePiTestHarness({
            replies: [{ chunks: [{ text: "Local " }, { text: "response" }] }],
          });
          expect(harness.driver).toBe(
            BUILT_IN_DRIVERS.find((driver) => driver.driverKind === "pi"),
          );
          expect(harness.instanceId).toBe("pi-local-contract");
          expect(harness.model).toBe("local-contract/deliberate");

          const modelSelection = {
            instanceId: harness.instanceId,
            model: harness.model,
            options: [{ id: "thinking", value: "high" }],
          };
          const runtimePolicy = {
            cwd: harness.cwd,
            runtimeMode: "full-access",
            interactionMode: "default",
          } as const;
          const runtime = yield* harness.adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(`local-pi-session-${threadId}`),
            modelSelection,
            runtimePolicy,
          });
          const thread = yield* runtime.ensureThread({
            threadId,
            modelSelection,
            runtimePolicy,
          });
          const now = yield* DateTime.now;
          const appThread = {
            id: threadId,
            projectId: ProjectId.make("local-pi-project"),
            title: "Local Pi production driver",
            createdBy: "user",
            creationSource: "web",
            providerInstanceId: harness.instanceId,
            modelSelection,
            runtimeMode: runtimePolicy.runtimeMode,
            interactionMode: runtimePolicy.interactionMode,
            branch: null,
            worktreePath: null,
            activeProviderThreadId: thread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          } satisfies OrchestrationV2AppThread;
          const runId = RunId.make(`${threadId}-run-1`);
          yield* runtime.startTurn({
            appThread,
            threadId,
            providerThread: thread,
            runId,
            runOrdinal: 1,
            providerTurnOrdinal: 1,
            attemptId: RunAttemptId.make(`${runId}-attempt`),
            rootNodeId: NodeId.make(`${runId}-root`),
            message: {
              messageId: MessageId.make(`${runId}-message`),
              text: "Local question",
              attachments: [],
              createdBy: "user",
              creationSource: "web",
            },
            modelSelection,
            runtimePolicy,
          });
          const events = yield* runtime.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runCollect,
          );
          expect(events.at(-1)).toMatchObject({ type: "turn.terminal", status: "completed" });
          expect(harness.endpoint.requests).toHaveLength(1);
          expect(harness.endpoint.requests[0]).toMatchObject({
            method: "POST",
            url: "/v1/chat/completions",
            headers: { authorization: `Bearer ${harness.apiKey}` },
            body: {
              model: "deliberate",
              reasoning_effort: "high",
              stream: true,
            },
          });
        }).pipe(Effect.scoped, Effect.provide(piTestServices)),
    );
  },
);
