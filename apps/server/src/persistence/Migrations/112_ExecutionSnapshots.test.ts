import { expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ExecutionSnapshot,
  ExecutionSnapshotId,
  Revision,
  SkillId,
} from "@t3tools/contracts/exodus";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../exodus/runtime/executionSnapshots.ts";
import { PersonaDocuments } from "../../exodus/persona/PersonaDocuments.ts";
import {
  listExecutionAdoptions,
  recordExecutionAdoption,
  recordProviderExecutionAdoption,
} from "../../exodus/runtime/executionAdoption.ts";
import { runMigrations } from "../Migrations.ts";

const timestamp = "2025-03-04T00:00:00.000Z";
const snapshot = Schema.decodeSync(ExecutionSnapshot)({
  snapshotId: "accepted",
  bindingId: "binding",
  bindingGeneration: 1,
  conversationId: "main",
  projectId: null,
  t3ThreadId: "thread",
  workspaceIdentity: {
    cwd: "/scratch",
    cwdSource: "worktreePath",
    trackedRoots: [],
    extraRoots: [],
  },
  modelSelection: { instanceId: "pi", model: "local/frozen", effort: "high" },
  allowedToolIds: ["read"],
  toolPolicyRevision: 1,
  allowedSkillIds: ["instructions"],
  personaVersionRefs: {
    publicBaselineVersion: null,
    aboutMeVersion: null,
    selfAgreementVersion: null,
    selfHabitsVersion: null,
  },
  createdAt: timestamp,
});

const sqlite = Layer.merge(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(PersonaDocuments)({
    resolveVersionRefs: () => Effect.succeed(snapshot.personaVersionRefs),
  }),
);
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations({ toMigrationInclusive: 111 });
  yield* sql`
    INSERT INTO exodus_bots
      (bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at)
    VALUES ('bot', 'Orchid', 'green', 'active', 1, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
    VALUES ('main', 'main', 'bot', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings
      (binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
       status, version, created_at, updated_at)
    VALUES ('binding', 'main', 'bot', 'bot_main', 1, '/scratch', 'thread',
      'valid', 1, ${timestamp}, ${timestamp})
  `;
  expect(yield* runMigrations({ toMigrationInclusive: 112 })).toEqual([
    [112, "ExecutionSnapshots"],
  ]);
  return sql;
});

it.effect(
  "upgrades a populated database and rolls back a freeze with its admission transaction",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const { snapshotId } = snapshot;
      const aborted = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            expect(yield* freezeExecutionSnapshot(snapshot)).toBe(true);
            expect(yield* readExecutionSnapshot({ snapshotId })).toEqual(snapshot);
            return yield* Effect.fail("aborted");
          }),
        )
        .pipe(Effect.flip);
      expect(aborted).toBe("aborted");
      expect(yield* readExecutionSnapshot({ snapshotId })).toBeUndefined();
      expect(yield* freezeExecutionSnapshot({ ...snapshot, bindingGeneration: 2 })).toBe(false);
      expect(yield* freezeExecutionSnapshot(snapshot)).toBe(true);
      expect(yield* readExecutionSnapshot({ snapshotId })).toEqual(snapshot);
      expect((yield* Effect.flip(freezeExecutionSnapshot(snapshot)))._tag).toBe("SqlError");
      expect(yield* runMigrations({ toMigrationInclusive: 112 })).toEqual([]);
    }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "records exactly the project-scoped adoption and fails missing or unexpected skills",
  () =>
    Effect.gen(function* () {
      yield* setup;
      const id = SkillId.make("local-skill");
      const expected = { id, name: "local", path: "/scratch/local.md" };
      const unexpected = { name: "unexpected", path: "/scratch/other.md" };
      const runId = RunId.make("resolved-adoption");
      const threadId = snapshot.t3ThreadId;
      yield* freezeExecutionSnapshot({
        ...snapshot,
        allowedSkillIds: [id, SkillId.make("other-project")],
      });
      yield* associateExecutionRun({ snapshotId: snapshot.snapshotId, threadId, runId });
      const observe = (
        skills: ReadonlyArray<{ name: string; path: string }>,
        toolPolicyRevision?: Revision,
      ) =>
        recordProviderExecutionAdoption({
          runId,
          workspaceIdentity: snapshot.workspaceIdentity,
          multiRootDegraded: false,
          skills: [expected],
          session: {
            instanceId: snapshot.modelSelection.instanceId,
            observeExecution: Effect.succeed({
              model: snapshot.modelSelection.model,
              effort: snapshot.modelSelection.effort,
              skills,
              ...(toolPolicyRevision === undefined ? {} : { toolPolicyRevision }),
            }),
          },
        });
      expect(yield* observe([expected])).toBe(true);
      expect(yield* observe([expected, unexpected])).toBe(false);
      expect(yield* observe([])).toBe(false);
      expect(yield* observe([expected], Revision.make(snapshot.toolPolicyRevision + 1))).toBe(
        false,
      );
      expect(yield* listExecutionAdoptions(runId)).toMatchObject([
        { toolPolicyRevision: null, skillIds: [id], discrepancies: ["tool_policy_unobserved"] },
        {
          unmappedSkills: [unexpected],
          skillIds: [id],
          discrepancies: ["tool_policy_unobserved", "skills_mismatch"],
        },
        { skillIds: [], discrepancies: ["tool_policy_unobserved", "skills_mismatch"] },
        { skillIds: [id], discrepancies: ["tool_policy_mismatch"] },
      ]);
    }).pipe(Effect.provide(sqlite)),
);

