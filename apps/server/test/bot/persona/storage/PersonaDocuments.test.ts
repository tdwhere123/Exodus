import {
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import {
  PERSONA_DOCUMENT_MAX_BYTES,
  PUBLIC_BASELINE_CONTENT,
  PUBLIC_BASELINE_REVISION,
  type PersonaDocumentWriteResult,
} from "@exodus/contracts/bot";
import { ExecutionSnapshot } from "@exodus/contracts/execution";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import {
  SnapshotPersonaVersions,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../../src/execution/binding/executionSnapshots.ts";
import { personaMutations } from "../../../../src/bot/persona/service/PersonaMutations.ts";
import { personaReads } from "../../../../src/bot/persona/storage/PersonaReads.ts";
import {
  PERSONA_DIRECTORY,
  PERSONA_TEMP_PREFIX,
  blobRelativePath,
} from "../../../../src/bot/persona/storage/PersonaFiles.ts";
import { layer } from "./Persona.testkit.ts";
import * as PersonaDocuments from "../../../../src/bot/persona/storage/PersonaDocuments.ts";

const botA = BotId.make("bot-orchid");
const botB = BotId.make("bot-cedar");
const revision1 = Revision.make(1);
const revision2 = Revision.make(2);
const revision3 = Revision.make(3);
const baselineRevision = Revision.make(PUBLIC_BASELINE_REVISION);
const nextBaselineRevision = Revision.make(PUBLIC_BASELINE_REVISION + 1);
const decodeSnapshot = Schema.decodeUnknownEffect(ExecutionSnapshot);
const now = "2026-03-04T00:00:00.000Z";

const committed = (result: PersonaDocumentWriteResult) => {
  expect(result.kind).toBe("committed");
  if (result.kind !== "committed") throw new Error("expected commit");
  return result.document;
};

const insertBot = Effect.fn("PersonaDocumentsTest.insertBot")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, version, created_at, updated_at
    ) VALUES (${botId}, 'Orchid', 'green', 'active', 1, ${now}, ${now})
  `;
});

const insertBinding = Effect.fn("PersonaDocumentsTest.insertBinding")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const conversationId = ConversationId.make(`conversation:${botId}`);
  const bindingId = BindingId.make(`binding:${botId}`);
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, version, created_at, updated_at
    ) VALUES (${conversationId}, 'main', ${botId}, 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (
      ${bindingId}, ${conversationId}, ${botId}, 'bot_main', 1, '/workspace',
      ${`thread:${botId}`}, 'valid', 1, ${now}, ${now}
    )
  `;
  return { conversationId, bindingId, threadId: ThreadId.make(`thread:${botId}`) };
});

const insertSnapshot = Effect.fn("PersonaDocumentsTest.insertSnapshot")(function* (input: {
  readonly botId: BotId;
  readonly agreement: Revision | null;
  readonly habits: Revision | null;
}) {
  const documents = yield* PersonaDocuments.PersonaDocuments;
  const binding = yield* insertBinding(input.botId);
  const snapshot = yield* decodeSnapshot({
    snapshotId: `snapshot:${input.botId}`,
    bindingId: binding.bindingId,
    bindingGeneration: 1,
    conversationId: binding.conversationId,
    projectId: null,
    t3ThreadId: binding.threadId,
    workspaceIdentity: {
      cwd: "/workspace",
      cwdSource: "projectRoot",
      trackedRoots: [],
      extraRoots: [],
    },
    modelSelection: { instanceId: "pi-local", model: "local/model", effort: "off" },
    allowedToolIds: [],
    toolPolicyRevision: 1,
    allowedSkillIds: [],
    personaVersionRefs: {
      publicBaselineVersion: 99,
      aboutMeVersion: 99,
      selfAgreementVersion: 99,
      selfHabitsVersion: 99,
    },
    createdAt: now,
  }).pipe(Effect.orDie);
  expect(
    yield* freezeExecutionSnapshot(snapshot).pipe(
      Effect.provideService(SnapshotPersonaVersions, documents),
    ),
  ).toBe(true);
  expect(yield* readExecutionSnapshot({ snapshotId: snapshot.snapshotId })).toMatchObject({
    personaVersionRefs: {
      publicBaselineVersion: baselineRevision,
      aboutMeVersion: null,
      selfAgreementVersion: input.agreement,
      selfHabitsVersion: input.habits,
    },
  });
});

