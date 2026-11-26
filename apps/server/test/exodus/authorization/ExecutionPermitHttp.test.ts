// @effect-diagnostics globalFetchInEffect:off -- exercise real loopback status mapping.
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@exodus/contracts";
import { EXECUTION_BOOTSTRAP_PATH } from "@exodus/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { makeExecutionHttp, seedExecutionRun } from "../testkit/executionHttpTestkit.ts";
import { layer } from "../testkit/personaRuntime.testkit.ts";
import { grantProject, seedMainBot } from "./Authorization.testkit.ts";
import { SourceAuthorization } from "../../../src/exodus/authorization/SourceAuthorization.ts";

it.live("distinguishes live authorization faults and evidence write faults from refusal", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("permit-fault");
    const runId = RunId.make("run:permit-fault");
    const instanceId = ProviderInstanceId.make("pi");
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection: { instanceId, model: "local/fixture", effort: "off" },
    });
    const auth = yield* SourceAuthorization;
    let failing = true;
    const http = yield* makeExecutionHttp(Layer.empty).pipe(
      Effect.provideService(SourceAuthorization, {
        ...auth,
        authorizeExecution: (caller) =>
          failing
            ? Effect.fail({ _tag: "internal_fault" } as const)
            : auth.authorizeExecution(caller),
      }),
    );
    const { config } = yield* http.issue(runId, instanceId);
    const credential = config.execution!;
    const post = (url: string | URL, body: object) =>
      Effect.promise(() =>
        fetch(url, {
          method: "POST",
          headers: {
            authorization: "Bearer " + credential.barrierToken,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );
    expect(
      (yield* post(new URL(EXECUTION_BOOTSTRAP_PATH, credential.barrierEndpoint), {
        phase: "authorize",
      })).status,
    ).toBe(500);
    failing = false;
    const send = { phase: "send", assemblyIds: [] };
    expect((yield* post(credential.barrierEndpoint, send)).status).toBe(403);
    const assembly = "12345678-1234-4234-8234-123456789abc";
    const delivery = yield* credential.armContext!("prefix", assembly);
    const caller = (yield* http.registry.resolveBarrier!(credential.barrierToken))!.thread;
    yield* http.registry.acknowledgeExecutionContext!(caller, delivery!);
    expect((yield* post(credential.barrierEndpoint, send)).status).toBe(204);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE exodus_context_evidence RENAME TO hidden_evidence`;
    expect((yield* post(credential.barrierEndpoint, send)).status).toBe(500);
  }).pipe(Effect.provide(layer)),
);
