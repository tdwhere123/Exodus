// @effect-diagnostics nodeBuiltinImport:off - suite registration needs artifact availability synchronously.
import { expect, it } from "@effect/vitest";
import { ChatAttachmentId } from "@exodus/contracts/content";
import { MessageId } from "@exodus/contracts/protocol/identity";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as NodeFS from "node:fs";

import { revokeProject } from "../../access/session/Authorization.testkit.ts";
import { readContextEvidence } from "../../../src/execution/context/contextEvidence.ts";
import { startLocalCodexEndpoint } from "../model/localModelEndpoint.ts";
import { fixture, launch, layer } from "./piGuardedSession.testkit.ts";
import { requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live.each(["token rejected", "grant revoked"] as const)(
  "keeps Anthropic evidence unknown when federation fails with %s",
  (failure) =>
    Effect.gen(function* () {
      const decision = yield* Deferred.make<readonly string[] | undefined>();
      const allowDecision = yield* Deferred.make<void>();
      const arrived = Promise.withResolvers<void>();
      const reply = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(reply.resolve));
      const pi = yield* fixture(
        [
          {
            path: "/v1/oauth/token",
            status: 401,
            message: "Rejected fixture identity",
            beforeReply: () => {
              arrived.resolve();
              return reply.promise;
            },
          },
        ],
        {
          anthropicFederation: true,
          beforePermitDecision: (ids) =>
            Deferred.succeed(decision, ids).pipe(Effect.andThen(Deferred.await(allowDecision))),
        },
      );
      const session = yield* launch(pi);
      yield* session.start("Protected Anthropic question");
      const requestedIds = yield* Deferred.await(decision).pipe(Effect.timeout("10 seconds"));
      const read = readContextEvidence(session.runId);
      const [assembly] = yield* read;
      expect(assembly).toMatchObject({ assemblyId: expect.any(String), status: "prepared" });

      if (failure === "grant revoked") yield* revokeProject("revoke-before-token-exchange");
      yield* Deferred.succeed(allowDecision, undefined);
      if (failure === "token rejected") {
        yield* Effect.promise(() => arrived.promise).pipe(Effect.timeout("10 seconds"));
        expect(pi.http.permits).toEqual([204]);
        expect(yield* read).toEqual([assembly]);
        reply.resolve();
      }
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
      expect(requestedIds).toBeUndefined();
      expect(pi.http.permits).toEqual([failure === "grant revoked" ? 403 : 204]);
      expect(pi.harness.endpoint.requests.map(({ method, url }) => [method, url])).toEqual(
        failure === "grant revoked" ? [] : [["POST", "/v1/oauth/token"]],
      );
      expect(yield* read).toEqual([{ ...assembly, status: "unknown" }]);
    }).pipe(Effect.provide(layer)),
);

it.live("settles Anthropic evidence when federation is followed by inference", () =>
  Effect.gen(function* () {
    const localCredential = "loopback-fixture";
    const permitIds: Array<readonly string[] | undefined> = [];
    const pi = yield* fixture(
      [
        {
          path: "/v1/oauth/token",
          json: { access_token: localCredential, expires_in: 3600 },
        },
        { path: "/v1/messages?beta=true", status: 400, message: "Captured Anthropic inference" },
      ],
      {
        anthropicFederation: true,
        beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)),
      },
    );
    const session = yield* launch(pi);
    yield* session.start("Protected Anthropic question");
    expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
    expect(pi.http.permits).toEqual([204, 204]);
    expect(permitIds).toEqual([undefined, []]);
    expect(pi.harness.endpoint.requests).toMatchObject([
      { method: "POST", url: "/v1/oauth/token" },
      {
        method: "POST",
        url: "/v1/messages?beta=true",
        headers: { authorization: `Bearer ${localCredential}` },
      },
    ]);
    expect(yield* readContextEvidence(session.runId)).toMatchObject([{ status: "submitted" }]);
  }).pipe(Effect.provide(layer)),
);

