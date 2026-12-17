// @effect-diagnostics globalFetchInEffect:off - exercise the loopback HTTP routes.
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import { RevokeBotProjectCommand } from "@exodus/contracts/access";
import {
  EXECUTION_BOOTSTRAP_PATH,
  EXECUTION_CONTEXT_ACK_PATH,
  EXECUTION_CONTEXT_PATH,
  type McpProviderSessionConfig,
} from "@exodus/provider-core/server/mcpSession";
import * as Deferred from "effect/Deferred";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import { CommandHandlers } from "../../../src/composition/runtime/CommandDispatch.ts";
import {
  grantProject,
  revokeProject,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import {
  persistContextEvidence,
  readContextEvidence,
} from "../../../src/execution/context/contextEvidence.ts";
import { rejectedTurnEvidence } from "../../../src/execution/context/turnContext.ts";
import { makeExecutionHttp, seedExecutionRun } from "./executionHttpTestkit.ts";
import { layer } from "../persona/personaRuntime.testkit.ts";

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

const setup = Effect.fn("ExecutionPermitFixture.setup")(function* (
  beforePermitDecision?: Effect.Effect<void>,
) {
  yield* seedMainBot();
  yield* grantProject("permit-lifecycle");
  const runId = RunId.make("run:permit-lifecycle");
  const instanceId = ProviderInstanceId.make("pi");
  const snapshot = yield* seedExecutionRun({
    runId,
    ordinal: 1,
    cwd: "/workspace",
    allowedToolIds: ["read", "write", "edit", "bash"],
    modelSelection: { instanceId, model: "local/fixture", effort: "off" },
  });
  const http = yield* makeExecutionHttp(
    Layer.empty,
    beforePermitDecision === undefined ? {} : { beforePermitDecision: () => beforePermitDecision },
  );
  const { config } = yield* http.issue(runId, instanceId);
  const execution = config.execution!;
  const permit = (
    url: string | URL = execution.barrierEndpoint,
    body = JSON.stringify({ phase: "send", assemblyIds: [] }),
  ) =>
    Effect.promise(() =>
      fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${execution.barrierToken}`,
          "content-type": "application/json",
        },
        body,
      }),
    );
  const prepare = (assemblyId: string) =>
    persistContextEvidence(runId, snapshot.snapshotId, {
      ...rejectedTurnEvidence(snapshot.personaVersionRefs),
      status: "prepared",
      assemblyId,
    });
  return { config, execution, permit, prepare, read: readContextEvidence(runId) };
});

const acknowledge = (config: McpProviderSessionConfig, deliveryId: string | undefined) =>
  postContext(config, EXECUTION_CONTEXT_ACK_PATH, JSON.stringify({ deliveryId }));

it.live("requires an active acknowledged delivery for every outbound permit", () =>
  Effect.gen(function* () {
    const { config, execution, permit } = yield* setup();
    expect(
      (yield* permit(new URL(EXECUTION_BOOTSTRAP_PATH, execution.barrierEndpoint))).status,
    ).toBe(204);
    expect((yield* permit()).status).toBe(403);
    const deliveryId = yield* execution.armContext!("frozen prefix", "active-assembly");
    expect((yield* permit()).status).toBe(403);
    const response = yield* postContext(config, EXECUTION_CONTEXT_PATH);
    expect(response.status).toBe(200);
    expect(yield* Effect.promise(() => response.json())).toEqual({
      deliveryId,
      stablePrefix: "frozen prefix",
    });
    const ack = () => acknowledge(config, deliveryId);
    expect((yield* ack()).status).toBe(204);
    expect((yield* permit()).status).toBe(204);
    yield* execution.finishContext!(deliveryId!);
    expect((yield* postContext(config, EXECUTION_CONTEXT_PATH)).status).toBe(403);
    expect((yield* ack()).status).toBe(403);
    expect((yield* permit()).status).toBe(403);
  }).pipe(Effect.provide(layer)),
);

it.live("serializes a permit behind an uncommitted project revocation", () =>
  Effect.gen(function* () {
    const atDecision = yield* Deferred.make<void>();
    const revokedInTransaction = yield* Deferred.make<void>();
    const commit = yield* Deferred.make<void>();
    const { config, execution, permit, prepare, read } = yield* setup(
      Deferred.succeed(atDecision, undefined).pipe(Effect.asVoid),
    );
    yield* prepare("active-assembly");
    const deliveryId = yield* execution.armContext!("frozen prefix", "active-assembly");
    expect((yield* acknowledge(config, deliveryId)).status).toBe(204);
    const handlers = new Map(yield* CommandHandlers);
    const revoke = handlers.get(RevokeBotProjectCommand)!;
    handlers.set(RevokeBotProjectCommand, (envelope) =>
      revoke(envelope).pipe(
        Effect.tap(() =>
          Deferred.succeed(revokedInTransaction, undefined).pipe(
            Effect.andThen(Deferred.await(commit)),
          ),
        ),
      ),
    );
    const revocation = yield* revokeProject("revoke-before-permit-decision").pipe(
      Effect.provideService(CommandHandlers, handlers),
      Effect.forkScoped,
    );
    yield* Deferred.await(revokedInTransaction).pipe(Effect.timeout("5 seconds"));
    const response = yield* permit().pipe(Effect.forkScoped);
    yield* Deferred.await(atDecision).pipe(Effect.timeout("5 seconds"));
    yield* Deferred.succeed(commit, undefined);
    expect((yield* Fiber.join(revocation)).outcome.kind).toBe("success");
    expect((yield* Fiber.join(response)).status).toBe(403);
    expect(yield* read).toMatchObject([{ assemblyId: "active-assembly", status: "prepared" }]);
  }).pipe(Effect.provide(layer)),
);

it.live("settles only named assemblies from the active Run delivery", () =>
  Effect.gen(function* () {
    const { config, execution, permit, prepare, read } = yield* setup();
    yield* prepare("turn-assembly");
    yield* prepare("held-steer");
    const otherAssemblyId = uuidV4Unsafe();
    yield* prepare(otherAssemblyId);
    const deliveryId = (yield* execution.armContext!("frozen prefix", "turn-assembly"))!;
    expect(yield* execution.registerSteerContext!(deliveryId, "held-steer")).toBe(true);
    expect((yield* acknowledge(config, deliveryId)).status).toBe(204);
    expect(
      (yield* permit(
        execution.barrierEndpoint,
        JSON.stringify({
          phase: "send",
          assemblyIds: [otherAssemblyId],
        }),
      )).status,
    ).toBe(204);
    yield* execution.finishContext!(deliveryId);
    expect((yield* read).map(({ status }) => status)).toEqual([
      "submitted",
      "prepared",
      "prepared",
    ]);
    yield* execution.finishSteerContext!(deliveryId, "held-steer");
    expect((yield* read).map(({ status }) => status)).toEqual(["submitted", "unknown", "prepared"]);
  }).pipe(Effect.provide(layer)),
);

it.live("rejects invalid permit bodies before settling an acknowledged delivery", () =>
  Effect.gen(function* () {
    const { config, execution, permit, prepare, read } = yield* setup();
    yield* prepare("turn-assembly");
    const deliveryId = yield* execution.armContext!("frozen prefix", "turn-assembly");
    expect((yield* acknowledge(config, deliveryId)).status).toBe(204);
    const id = uuidV4Unsafe();
    for (const body of [
      "{",
      JSON.stringify({ phase: "authorize", assemblyIds: [id] }),
      JSON.stringify({ phase: "send", assemblyIds: ["invalid"] }),
      JSON.stringify({ phase: "send", assemblyIds: Array.from({ length: 1025 }, () => id) }),
      `{"phase":"authorize"}${" ".repeat(65_536)}`,
    ]) {
      expect((yield* permit(execution.barrierEndpoint, body)).status).toBe(403);
    }
    expect(yield* read).toMatchObject([{ status: "prepared" }]);
  }).pipe(Effect.provide(layer)),
);

it.live(
  "checks native filesystem access on every call and denies a read-only shell reservation",
  () =>
    Effect.gen(function* () {
      const { config, execution, permit } = yield* setup();
      const deliveryId = yield* execution.armContext!("prefix", "project-access");
      yield* postContext(config, EXECUTION_CONTEXT_PATH);
      yield* acknowledge(config, deliveryId);
      const check = (tool: string) =>
        permit(undefined, JSON.stringify({ phase: "resource", action: "filesystem", tool }));
      expect((yield* check("read")).status).toBe(200);
      expect((yield* check("edit")).status).toBe(403);
      expect(
        (yield* permit(
          undefined,
          JSON.stringify({
            phase: "resource",
            action: "reserve",
            operationId: uuidV4Unsafe(),
            cwd: "/workspace",
          }),
        )).status,
      ).toBe(403);
      yield* grantProject("permit-upgrade", { access: "work", expectedVersion: 1 });
      expect((yield* check("edit")).status).toBe(200);
      expect((yield* check("write")).status).toBe(200);
      expect((yield* check("grep")).status).toBe(403);
      yield* grantProject("permit-downgrade", { access: "read", expectedVersion: 2 });
      expect((yield* check("edit")).status).toBe(403);
      yield* revokeProject("permit-revoke", { expectedVersion: 3 });
      expect((yield* check("read")).status).toBe(403);
    }).pipe(Effect.provide(layer)),
);
