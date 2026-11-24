import { BotId, Revision } from "@t3tools/contracts/exodus";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import { PersonaDocuments } from "./PersonaDocuments.ts";
import { blobRelativePath, botPersonaDirectory, PERSONA_DIRECTORY } from "./PersonaFiles.ts";
import { layer } from "./Persona.testkit.ts";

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