it.live.each(["active", "revoked"] as const)(
  "checks live permission again before an Anthropic thread fallback with the grant %s",
  (grant) =>
    Effect.gen(function* () {
      const threadArrived = Promise.withResolvers<void>();
      const rejectThread = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(rejectThread.resolve));
      const permitIds: Array<readonly string[] | undefined> = [];
      const pi = yield* fixture(
        [
          {
            path: "/v1/oauth/token",
            json: { access_token: "loopback-fixture", expires_in: 3600 },
          },
          {
            path: "/v1/messages?beta=true",
            status: 400,
            message: "thread: Unsupported request",
            beforeReply: () => {
              threadArrived.resolve();
              return grant === "revoked" ? rejectThread.promise : Promise.resolve();
            },
          },
          { path: "/v1/messages?beta=true", status: 400, message: "Captured full inference" },
        ],
        {
          anthropicFederation: true,
          anthropicThreads: true,
          beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)),
        },
      );
      const session = yield* launch(pi);
      yield* session.start("Protected Anthropic question");
      if (grant === "revoked") {
        yield* Effect.promise(() => threadArrived.promise).pipe(Effect.timeout("10 seconds"));
        yield* revokeProject("revoke-before-anthropic-thread-fallback");
        rejectThread.resolve();
      }
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
      expect(pi.http.permits.slice(0, 2)).toEqual([204, 204]);
      expect(permitIds).toEqual([undefined, ...pi.http.permits.slice(1).map(() => [])]);
      const [token, thread, fallback] = pi.harness.endpoint.requests;
      expect(token?.url).toBe("/v1/oauth/token");
      expect(thread).toMatchObject({
        method: "POST",
        url: "/v1/messages?beta=true",
        body: { thread: { type: "create" } },
      });
      if (grant === "revoked") {
        const deniedPermits = pi.http.permits.slice(2);
        expect(deniedPermits.length).toBeGreaterThan(0);
        expect(deniedPermits.every((status) => status === 403)).toBe(true);
        expect(pi.harness.endpoint.requests).toHaveLength(2);
      } else {
        expect(pi.http.permits).toEqual([204, 204, 204]);
        expect(fallback).toMatchObject({ method: "POST", url: "/v1/messages?beta=true" });
        expect(fallback?.body).not.toHaveProperty("thread");
      }
    }).pipe(Effect.provide(layer)),
);

it.live(
  "settles Azure OpenAI-completions evidence when Pi resolves the configured Azure endpoint",
  () =>
    Effect.gen(function* () {
      const permitIds: Array<readonly string[] | undefined> = [];
      const pi = yield* fixture(
        [{ path: "/openai/v1/chat/completions", chunks: [{ text: "Azure answer" }] }],
        {
          azureEndpoint: true,
          beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)),
        },
      );
      const session = yield* launch(pi);
      yield* session.start("Protected Azure question");
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "completed" });
      expect(pi.http.permits).toEqual([204]);
      expect(permitIds).toEqual([[]]);
      expect(pi.harness.endpoint.requests).toMatchObject([
        { method: "POST", url: "/openai/v1/chat/completions" },
      ]);
      expect(yield* readContextEvidence(session.runId)).toMatchObject([{ status: "submitted" }]);
    }).pipe(Effect.provide(layer)),
);

it.live.each([
  {
    label: "Vertex mode",
    googleEndpoint: { baseUrlPath: "/v1", vertexAi: true },
    expectedPath: "/v1/publishers/google/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
  },
  {
    label: "a double-slash base path",
    googleEndpoint: { baseUrlPath: "//v1beta" },
    expectedPath: "//v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
  },
  {
    label: "a query-bearing base URL",
    googleEndpoint: { baseUrlPath: "/v1?tenant=a" },
    expectedPath:
      "/v1?tenant=a%2Fmodels%2Fgemini-2.5-flash%3AstreamGenerateContent%3Falt%3Dsse&alt=sse",
  },
] as const)(
  "settles Google Generative AI evidence through the pinned stream with $label",
  ({ googleEndpoint, expectedPath }) =>
    Effect.gen(function* () {
      const permitIds: Array<readonly string[] | undefined> = [];
      const pi = yield* fixture(
        [{ path: expectedPath, status: 400, message: "Captured Google inference" }],
        {
          googleEndpoint,
          beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)),
        },
      );
      const session = yield* launch(pi);
      yield* session.start("Protected Google question");
      expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
      expect(pi.http.permits).toEqual([204]);
      expect(permitIds).toEqual([[]]);
      expect(pi.harness.endpoint.requests).toMatchObject([{ method: "POST", url: expectedPath }]);
      expect(yield* readContextEvidence(session.runId)).toMatchObject([{ status: "submitted" }]);
    }).pipe(Effect.provide(layer)),
);