it.effect("preserves a run's frozen selection and keeps all adoption observations", () =>
  Effect.gen(function* () {
    yield* setup;
    const { snapshotId, t3ThreadId: threadId } = snapshot;
    const runId = RunId.make("run");
    const queued = {
      ...snapshot,
      snapshotId: ExecutionSnapshotId.make("queued"),
      modelSelection: { ...snapshot.modelSelection, model: "local/later" },
    };
    yield* freezeExecutionSnapshot(snapshot);
    yield* freezeExecutionSnapshot(queued);
    expect(
      yield* associateExecutionRun({ snapshotId, threadId: ThreadId.make("wrong"), runId }),
    ).toBe(false);
    expect(yield* associateExecutionRun({ snapshotId, threadId, runId })).toBe(true);
    expect(yield* associateExecutionRun({ snapshotId, threadId, runId })).toBe(true);
    expect(yield* associateExecutionRun({ snapshotId, threadId, runId: RunId.make("other") })).toBe(
      false,
    );
    const duplicate = yield* Effect.flip(
      associateExecutionRun({ snapshotId: queued.snapshotId, threadId, runId }),
    );
    expect(duplicate._tag).toBe("SqlError");
    expect(yield* readExecutionSnapshot({ runId })).toEqual(snapshot);
    const observed = {
      runId,
      observedAt: timestamp,
      modelSelection: snapshot.modelSelection,
      workspaceIdentity: snapshot.workspaceIdentity,
      multiRootDegraded: false,
      toolPolicyRevision: snapshot.toolPolicyRevision,
      skillIds: snapshot.allowedSkillIds,
    };
    expect(
      yield* recordExecutionAdoption(
        { ...observed, runId: RunId.make("unlinked") },
        snapshot.allowedSkillIds,
      ),
    ).toBeUndefined();
    const first = yield* recordExecutionAdoption(observed, snapshot.allowedSkillIds);
    expect(first?.discrepancies).toEqual([]);
    const resumed = yield* recordExecutionAdoption(
      {
        ...observed,
        modelSelection: queued.modelSelection,
        multiRootDegraded: true,
        toolPolicyRevision: null,
        skillIds: [],
      },
      snapshot.allowedSkillIds,
    );
    expect(resumed?.discrepancies).toEqual([
      "model_mismatch",
      "multi_root_degraded",
      "tool_policy_unobserved",
      "skills_mismatch",
    ]);
    expect(yield* listExecutionAdoptions(runId)).toEqual([first, resumed]);
    expect(yield* readExecutionSnapshot({ runId })).toEqual(snapshot);
  }).pipe(Effect.provide(sqlite)),
);
