// @effect-diagnostics nodeBuiltinImport:off - suite registration needs artifact availability synchronously.
import { expect, it } from "@effect/vitest";
import { ChatAttachmentId, MessageId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as NodeFS from "node:fs";

import { readContextEvidence } from "../context/contextEvidence.ts";
import { startLocalCodexEndpoint } from "./localModelEndpoint.ts";
import { fixture, launch, layer } from "./piGuardedSession.testkit.ts";
import { requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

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
    Stream.filter(
      (event) => event.type === "provider_turn.updated" && event.providerTurn.status === "running",
    ),
    Stream.take(1),
    Stream.runCollect,
    Effect.timeout("5 seconds"),
  ))[0];
  if (active?.type !== "provider_turn.updated") return yield* Effect.die("Expected a running turn");
  return active.providerTurn.id;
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
        { chunks: [{ text: "Steer answer" }] },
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
    expect(yield* session.settle).toMatchObject({ status: "completed" });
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
    expect(yield* session.settle).toMatchObject({ status: "failed" });
    expect(codex.responseCreates).toBeGreaterThan(0);
    expect(permitIds[1]).toEqual([]);
    expect(yield* read).toMatchObject([{ status: "submitted" }]);
  }).pipe(Effect.provide(layer)),
);
