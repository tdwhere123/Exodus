import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  type ScheduledTaskListResult,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import * as Orchestrator from "../orchestration-v2/commands/Orchestrator.ts";
import * as ProviderSessionManager from "../orchestration-v2/sessions/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/threads/ThreadManagementService.ts";
import {
  authorizeScopedEffect,
  hasCompatibleOrchestrationProtocol,
  makeLazyMcpAppRequests,
  readSettingsClient,
  withVisibleWebhookUrls,
} from "./rpcSessionSetup.ts";

const mcpRequestsBuilt = vi.hoisted(() => vi.fn());
vi.mock(import("../mcpApps/McpAppRequests.ts"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    layer: original.layer.pipe(Layer.tap(() => Effect.sync(mcpRequestsBuilt))),
  };
});

it.effect("protocol and capability helpers parse URL handshake parameters", () =>
  Effect.sync(() => {
    assert.isTrue(
      hasCompatibleOrchestrationProtocol(
        new URL(
          `ws://localhost/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}`,
        ),
      ),
    );
    assert.isFalse(hasCompatibleOrchestrationProtocol(new URL("ws://localhost/ws")));
    assert.deepEqual(
      readSettingsClient(
        new URL(
          `ws://localhost/ws?${CLIENT_CAPABILITIES_QUERY_PARAM}=foo,${SETTINGS_SECRET_REFERENCES_CAPABILITY}`,
        ),
      ),
      { secretReferences: true },
    );
    assert.deepEqual(readSettingsClient(new URL("ws://localhost/ws")), {
      secretReferences: false,
    });
  }),
);

it.effect("withVisibleWebhookUrls hides webhook URLs without operate scope", () =>
  Effect.sync(() => {
    const sample = {
      tasks: [
        {
          id: "task-1",
          webhook: { url: "https://example.test/hook" },
        },
      ],
    } as unknown as ScheduledTaskListResult;

    const redacted = withVisibleWebhookUrls([AuthOrchestrationReadScope], sample);
    assert.equal("webhook" in (redacted.tasks[0] ?? {}), false);

    const visible = withVisibleWebhookUrls([AuthOrchestrationOperateScope], sample);
    assert.deepEqual(visible, sample);
  }),
);

it.effect("authorizeScopedEffect runs authorized effects and rejects missing scopes", () =>
  Effect.gen(function* () {
    const allowed = yield* authorizeScopedEffect(
      [AuthAccessReadScope],
      AuthAccessReadScope,
      Effect.succeed("ok"),
    );
    assert.equal(allowed, "ok");

    const denied = yield* Effect.flip(
      authorizeScopedEffect(
        [AuthOrchestrationReadScope],
        AuthAccessReadScope,
        Effect.die("must not execute"),
      ),
    );
    assert.equal(denied._tag, "EnvironmentAuthorizationError");
  }),
);

it.effect("makeLazyMcpAppRequests defers layer build until first use and caches per scope", () =>
  Effect.gen(function* () {
    mcpRequestsBuilt.mockClear();
    const lazy = yield* makeLazyMcpAppRequests();
    assert.equal(mcpRequestsBuilt.mock.calls.length, 0);

    const first = yield* lazy;
    const second = yield* lazy;
    assert.equal(first, second);
    assert.equal(mcpRequestsBuilt.mock.calls.length, 1);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({}),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
      ),
    ),
    Effect.scoped,
  ),
);
