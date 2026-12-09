import { BotId, Revision } from "@exodus/contracts/protocol/identity";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import {
  initializedLayer,
  PersonaDocuments,
} from "../../../../src/bot/persona/storage/PersonaDocuments.ts";
import {
  blobRelativePath,
  botPersonaDirectory,
  PERSONA_DIRECTORY,
  PERSONA_TEMP_PREFIX,
} from "../../../../src/bot/persona/storage/PersonaFiles.ts";
import { layer } from "./Persona.testkit.ts";

it.effect("recovers interrupted publications at startup and keeps committed history", () =>
  Effect.gen(function* () {
    const documents = yield* PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    yield* documents.editAboutMe({ expectedRevision: null, content: "retained" });
    const dir = path.join(stateDir, PERSONA_DIRECTORY, "user", "about_me");
    const temp = path.join(dir, PERSONA_TEMP_PREFIX + "crash");
    const orphan = path.join(dir, "0".repeat(64));
    yield* fs.writeFileString(temp, "unfinished");
    yield* fs.writeFileString(orphan, "unreferenced");
    const restarted = yield* PersonaDocuments.pipe(Effect.provide(Layer.fresh(initializedLayer)));
    expect(yield* fs.exists(temp)).toBe(false);
    expect(yield* fs.exists(orphan)).toBe(false);
    expect(yield* restarted.readRevision({ kind: "about_me" }, Revision.make(1))).toBe("retained");
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects an oversized on-disk blob during reads and content deduplication", () =>
  Effect.gen(function* () {
    const documents = yield* PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const input = { expectedRevision: null, content: "original persona" };
    const written = yield* documents.editAboutMe(input);
    if (written.kind !== "committed") return yield* Effect.die("Expected an initial persona.");
    const target = path.join(
      stateDir,
      PERSONA_DIRECTORY,
      blobRelativePath({ kind: "user" }, "about_me", written.document.digest!),
    );
    // This sparse file exceeds Node's whole-file read limit without allocating its contents.
    yield* fs.truncate(target, 2 ** 31);
    expect(yield* Effect.flip(documents.readDocument({ kind: "about_me" }))).toMatchObject({
      _tag: "PersonaIntegrityError",
      anomaly: "tampered",
    });
    expect(
      yield* Effect.flip(documents.editAboutMe({ ...input, expectedRevision: Revision.make(1) })),
    ).toMatchObject({
      _tag: "PersonaIntegrityError",
      anomaly: "tampered",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps global and per-Bot persona sweeps inside the pinned root", () =>
  Effect.gen(function* () {
    const documents = yield* PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const outside = yield* fs.makeTempDirectoryScoped();
    const outsideFile = path.join(outside, "external-file");
    yield* fs.writeFileString(outsideFile, "outside persona");
    const root = path.join(stateDir, PERSONA_DIRECTORY);
    const botId = BotId.make("external");
    const linkedBot = path.join(root, botPersonaDirectory(botId));
    yield* fs.makeDirectory(path.dirname(linkedBot), { recursive: true });
    yield* fs.symlink(outside, linkedBot);
    yield* documents.deleteBotPersona(botId);
    expect(yield* fs.readFileString(outsideFile)).toBe("outside persona");
    expect(yield* documents.gcUnreferencedFiles()).toEqual({ removed: 1 });
    expect(yield* fs.readFileString(outsideFile)).toBe("outside persona");
  }).pipe(Effect.provide(layer)),
);
