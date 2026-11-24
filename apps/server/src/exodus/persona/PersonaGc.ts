import {
  Revision,
  type BotId,
  type PersonaDeleteRetention,
  type PersonaGcReport,
} from "@t3tools/contracts/exodus";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  hasCode,
  isUnsafePath,
  withinPersonaDirectories,
  withPinnedDirectory,
} from "./PersonaDirectories.ts";
import {
  PERSONA_TEMP_PREFIX,
  botPersonaDirectory,
  PersonaStorageError,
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

const skipUnavailableDirectory = (cause: unknown) => {
  if (hasCode(cause, "ENOENT") || isUnsafePath(cause)) return 0;
  throw cause;
};

const isPersonaStorageError = Schema.is(PersonaStorageError);

async function sweepDirectory(
  directory: string,
  prefix: string,
  referenced: ReadonlySet<string>,
): Promise<number> {
  let removed = 0;
  for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
    const target = `${directory}/${entry.name}`;
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      removed += await withPinnedDirectory(target, false, (pinned) =>
        sweepDirectory(pinned, `${relative}/`, referenced),
      ).catch(skipUnavailableDirectory);
    } else if (entry.name.startsWith(PERSONA_TEMP_PREFIX) || !referenced.has(relative)) {
      try {
        await NodeFSP.unlink(target);
        removed += 1;
      } catch (cause) {
        if (!hasCode(cause, "ENOENT") && !hasCode(cause, "EISDIR")) {
          throw new PersonaStorageError({ operation: "remove", cause });
        }
      }
    }
  }
  return removed;
}

export const sweepUnreferencedFiles = Effect.fn("PersonaGc.sweepUnreferencedFiles")(function* (
  files: PersonaFileContext,
  botId?: BotId,
): Effect.fn.Return<PersonaGcReport, PersonaStorageError | SqlError, SqlClient.SqlClient> {
  const referenced = new Set(yield* listRelativePaths());
  const platform = yield* HostProcess.Platform;
  const botDirectory = botId === undefined ? undefined : botPersonaDirectory(botId);
  const removed = yield* Effect.tryPromise({
    try: () =>
      withinPersonaDirectories(files, platform, botDirectory?.split("/") ?? [], false, (pinned) =>
        sweepDirectory(pinned, botDirectory === undefined ? "" : `${botDirectory}/`, referenced),
      ).catch(skipUnavailableDirectory),
    catch: (cause) =>
      isPersonaStorageError(cause) ? cause : new PersonaStorageError({ operation: "list", cause }),
  }).pipe(Effect.uninterruptible);
  return { removed };
});
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Sweep through pinned directory descriptors.
import * as NodeFSP from "node:fs/promises";
