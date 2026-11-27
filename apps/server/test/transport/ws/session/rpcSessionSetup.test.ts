import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
} from "@exodus/contracts/host";
import type { ScheduledTaskListResult } from "@exodus/contracts/legacy-ade";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  authorizeScopedEffect,
  hasCompatibleOrchestrationProtocol,
  readSettingsClient,
  withVisibleWebhookUrls,
} from "../../../../src/transport/ws/session/rpcSessionSetup.ts";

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
