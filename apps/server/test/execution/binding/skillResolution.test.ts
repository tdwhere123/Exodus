import { SnapshotPersonaVersions } from "../../../src/execution/binding/executionSnapshots.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  PI_DRIVER_KIND,
  ExecutionSnapshot,
  ExecutionSnapshotId,
  SkillId,
} from "@exodus/contracts/execution";
import {
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ProviderDriverError } from "@exodus/provider-core/server/errors";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import {
  listExecutionAdoptions,
  recordProviderExecutionAdoption,
} from "../../../src/execution/binding/executionAdoption.ts";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import {
  catalogSkillsFromDiscovered,
  discoverExecutionSkills,
  ExecutionSkillDiscoveryError,
  mergeDiscoveredWithCatalog,
  resolveExecutionSkills,
  resolveFrozenExecutionSkills,
} from "../../../src/execution/binding/skillResolution.ts";

const decodeExecutionSnapshot = Schema.decodeUnknownEffect(ExecutionSnapshot);

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const makeSkill = Effect.fn("ExecutionSkillsTest.makeSkill")(function* (
  id: string,
  projectId: ProjectId | null,
  name = id,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped();
  const file = path.join(directory, "SKILL.md");
  yield* fs.writeFileString(file, "# Fixture");
  return { id: SkillId.make(id), name, projectId, path: yield* fs.realPath(file), enabled: true };
});

