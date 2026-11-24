import {
  Revision,
  type BotId,
  type PersonaDeleteRetention,
  type PersonaGcReport,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  PERSONA_TEMP_PREFIX,
  botPersonaDirectory,
  PersonaStorageError,
  isInsideRoot,
  type PersonaFileContext,
} from "./PersonaFiles.ts";
import { listBotRevisions, listRelativePaths, snapshotPersonaRefs } from "./PersonaStore.ts";

const referencedRevisions = (values: ReadonlyArray<number | null>) => {
  const unique = new Set<number>();
  for (const value of values) {
    if (value !== null) unique.add(value);
  }
  return [...unique].map((revision) => Revision.make(revision));
};

const retainedBotRevisions = Effect.fn("PersonaGc.retainedBotRevisions")(function* (botId: BotId) {
  const refs = yield* snapshotPersonaRefs(botId);
  return {
    agreement: referencedRevisions(refs.map((row) => row.agreement)),
    habits: referencedRevisions(refs.map((row) => row.habits)),
  };
});

const deleteUnretained = Effect.fn("PersonaGc.deleteUnretained")(function* (
  botId: BotId,
  documentKind: "self_agreement" | "self_habits",
  retained: ReadonlyArray<Revision>,
) {
  const sql = yield* SqlClient.SqlClient;
  if (retained.length === 0) {
    yield* sql`
      DELETE FROM exodus_persona_versions
      WHERE owner_kind = 'bot' AND owner_id = ${botId} AND document_kind = ${documentKind}
    `;
    return;
  }
  yield* sql`
    DELETE FROM exodus_persona_versions
    WHERE owner_kind = 'bot' AND owner_id = ${botId} AND document_kind = ${documentKind}
      AND revision NOT IN ${sql.in(retained)}
  `;
});

const refreshPointer = Effect.fn("PersonaGc.refreshPointer")(function* (
  botId: BotId,
  documentKind: "self_agreement" | "self_habits",
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const remaining = yield* listBotRevisions(botId, documentKind);
  if (remaining.length === 0) {
    yield* sql`
      DELETE FROM exodus_persona_pointers
      WHERE owner_kind = 'bot' AND owner_id = ${botId} AND document_kind = ${documentKind}
    `;
    return;
  }
  const current = remaining.reduce((max, revision) => (revision > max ? revision : max));
  yield* sql`
    UPDATE exodus_persona_pointers
    SET current_revision = ${current}, updated_at = ${now}
    WHERE owner_kind = 'bot' AND owner_id = ${botId} AND document_kind = ${documentKind}
  `;
});

export const deleteBotPersonaRows = Effect.fn("PersonaGc.deleteBotPersonaRows")(function* (
  botId: BotId,
  now: string,
) {
  const retained = yield* retainedBotRevisions(botId);
  yield* sqlClearPointers(botId);
  yield* deleteUnretained(botId, "self_agreement", retained.agreement);
  yield* deleteUnretained(botId, "self_habits", retained.habits);
  yield* refreshPointer(botId, "self_agreement", now);
  yield* refreshPointer(botId, "self_habits", now);
  const remainingAgreement = yield* listBotRevisions(botId, "self_agreement");
  const remainingHabits = yield* listBotRevisions(botId, "self_habits");
  const retention: PersonaDeleteRetention = {
    kind: remainingAgreement.length === 0 && remainingHabits.length === 0 ? "deleted" : "retained",
    botId,
    retainedAgreementRevisions: remainingAgreement,
    retainedHabitsRevisions: remainingHabits,
  };
  return retention;
});

const sqlClearPointers = Effect.fn("PersonaGc.clearPointers")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_persona_pointers SET current_revision = NULL
    WHERE owner_kind = 'bot' AND owner_id = ${botId}
  `;
});

type CollectedFile = { readonly absolute: string; readonly relative: string };

const collectFiles = Effect.fn("PersonaGc.collectFiles")(function* (
  files: PersonaFileContext,
  directory: string,
  acc: Array<CollectedFile>,
): Effect.fn.Return<Array<CollectedFile>, PlatformError.PlatformError> {
  const { fs, path, root } = files;
  const realDirectory = yield* fs.realPath(directory).pipe(
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound" ? Effect.undefined : Effect.fail(error),
    }),
  );
  if (realDirectory !== directory) return acc;
  const names = yield* fs.readDirectory(directory).pipe(
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.fail(error),
    }),
  );
  for (const name of names) {
    const absolute = path.join(directory, name);
    if (!isInsideRoot(path, absolute, root)) continue;
    const info = yield* fs.stat(absolute);
    if (info.type === "Directory") {
      const real = yield* fs.realPath(absolute).pipe(
        Effect.catchTags({
          PlatformError: (error) =>
            error.reason._tag === "NotFound" ? Effect.undefined : Effect.fail(error),
        }),
      );
      if (real !== absolute) continue;
      yield* collectFiles(files, absolute, acc);
      continue;
    }
    acc.push({ absolute, relative: toPosix(path.relative(root, absolute)) });
  }
  return acc;
});

const toPosix = (relative: string) => relative.split("\\").join("/");

export const sweepUnreferencedFiles = Effect.fn("PersonaGc.sweepUnreferencedFiles")(function* (
  files: PersonaFileContext,
  botId?: BotId,
): Effect.fn.Return<PersonaGcReport, PersonaStorageError | SqlError, SqlClient.SqlClient> {
  const referenced = new Set(yield* listRelativePaths());
  const directory =
    botId === undefined ? files.root : files.path.join(files.root, botPersonaDirectory(botId));
  const found = yield* collectFiles(files, directory, []).pipe(
    Effect.catchTags({
      PlatformError: (cause) => new PersonaStorageError({ operation: "list", cause }),
    }),
  );
  let removed = 0;
  for (const entry of found) {
    const name = files.path.basename(entry.absolute);
    const orphan = name.startsWith(PERSONA_TEMP_PREFIX) || !referenced.has(entry.relative);
    if (!orphan) continue;
    yield* removeFile(files.fs, entry.absolute).pipe(Effect.uninterruptible);
    removed += 1;
  }
  return { removed };
});

const removeFile = (fs: FileSystem.FileSystem, absolute: string) =>
  fs.remove(absolute).pipe(
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound"
          ? Effect.void
          : new PersonaStorageError({ operation: "remove", cause: error }),
    }),
  );