describe("persona documents", () => {
  it.effect(
    "seeds self_habits with a cognitive spark, keeps self_agreement empty, shares about_me across bots, and keeps the baseline read-only",
    () =>
      Effect.gen(function* () {
        const documents = yield* PersonaDocuments.PersonaDocuments;
        const baseline = yield* documents.readDocument({ kind: "public_baseline" });
        expect(baseline.content).toBe(PUBLIC_BASELINE_CONTENT);
        expect(baseline.revision).toBe(baselineRevision);
        expect(baseline.integrity).toBe("ok");
        expect(
          (yield* Effect.flip(
            documents.revert({
              selector: { kind: "public_baseline" },
              expectedRevision: baselineRevision,
            }),
          ))._tag,
        ).toBe("PersonaKindNotWritableError");
        expect(
          (yield* Effect.flip(
            documents.reset({
              selector: { kind: "public_baseline" },
              expectedRevision: baselineRevision,
            }),
          ))._tag,
        ).toBe("PersonaKindNotWritableError");

        const seeded = committed(
          yield* documents.seedInitialSelfHabits(botA, "A window opens both ways.", null),
        );
        expect(seeded.content).toBe("A window opens both ways.");
        expect(seeded.triggerSource).toBe("seed");
        const conflict = yield* documents.seedInitialSelfHabits(botA, "Other", null);
        expect(conflict.kind).toBe("conflict");
        if (conflict.kind === "conflict") {
          expect(conflict.latest.content).toBe("A window opens both ways.");
        }

        const aboutMe = committed(
          yield* documents.editAboutMe({
            expectedRevision: null,
            content: "I prefer terse answers.",
          }),
        );
        const first = yield* documents.readBotDocuments(botA);
        const second = yield* documents.readBotDocuments(botB);
        expect(first.aboutMe.content).toBe(aboutMe.content);
        expect(second.aboutMe.content).toBe(aboutMe.content);
        expect(first.selfAgreement.content).toBe("");
        expect(first.selfHabits.content).toBe("A window opens both ways.");
        expect(second.selfAgreement.content).toBe("");
        expect(second.selfHabits.content).toBe("");
      }).pipe(Effect.provide(layer)),
  );

  it.effect("commits one concurrent write and returns the latest content to the loser", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      committed(yield* documents.editAboutMe({ expectedRevision: null, content: "first" }));
      const [left, right] = yield* Effect.all(
        [
          documents.editAboutMe({ expectedRevision: revision1, content: "alpha" }),
          documents.editAboutMe({ expectedRevision: revision1, content: "beta" }),
        ],
        { concurrency: "unbounded" },
      );
      const kinds = [left.kind, right.kind].slice().sort();
      expect(kinds).toEqual(["committed", "conflict"]);
      expect((yield* documents.gcUnreferencedFiles()).removed).toBe(0);
      const winner = left.kind === "committed" ? left.document : committed(right);
      const loser = left.kind === "conflict" ? left : right;
      expect(loser.kind).toBe("conflict");
      if (loser.kind !== "conflict") return;
      expect(loser.latest.revision).toBe(winner.revision);
      expect(loser.latest.content).toBe(winner.content);
      expect(["alpha", "beta"]).toContain(winner.content);
      const current = yield* documents.readDocument({ kind: "about_me" });
      expect(current.content).toBe(winner.content);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("reuses one blob file when two revisions share a digest", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      committed(yield* documents.editAboutMe({ expectedRevision: null, content: "same" }));
      committed(yield* documents.editAboutMe({ expectedRevision: revision1, content: "same" }));
      const history = yield* documents.readHistory({ kind: "about_me" });
      expect(history.entries).toHaveLength(2);
      expect(history.entries[0]?.content).toBe("same");
      expect(history.entries[1]?.content).toBe("same");
      const names = yield* fs.readDirectory(
        path.join(stateDir, PERSONA_DIRECTORY, "user", "about_me"),
      );
      expect(names.filter((name) => !name.startsWith("."))).toHaveLength(1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("fails a read when the version file is edited or removed on disk", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const written = committed(
        yield* documents.editAboutMe({ expectedRevision: null, content: "trusted" }),
      );
      const file = path.join(
        stateDir,
        PERSONA_DIRECTORY,
        blobRelativePath({ kind: "user" }, "about_me", written.digest!),
      );
      yield* fs.writeFileString(file, "tampered");
      const tampered = yield* Effect.flip(documents.readDocument({ kind: "about_me" }));
      expect(tampered._tag).toBe("PersonaIntegrityError");
      if (tampered._tag === "PersonaIntegrityError") expect(tampered.anomaly).toBe("tampered");
      yield* fs.remove(file);
      const missing = yield* Effect.flip(documents.readDocument({ kind: "about_me" }));
      expect(missing._tag).toBe("PersonaIntegrityError");
      if (missing._tag === "PersonaIntegrityError") expect(missing.anomaly).toBe("missing");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("revert and reset append revisions without deleting history", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      committed(yield* documents.editAboutMe({ expectedRevision: null, content: "one" }));
      committed(yield* documents.editAboutMe({ expectedRevision: revision1, content: "two" }));
      const reverted = committed(
        yield* documents.revert({ selector: { kind: "about_me" }, expectedRevision: revision2 }),
      );
      expect(reverted.content).toBe("one");
      expect(reverted.revision).toBe(3);
      expect(reverted.triggerSource).toBe("user_revert");
      const reset = committed(
        yield* documents.reset({ selector: { kind: "about_me" }, expectedRevision: revision3 }),
      );
      expect(reset.content).toBe("");
      expect(reset.revision).toBe(4);
      expect(reset.triggerSource).toBe("user_reset");
      const history = yield* documents.readHistory({ kind: "about_me" });
      expect(
        history.entries.map((entry) => [entry.revision, entry.content, entry.triggerSource]),
      ).toEqual([
        [4, "", "user_reset"],
        [3, "one", "user_revert"],
        [2, "two", "user_edit"],
        [1, "one", "user_edit"],
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("gc removes orphan blobs and leftover temp files", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const written = committed(
        yield* documents.editAboutMe({ expectedRevision: null, content: "keep" }),
      );
      const root = path.join(stateDir, PERSONA_DIRECTORY);
      const orphan = path.join(root, "user", "about_me", "f".repeat(64));
      const temp = path.join(root, "user", "about_me", `${PERSONA_TEMP_PREFIX}crash`);
      yield* fs.makeDirectory(path.dirname(orphan), { recursive: true });
      yield* fs.writeFileString(orphan, "orphan");
      yield* fs.writeFileString(temp, "tmp");
      const report = yield* documents.gcUnreferencedFiles();
      expect(report.removed).toBeGreaterThanOrEqual(2);
      expect(yield* fs.exists(orphan)).toBe(false);
      expect(yield* fs.exists(temp)).toBe(false);
      expect(
        yield* fs.exists(
          path.join(root, blobRelativePath({ kind: "user" }, "about_me", written.digest!)),
        ),
      ).toBe(true);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("bot cleanup keeps versions referenced by an execution snapshot", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const sql = yield* SqlClient.SqlClient;
      yield* insertBot(botA);
      expect((yield* documents.readDocument({ kind: "public_baseline" })).revision).toBe(
        baselineRevision,
      );
      committed(yield* documents.seedInitialSelfHabits(botA, "A window opens both ways.", null));
      yield* insertSnapshot({ botId: botA, agreement: null, habits: revision1 });
      committed(
        yield* documents.updateSelfHabits({
          botId: botA,
          expectedRevision: revision1,
          change: "I tend to explore edge cases first.",
        }),
      );
      const retained = yield* documents.deleteBotPersona(botA);
      expect(retained.kind).toBe("retained");
      expect(retained.retainedHabitsRevisions).toEqual([revision1]);
      const pinned = yield* documents.readPinned(botA, {
        publicBaselineVersion: baselineRevision,
        aboutMeVersion: null,
        selfAgreementVersion: null,
        selfHabitsVersion: revision1,
      });
      expect(pinned.selfHabits.content).toBe("A window opens both ways.");
      yield* sql`DELETE FROM exodus_execution_snapshots`;
      const deleted = yield* documents.deleteBotPersona(botA);
      expect(deleted.kind).toBe("deleted");
      expect((yield* documents.readDocument({ kind: "self_habits", botId: botA })).content).toBe(
        "",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("rejects a body over the size cap", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const error = yield* Effect.flip(
        documents.editAboutMe({
          expectedRevision: null,
          content: "x".repeat(PERSONA_DOCUMENT_MAX_BYTES + 1),
        }),
      );
      expect(error._tag).toBe("PersonaDocumentTooLargeError");
    }).pipe(Effect.provide(layer)),
  );
});

it.effect(
  "advances an older baseline pointer to the declared release and retains both revisions",
  () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const files = { fs, path, root: path.join(stateDir, PERSONA_DIRECTORY) };
      const selector = { kind: "public_baseline" } as const;
      expect(yield* documents.readDocument(selector)).toMatchObject({
        revision: baselineRevision,
        content: PUBLIC_BASELINE_CONTENT,
      });
      yield* personaMutations(files, personaReads(files)).ensurePublicBaseline({
        revision: nextBaselineRevision,
        content: "The next product baseline",
      });
      expect(yield* documents.readDocument(selector)).toMatchObject({
        revision: nextBaselineRevision,
        content: "The next product baseline",
        previousRevision: baselineRevision,
      });
      expect(
        (yield* documents.readHistory(selector)).entries.map(({ revision }) => revision),
      ).toEqual([nextBaselineRevision, baselineRevision]);
    }).pipe(Effect.provide(layer)),
);

it.effect("refuses a symlinked descendant and leaves its target empty", () =>
  Effect.gen(function* () {
    const documents = yield* PersonaDocuments.PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const outside = yield* fs.makeTempDirectoryScoped();
    const root = path.join(stateDir, PERSONA_DIRECTORY);
    yield* fs.makeDirectory(root, { recursive: true });
    yield* fs.symlink(outside, path.join(root, "user"));
    const failure = yield* Effect.flip(
      documents.editAboutMe({
        expectedRevision: null,
        content: "Stay in the persona directory.",
      }),
    );
    expect(failure).toMatchObject({ _tag: "PersonaIntegrityError", anomaly: "escaped" });
    expect(yield* fs.readDirectory(outside)).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "classifies concurrent identical first writes as one commit and one revision conflict",
  () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const write = documents.editAboutMe({ expectedRevision: null, content: "Identical" });
      const results = yield* Effect.all([write, write], { concurrency: 2 });
      expect(results.map(({ kind }) => kind).sort()).toEqual(["committed", "conflict"]);
      expect(results.find(({ kind }) => kind === "conflict")).toMatchObject({
        expectedRevision: null,
        latest: { revision: revision1, content: "Identical" },
      });
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "preserves an in-flight persona write through a global sweep and another Bot's cleanup",
  () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const sql = yield* SqlClient.SqlClient;
      const published = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* insertBot(botA);
      yield* insertBot(botB);
      yield* documents.seedInitialSelfHabits(botB, "Delete this Bot's seed", null);
      const content = "Keep this seed";
      const write = yield* documents
        .withStagedBlobs(
          [{ selector: { kind: "self_habits", botId: botA }, content }],
          Effect.gen(function* () {
            yield* Deferred.succeed(published, undefined);
            yield* Deferred.await(release);
            return yield* sql.withTransaction(documents.seedInitialSelfHabits(botA, content, null));
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(published);
      expect(
        (yield* documents.readDocument({ kind: "self_habits", botId: botA })).revision,
      ).toBeNull();
      yield* sql`UPDATE exodus_bots SET name = 'Renamed' WHERE bot_id = ${botB}`;
      const gc = yield* Effect.forkScoped(documents.gcUnreferencedFiles());
      const deletion = yield* Effect.forkScoped(documents.deleteBotPersona(botB));
      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(write)).kind).toBe("committed");
      yield* Fiber.join(gc);
      expect((yield* Fiber.join(deletion)).kind).toBe("deleted");
      expect(yield* documents.readDocument({ kind: "self_habits", botId: botA })).toMatchObject({
        revision: revision1,
        content: "Keep this seed",
      });
    }).pipe(Effect.provide(layer)),
);

it.effect("pages metadata without loading blobs and reads a requested revision separately", () =>
  Effect.gen(function* () {
    const docs = yield* PersonaDocuments.PersonaDocuments;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const selector = { kind: "about_me" } as const;
    yield* docs.editAboutMe({ expectedRevision: null, content: "first" });
    const latest = committed(
      yield* docs.editAboutMe({ expectedRevision: revision1, content: "second" }),
    );
    yield* fs.remove(
      path.join(
        stateDir,
        PERSONA_DIRECTORY,
        blobRelativePath({ kind: "user" }, selector.kind, latest.digest!),
      ),
    );
    const page = yield* docs.readHistory(selector, { limit: 1, includeContent: false });
    expect(page.hasMore).toBe(true);
    expect(page.nextBeforeRevision).toBe(revision2);
    expect(page.entries[0]).not.toHaveProperty("content");
    const next = yield* docs.readHistory(selector, { limit: 1, beforeRevision: revision2 });
    expect(next).toMatchObject({
      hasMore: false,
      entries: [{ revision: revision1, content: "first" }],
    });
    expect(yield* docs.readRevision(selector, revision1)).toBe("first");
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects a malformed persisted digest before reading history content", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const docs = yield* PersonaDocuments.PersonaDocuments;
    yield* docs.editAboutMe({ expectedRevision: null, content: "valid" });
    yield* sql`PRAGMA ignore_check_constraints = ON`;
    yield* sql`DROP TRIGGER exodus_persona_versions_immutable`;
    yield* sql`UPDATE exodus_persona_versions SET digest = 'malformed' WHERE document_kind = 'about_me'`;
    expect(
      yield* Effect.flip(docs.readHistory({ kind: "about_me" }, { includeContent: false })),
    ).toMatchObject({ _tag: "PersonaIntegrityError", anomaly: "tampered" });
  }).pipe(Effect.provide(layer)),
);

it.effect("unlinks an unreferenced blob after its outer transaction rolls back", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const docs = yield* PersonaDocuments.PersonaDocuments;
    const selector = { kind: "about_me" } as const;
    const content = "will roll back";
    yield* Effect.flip(
      docs.withStagedBlobs(
        [{ selector, content }],
        sql.withTransaction(
          docs
            .editAboutMe({ expectedRevision: null, content })
            .pipe(Effect.andThen(Effect.fail("rollback"))),
        ),
      ),
    );
    expect((yield* docs.readDocument(selector)).revision).toBeNull();
    expect((yield* docs.gcUnreferencedFiles()).removed).toBe(0);
  }).pipe(Effect.provide(layer)),
);
