// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the pinned Pi artifact.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { Revision, type PersonaDocumentWriteResult } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { botId, roomCaller, seedRoomMember } from "../authorization/Authorization.testkit.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { fixture, launch } from "./piGuardedSession.testkit.ts";
import { piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const layer = Layer.merge(piTestServices, personaRuntimeLayer);
const firstAbout = "ABOUT_REV_ONE";
const secondAbout = "ABOUT_REV_TWO";
const habits = "SELF_HABITS_MARKER_c3e2";
const agentsMarker = "AGENTS_ONCE_MARKER_9d7e";

const committed = (result: PersonaDocumentWriteResult) => {
  expect(result.kind).toBe("committed");
  if (result.kind !== "committed") throw new Error("expected commit");
  return result.document;
};

const payloadText = (body: unknown) => JSON.stringify(body ?? {});

it.live("freezes each accepted run to the persona revision at admission", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([
      { chunks: [{ text: "Used first revision" }] },
      { chunks: [{ text: "Used second revision" }] },
    ]);
    const documents = yield* PersonaDocuments;
    committed(yield* documents.editAboutMe({ expectedRevision: null, content: firstAbout }));
    const first = yield* launch(pi, { ordinal: 1 });
    yield* first.start("Message accepted on the first revision");
    expect(yield* first.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    committed(
      yield* documents.editAboutMe({
        expectedRevision: Revision.make(1),
        content: secondAbout,
      }),
    );
    const second = yield* launch(pi, { ordinal: 2 });
    yield* second.start("Message accepted on the second revision");
    expect(yield* second.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    const firstText = payloadText(pi.harness.endpoint.requests[0]?.body);
    const secondText = payloadText(pi.harness.endpoint.requests[1]?.body);
    expect(firstText).toContain(firstAbout);
    expect(firstText).not.toContain(secondAbout);
    expect(secondText).toContain(secondAbout);
    expect(secondText).not.toContain(firstAbout);
  }).pipe(Effect.provide(layer)),
);

it.live("carries habits across segments and loads project agents once", () =>
  Effect.gen(function* () {
    const pi = yield* fixture(
      [{ chunks: [{ text: "Main segment" }] }, { chunks: [{ text: "Room segment" }] }],
      { contextFiles: true },
    );
    const documents = yield* PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.writeFileString(
      path.join(pi.harness.cwd, "AGENTS.md"),
      `# Project agents\n${agentsMarker}\n`,
    );
    committed(yield* documents.updateSelfHabits({ botId, expectedRevision: null, change: habits }));
    yield* seedRoomMember();
    const main = yield* launch(pi, { ordinal: 1 });
    yield* main.start("Remember the stored habit.");
    expect(yield* main.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    const room = yield* launch(pi, { caller: roomCaller, ordinal: 1 });
    yield* room.start("Continue with the same Bot identity.");
    expect(yield* room.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    for (const request of pi.harness.endpoint.requests) {
      const text = payloadText(request.body);
      expect(text).toContain(habits);
      expect(text.split(agentsMarker)).toHaveLength(2);
    }
  }).pipe(Effect.provide(layer)),
);