const prepareBlockedImage = Effect.fn("PiModelEvidenceFixture.prepareBlockedImage")(function* ({
  harness,
}: Effect.Success<ReturnType<typeof fixture>>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.writeFileString(
    path.join(harness.agentDir, "settings.json"),
    JSON.stringify({ images: { blockImages: true, autoResize: false } }),
  );
  const data = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const attachment = {
    id: ChatAttachmentId.make("steer-image"),
    type: "image",
    name: "steer.png",
    mimeType: "image/png",
    sizeBytes: data.length,
  } as const;
  yield* fs.writeFile(harness.resolveAttachmentPath(attachment)!, data);
  return attachment;
});

const runningTurnId = Effect.fn("PiModelEvidenceFixture.runningTurnId")(function* ({
  runtime,
}: Effect.Success<ReturnType<typeof launch>>) {
  const active = (yield* runtime.events.pipe(
    Stream.filter((event) => event.type === "turn.admitted"),
    Stream.take(1),
    Stream.runCollect,
    Effect.timeout("5 seconds"),
  ))[0];
  if (active?.type !== "turn.admitted") return yield* Effect.die("Expected an admitted turn");
  return active.providerTurnId;
});

it.live("submits image-bearing steer evidence when Pi replaces blocked images", () =>
  Effect.gen(function* () {
    const arrival = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    yield* Effect.addFinalizer(() => Effect.sync(release.resolve));
    const permitIds: Array<readonly string[] | undefined> = [];
    const pi = yield* fixture(
      [
        {
          chunks: [{ text: "First answer" }],
          beforeReply: () => {
            arrival.resolve();
            return release.promise;
          },
        },
        { chunks: [{ text: "Steer answer" }], promptTokens: 17 },
      ],
      { beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)) },
    );
    const attachment = yield* prepareBlockedImage(pi);
    const session = yield* launch(pi);
    yield* session.start("Start the protected turn");
    yield* Effect.promise(() => arrival.promise).pipe(Effect.timeout("10 seconds"));
    yield* session.steer(yield* runningTurnId(session), {
      messageId: MessageId.make("steer-with-blocked-image"),
      text: "Keep the text with the blocked image",
      attachments: [attachment],
      createdBy: "user",
      creationSource: "web",
    });
    const read = readContextEvidence(session.runId);
    const steer = (yield* read).at(-1)!;
    expect(steer.status).toBe("prepared");
    release.resolve();
    expect(yield* session.settle.pipe(Effect.timeout("15 seconds"))).toMatchObject({
      type: "turn.settled",
      origin: "native",
      outcome: "completed",
      assistantText: "Steer answer",
      tokenUsage: { inputTokens: 27, outputTokens: 10 },
    });
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    expect(session.runtime.providerSession.status).toBe("ready");
    const payload = JSON.stringify(pi.harness.endpoint.requests.at(-1)?.body);
    expect(payload).toContain("Keep the text with the blocked image");
    expect(payload).toContain("Image reading is disabled.");
    expect(payload).not.toContain("image_url");
    expect(permitIds).toEqual([[], [steer.assemblyId]]);
    expect((yield* read).at(-1)).toMatchObject({
      assemblyId: steer.assemblyId,
      status: "submitted",
    });
  }).pipe(Effect.provide(layer)),
);

it.live("settles Codex evidence on the request frame after the WebSocket handshake", () =>
  Effect.gen(function* () {
    const codex = yield* Effect.acquireDisposable(Effect.promise(startLocalCodexEndpoint));
    const permitIds: Array<readonly string[] | undefined> = [];
    const pi = yield* fixture([], {
      codexBaseUrl: codex.baseUrl,
      beforePermitDecision: (ids) => Effect.sync(() => void permitIds.push(ids)),
    });
    const session = yield* launch(pi);
    yield* session.start("Protected Codex question");
    yield* Effect.promise(() => codex.upgrade).pipe(Effect.timeout("10 seconds"));
    expect(permitIds).toEqual([undefined]);
    const read = readContextEvidence(session.runId);
    expect(yield* read).toMatchObject([{ status: "prepared" }]);
    codex.releaseHandshake();
    expect(yield* session.settle).toMatchObject({ type: "turn.settled", outcome: "failed" });
    expect(codex.responseCreates).toBeGreaterThan(0);
    expect(permitIds[1]).toEqual([]);
    expect(yield* read).toMatchObject([{ status: "submitted" }]);
  }).pipe(Effect.provide(layer)),
);