it.effect("keeps skills within the frozen project and does not change tools on resume", () =>
  Effect.gen(function* () {
    const global = yield* makeSkill("global", null);
    const a = yield* makeSkill("a", projectA);
    const b = yield* makeSkill("b", projectB);
    const denied = yield* makeSkill("denied", projectA);
    const catalog = [global, a, b, denied];
    const snapshot = {
      projectId: projectA,
      allowedSkillIds: [global.id, a.id, b.id],
      allowedToolIds: [],
      modelSelection: { model: "local/original" },
    };
    const expected = [global, a].map(({ id, name, path }) => ({ id, name, path }));
    expect(yield* resolveExecutionSkills(snapshot, catalog)).toEqual(expected);
    const resumed = { ...snapshot, modelSelection: { model: "local/switched" } };
    expect(yield* resolveExecutionSkills(resumed, catalog)).toEqual(expected);
    expect(resumed.allowedToolIds).toEqual([]);
    const switched = yield* resolveExecutionSkills({ ...snapshot, projectId: projectB }, catalog);
    expect(switched.map((skill) => skill.id)).toEqual([global.id, b.id]);
    const scratch = yield* resolveExecutionSkills({ ...snapshot, projectId: null }, catalog);
    expect(scratch.map((skill) => skill.id)).toEqual([global.id]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("preserves native name precedence and excludes directory discovery inputs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const winner = yield* makeSkill("winner", projectA, "shared");
    const other = yield* makeSkill("shadowed", null, "shared");
    const directory = {
      id: SkillId.make("directory"),
      name: "directory",
      path: path.join(yield* fs.makeTempDirectoryScoped(), "directory.md"),
      projectId: projectA,
      enabled: true,
    };
    yield* fs.makeDirectory(directory.path);
    const selection = { projectId: projectA, allowedSkillIds: [other.id, directory.id] };
    expect(yield* resolveExecutionSkills(selection, [winner, other, directory])).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "fails closed instead of stripping frozen skills when workspace discovery fails or instance is unavailable",
  () =>
    Effect.gen(function* () {
      const piInstance = ProviderInstanceId.make("pi-skill-failure");
      const skill = yield* makeSkill("project-skill", projectA);
      const snapshot = yield* decodeExecutionSnapshot({
        snapshotId: "snap-skill-fail",
        bindingId: "binding-skill-fail",
        bindingGeneration: 1,
        conversationId: "conv-skill-fail",
        projectId: projectA,
        t3ThreadId: "thread-skill-fail",
        workspaceIdentity: {
          cwd: "/repo/project-a",
          cwdSource: "projectRoot",
          trackedRoots: [],
          extraRoots: [],
        },
        modelSelection: { instanceId: piInstance, model: "local/model-a", effort: "off" },
        allowedToolIds: [],
        toolPolicyRevision: 1,
        allowedSkillIds: [skill.id],
        personaVersionRefs: {
          publicBaselineVersion: null,
          aboutMeVersion: null,
          selfAgreementVersion: null,
          selfHabitsVersion: null,
        },
        createdAt: "2026-06-21T00:00:00.000Z",
      });

      const failingInstance = {
        instanceId: piInstance,
        driverKind: PI_DRIVER_KIND,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed({
            instanceId: piInstance,
            driver: PI_DRIVER_KIND,
            enabled: true,
            installed: true,
            version: "1.6.0",
            status: "ready" as const,
            auth: { status: "authenticated" as const, type: "pi" },
            checkedAt: "2026-06-21T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          }),
        },
        snapshotForCwd: () =>
          Effect.fail(
            new ProviderDriverError({
              driver: PI_DRIVER_KIND,
              instanceId: piInstance,
              detail: "pi skill scan failed",
              cause: new Error("pi skill scan failed"),
            }),
          ),
      };

      const discoveryFailure = yield* Effect.flip(
        discoverExecutionSkills(failingInstance as never, projectA, "/repo/project-a"),
      );
      expect(discoveryFailure).toBeInstanceOf(ExecutionSkillDiscoveryError);

      const registry: ProviderInstanceRegistry["Service"] = {
        getInstance: () => Effect.succeed(failingInstance as never),
        listInstances: Effect.succeed([failingInstance as never]),
        listUnavailable: Effect.succeed([]),
        streamChanges: undefined as never,
        subscribeChanges: Effect.never,
      };

      const frozenFailure = yield* Effect.flip(
        resolveFrozenExecutionSkills(snapshot, [], registry),
      );
      expect(frozenFailure).toBeInstanceOf(ExecutionSkillDiscoveryError);

      const missingInstanceRegistry: ProviderInstanceRegistry["Service"] = {
        getInstance: () => Effect.undefined,
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: undefined as never,
        subscribeChanges: Effect.never,
      };
      const unavailableFailure = yield* Effect.flip(
        resolveFrozenExecutionSkills(snapshot, [], missingInstanceRegistry),
      );
      expect(unavailableFailure).toBeInstanceOf(ExecutionSkillDiscoveryError);

      const emptyAllowed = yield* resolveFrozenExecutionSkills(
        { ...snapshot, allowedSkillIds: [] },
        [],
        missingInstanceRegistry,
      );
      expect(emptyAllowed).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "records skills_mismatch when adoption observes empty skills for a snapshot with non-empty allowedSkillIds",
  () =>
    Effect.gen(function* () {
      const timestamp = "2026-06-21T00:00:00.000Z";
      const runId = RunId.make("run-adoption-empty-skills");
      const threadId = ThreadId.make("thread-adoption-empty-skills");
      const snapshot = yield* decodeExecutionSnapshot({
        snapshotId: "snap-adoption-empty",
        bindingId: "binding-adoption",
        bindingGeneration: 1,
        conversationId: "conv-adoption",
        projectId: null,
        t3ThreadId: threadId,
        workspaceIdentity: {
          cwd: "/scratch",
          cwdSource: "worktreePath",
          trackedRoots: [],
          extraRoots: [],
        },
        modelSelection: { instanceId: "pi", model: "local/frozen", effort: "high" },
        allowedToolIds: ["read"],
        toolPolicyRevision: 1,
        allowedSkillIds: [SkillId.make("frozen-skill")],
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
        Layer.mock(SnapshotPersonaVersions)({
          resolveVersionRefs: () => Effect.succeed(snapshot.personaVersionRefs),
        }),
      );

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations();
        yield* sql`
          INSERT INTO exodus_bots
            (bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at)
          VALUES ('bot', 'Orchid', 'green', 'active', 1, 1, ${timestamp}, ${timestamp})
        `;
        yield* sql`
          INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
          VALUES ('conv-adoption', 'main', 'bot', 1, ${timestamp}, ${timestamp})
        `;
        yield* sql`
          INSERT INTO exodus_execution_bindings
            (binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
             status, version, created_at, updated_at)
          VALUES ('binding-adoption', 'conv-adoption', 'bot', 'bot_main', 1, '/scratch', ${threadId},
            'valid', 1, ${timestamp}, ${timestamp})
        `;
        expect(yield* freezeExecutionSnapshot(snapshot)).toBe(true);
        expect(
          yield* associateExecutionRun({
            snapshotId: ExecutionSnapshotId.make("snap-adoption-empty"),
            threadId,
            runId,
          }),
        ).toBe(true);

        const adopted = yield* recordProviderExecutionAdoption({
          runId,
          hostToolPolicyRevision: snapshot.toolPolicyRevision,
          workspaceIdentity: snapshot.workspaceIdentity,
          multiRootDegraded: false,
          skills: [],
          session: {
            instanceId: snapshot.modelSelection.instanceId,
            observeExecution: Effect.succeed({
              model: snapshot.modelSelection.model,
              effort: snapshot.modelSelection.effort,
              skills: [],
            }),
          },
        });
        expect(adopted.adopted).toBe(false);
        expect(adopted.executionLocation).toBeUndefined();
        expect(yield* listExecutionAdoptions(runId)).toMatchObject([
          {
            skillIds: [],
            discrepancies: ["skills_mismatch"],
            observationStatus: "observed",
            provenance: {
              model: "provider_observed",
              effort: "provider_observed",
              skillIds: "provider_observed",
              workspaceIdentity: "host_enforced",
              toolPolicyRevision: "host_enforced",
            },
          },
        ]);
      }).pipe(Effect.provide(sqlite));
    }),
);

it("converts discovered skills preserving Pi collision order and custom catalog entries", () => {
  const projectA = ProjectId.make("proj-a");
  const discovered = [
    {
      name: "deploy",
      scope: "pi_global" as const,
      projectId: null,
      path: "/skills/global/deploy.md",
    },
    {
      name: "deploy",
      scope: "project" as const,
      projectId: projectA,
      path: "/skills/proj/deploy.md",
    },
    {
      name: "lint",
      scope: "pi_global" as const,
      projectId: null,
      path: "/skills/global/lint.md",
    },
  ];
  const catalog = catalogSkillsFromDiscovered(discovered, projectA);
  expect(catalog.map((s) => ({ name: s.name, path: s.path }))).toEqual([
    { name: "deploy", path: "/skills/proj/deploy.md" },
    { name: "lint", path: "/skills/global/lint.md" },
  ]);
  const extraCatalog = [
    ...catalog,
    {
      id: SkillId.make("catalog-only"),
      name: "audit",
      path: "/skills/global/audit.md",
      projectId: null,
      enabled: true,
    },
  ];
  const merged = mergeDiscoveredWithCatalog(discovered, extraCatalog);
  expect(merged.map((entry) => entry.name)).toEqual(["deploy", "deploy", "lint", "audit"]);
});
