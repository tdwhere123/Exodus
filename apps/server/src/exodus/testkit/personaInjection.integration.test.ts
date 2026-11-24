// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the pinned Pi artifact.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  PUBLIC_BASELINE_CONTENT,
  type PersonaDocumentWriteResult,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import { ExodusTurnPrepareError } from "../context/turnContext.ts";
import {
  grantProject,
  otherBotId,
  otherCaller,
  seedOtherBot,
  seedWorker,
  workerCaller,
} from "../authorization/Authorization.testkit.ts";
import { PERSONA_DIRECTORY, blobRelativePath } from "../persona/PersonaFiles.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { fixture, launch } from "./piGuardedSession.testkit.ts";
import { piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const layer = Layer.merge(piTestServices, personaRuntimeLayer);
const aboutMe = "USER_ABOUT_ME_MARKER_f4c1";
const isPrepareError = Schema.is(ExodusTurnPrepareError);

const committed = (result: PersonaDocumentWriteResult) => {
  expect(result.kind).toBe("committed");
  if (result.kind !== "committed") throw new Error("expected commit");
  return result.document;
};

const payloadText = (body: unknown) => JSON.stringify(body ?? {});

it.live("blocks a Pi turn with no model request after a persona blob is edited on disk", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([]);
    const documents = yield* PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const written = committed(
      yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe }),
    );
    const session = yield* launch(pi);
    yield* fs.writeFileString(
      path.join(
        stateDir,
        PERSONA_DIRECTORY,
        blobRelativePath({ kind: "user" }, "about_me", written.digest!),
      ),
      "tampered about_me body",
    );
    const error = yield* Effect.flip(session.start("Continue from the stored persona."));
    expect(isPrepareError(error)).toBe(true);
    if (isPrepareError(error)) expect(error.reason).toBe("persona_load_fault");
    expect(pi.harness.endpoint.requests).toHaveLength(0);
  }).pipe(Effect.provide(layer)),
);

it.live("sends no persona documents on a worker Pi turn", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([{ chunks: [{ text: "Worker done" }] }]);
    const documents = yield* PersonaDocuments;
    committed(yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe }));
    yield* seedWorker();
    const session = yield* launch(pi, { caller: workerCaller });
    yield* session.start("Complete the worker brief.");
    expect(yield* session.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(1);
    const text = payloadText(pi.harness.endpoint.requests[0]?.body);
    expect(text).not.toContain(PUBLIC_BASELINE_CONTENT);
    expect(text).not.toContain(aboutMe);
    expect(text).not.toContain("## public_baseline");
    expect(text).not.toContain("## about_me");
    expect(text).not.toContain("## self_agreement");
    expect(text).not.toContain("## self_habits");
    expect(text).toContain("## identity_and_scene");
    expect(text).toContain("## capabilities");
  }).pipe(Effect.provide(layer)),
);

it.live("delivers the same about_me text to two bots' next Pi turns", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([
      { chunks: [{ text: "Main seen" }] },
      { chunks: [{ text: "Other seen" }] },
    ]);
    const documents = yield* PersonaDocuments;
    committed(yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe }));
    yield* seedOtherBot();
    yield* grantProject("grant-other-about-me", { botId: otherBotId });
    const main = yield* launch(pi);
    yield* main.start("Read the current about me.");
    expect(yield* main.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    const other = yield* launch(pi, { caller: otherCaller });
    yield* other.start("Read the current about me.");
    expect(yield* other.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    for (const request of pi.harness.endpoint.requests) {
      expect(payloadText(request.body)).toContain(aboutMe);
    }
  }).pipe(Effect.provide(layer)),
);
