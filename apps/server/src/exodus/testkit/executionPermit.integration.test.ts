// @effect-diagnostics globalFetchInEffect:off - exercise the loopback HTTP routes.
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import {
  EXECUTION_BOOTSTRAP_PATH,
  EXECUTION_CONTEXT_ACK_PATH,
  EXECUTION_CONTEXT_PATH,
  type McpProviderSessionConfig,
} from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { grantProject, seedMainBot } from "../authorization/Authorization.testkit.ts";
import { makeExecutionHttp, seedExecutionRun } from "./executionHttpTestkit.ts";
import { layer } from "./personaRuntime.testkit.ts";

function postContext(config: McpProviderSessionConfig, path: string, body?: string) {
  return Effect.promise(() =>
    fetch(new URL(path, config.endpoint), {
      method: "POST",
      headers: {
        authorization: config.authorizationHeader,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body }),
    }),
  );
}

it.live("requires an active acknowledged delivery for every outbound permit", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("permit-lifecycle");
    const runId = RunId.make("run:permit-lifecycle");
    const instanceId = ProviderInstanceId.make("pi");
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection: { instanceId, model: "local/fixture", effort: "off" },
    });
    const http = yield* makeExecutionHttp(Layer.empty);
    const { config } = yield* http.issue(runId, instanceId);
    const execution = config.execution!;
    const permit = (url: string | URL = execution.barrierEndpoint) =>
      Effect.promise(() =>
        fetch(url, {
          method: "POST",
          headers: { authorization: `Bearer ${execution.barrierToken}` },
        }),
      );
    expect(
      (yield* permit(new URL(EXECUTION_BOOTSTRAP_PATH, execution.barrierEndpoint))).status,
    ).toBe(204);
    expect((yield* permit()).status).toBe(403);
    const deliveryId = yield* execution.armContext!("frozen prefix");
    expect((yield* permit()).status).toBe(403);
    const response = yield* postContext(config, EXECUTION_CONTEXT_PATH);
    expect(response.status).toBe(200);
    expect(yield* Effect.promise(() => response.json())).toEqual({
      deliveryId,
      stablePrefix: "frozen prefix",
    });
    const ack = () =>
      postContext(config, EXECUTION_CONTEXT_ACK_PATH, JSON.stringify({ deliveryId }));
    expect((yield* ack()).status).toBe(204);
    expect((yield* permit()).status).toBe(204);
    yield* execution.finishContext!(deliveryId!);
    expect((yield* postContext(config, EXECUTION_CONTEXT_PATH)).status).toBe(403);
    expect((yield* ack()).status).toBe(403);
    expect((yield* permit()).status).toBe(403);
  }).pipe(Effect.provide(layer)),
);
