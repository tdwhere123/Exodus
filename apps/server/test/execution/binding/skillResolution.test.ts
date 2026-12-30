import { SnapshotPersonaVersions } from "../../../src/execution/binding/executionSnapshots.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as packages from "../../../src/host/settings/managedSkillPackages.ts";
import {
  mainCaller,
  seedMainBot,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import { managedSkillDigest } from "@exodus/shared/exodusSkills";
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
  checkManagedSkillGrants,
  discoverExecutionSkills,
  ExecutionSkillDiscoveryError,
  makeManagedSkillFiles,
  mergeDiscoveredWithCatalog,
  readManagedSkillFile,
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

const interruptBeforeBridge = Effect.fn("ExecutionSkillsTest.interruptBeforeBridge")(function* <E>(
  stage: Effect.Effect<{ extension: string }, E, Scope.Scope>,
) {
  const fs = yield* FileSystem.FileSystem;
  const staged = yield* Deferred.make<string>();
  const permit = yield* Effect.forkChild(
    Effect.scoped(
      stage.pipe(
        Effect.tap((pkg) => Deferred.succeed(staged, pkg.extension)),
        Effect.andThen(Effect.never),
      ),
    ),
  );
  const pending = yield* Effect.raceFirst(Deferred.await(staged), Fiber.join(permit));
  expect(yield* fs.exists(pending)).toBe(true);
  yield* Fiber.interrupt(permit);
  const canceled = yield* Fiber.await(permit);
  expect(Exit.isFailure(canceled) && Cause.hasInterruptsOnly(canceled.cause)).toBe(true);
});

it.effect("retires unclaimed native trees and keeps adopted files until session close", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* runMigrations();
    yield* seedMainBot();
    const id = SkillId.make("managed:fixture");
    const digest = "a".repeat(64);
    const document = "---\nname: do-it-core\ndescription: Fixture\n---\nInert content";
    const file = { path: "skills/do-it-core/SKILL.md", contents: document };
    // Substitute only artifact verification. No external checkout, Pi process or hook.
    const native = {
      document,
      digest,
      release: "fixture",
      files: [file],
      components: {
        name: "fixture",
        skills: ["do-it-core"],
        references: [],
        prompts: [],
        extensions: [],
        hooks: [],
        disabledFeatures: [],
      },
    };
    const reader = yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.spyOn(packages, "readNativePackage").mockReturnValue(Effect.succeed(native)),
      ),
      (spy) => Effect.sync(() => spy.mockRestore()),
    );
    yield* sql`INSERT INTO exodus_managed_skills
      (skill_id, name, description, release, digest, document, enabled, version, updated_at, native_package)
      VALUES (${id}, 'do-it-core', 'Fixture', 'fixture', ${digest}, ${document}, 1, 1, 'now', '[]')`;
    yield* sql`INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
      VALUES (${mainCaller.botId}, ${id}, 1, 1, 'now')`;
    const snapshot = yield* decodeExecutionSnapshot({
      snapshotId: "snap-native",
      bindingId: mainCaller.bindingId,
      bindingGeneration: mainCaller.generation,
      conversationId: mainCaller.conversationId,
      projectId: mainCaller.projectId,
      t3ThreadId: mainCaller.threadId,
      workspaceIdentity: {
        cwd: "/fixture",
        cwdSource: "projectRoot",
        trackedRoots: [],
        extraRoots: [],
      },
      modelSelection: { instanceId: "pi", model: "local/fixture", effort: "off" },
      allowedToolIds: [],
      toolPolicyRevision: 1,
      allowedSkillIds: [id],
      managedSkillVersions: { [id]: 1 },
      personaVersionRefs: {
        publicBaselineVersion: null,
        aboutMeVersion: null,
        selfAgreementVersion: null,
        selfHabitsVersion: null,
      },
      createdAt: "2026-06-21T00:00:00.000Z",
    });
    const resolve = yield* makeManagedSkillFiles(sql);
    const stage = Effect.gen(function* () {
      const [skill] = yield* resolve(snapshot);
      if (!skill?.piPackage) return yield* Effect.die("Expected a native package");
      expect(yield* fs.readFileString(skill.path)).toBe(document);
      return skill.piPackage;
    });
    const unclaimed = yield* Effect.scoped(stage);
    const root = path.dirname(path.dirname(unclaimed.extension));
    expect(yield* fs.readDirectory(root)).toEqual([]);
    yield* interruptBeforeBridge(stage);
    expect(yield* fs.readDirectory(root)).toEqual([]);

    // An exclusive write fails after the first file has already been staged.
    reader.mockReturnValueOnce(Effect.succeed({ ...native, files: [file, file] }));
    yield* Effect.flip(Effect.scoped(resolve(snapshot)));
    expect(yield* fs.readDirectory(root)).toEqual([]);

    // Unsafe staged paths or inconsistent package components fail closed and leave no tree behind.
    for (const badNative of [
      { ...native, files: [{ path: "../escape.ts", contents: "nope" }] },
      { ...native, files: [{ path: "entry.ts", contents: "override" }] },
      { ...native, components: { ...native.components, prompts: ["../outside.md"] } },
      { ...native, components: { ...native.components, skills: ["other-skill"] } },
      { ...native, components: { ...native.components, skills: ["do-it-core", "do-it-core"] } },
    ]) {
      reader.mockReturnValueOnce(Effect.succeed(badNative));
      expect(yield* Effect.flip(Effect.scoped(resolve(snapshot)))).toEqual({
        _tag: "target_invalidated",
      });
      expect(yield* fs.readDirectory(root)).toEqual([]);
    }

    // A shadowed child skill or missing sibling frozen skill fails closed and releases the tree immediately.
    const childDocument = "---\nname: do-it-review\ndescription: Child\n---\nReview guidance";
    const multiSkillNative = {
      ...native,
      files: [
        file,
        { path: "skills/do-it-review/SKILL.md", contents: childDocument },
        { path: "agents/planner.md", contents: "# Planner" },
      ],
      components: {
        ...native.components,
        skills: ["do-it-core", "do-it-review"],
        prompts: ["agents/planner.md"],
      },
    };
    const shadowingChild = yield* makeSkill("project-review", mainCaller.projectId, "do-it-review");
    reader.mockReturnValueOnce(Effect.succeed(multiSkillNative));
    expect(
      yield* Effect.flip(
        resolveFrozenExecutionSkills(snapshot, [shadowingChild], undefined, resolve),
      ),
    ).toBeInstanceOf(ExecutionSkillDiscoveryError);
    expect(yield* fs.readDirectory(root)).toEqual([]);

    const missingSiblingSnapshot = yield* decodeExecutionSnapshot({
      ...snapshot,
      allowedSkillIds: [id, SkillId.make("missing-native-skill")],
    });
    const unrelated = yield* makeSkill("unrelated", mainCaller.projectId);
    reader.mockReturnValueOnce(Effect.succeed(multiSkillNative));
    expect(
      yield* Effect.flip(
        resolveFrozenExecutionSkills(missingSiblingSnapshot, [unrelated], undefined, resolve),
      ),
    ).toBeInstanceOf(ExecutionSkillDiscoveryError);
    expect(yield* fs.readDirectory(root)).toEqual([]);

    yield* Effect.scoped(
      Effect.gen(function* () {
        const session = yield* Effect.scope;
        const mounted = yield* Effect.scoped(
          Effect.gen(function* () {
            const pkg = yield* stage;
            yield* pkg.adopt.pipe(Scope.provide(session));
            return pkg;
          }),
        );
        expect(yield* fs.exists(mounted.extension)).toBe(true);
        reader.mockClear();
        yield* sql`UPDATE exodus_bot_skill_configs SET enabled = 0, version = 2 WHERE skill_id = ${id}`;
        expect(yield* Effect.flip(Effect.scoped(resolve(snapshot)))).toEqual({
          _tag: "target_invalidated",
        });
        yield* sql`UPDATE exodus_bot_skill_configs SET enabled = 1, version = 3 WHERE skill_id = ${id}`;
        expect(yield* Effect.flip(Effect.scoped(resolve(snapshot)))).toEqual({
          _tag: "target_invalidated",
        });
        expect(reader).not.toHaveBeenCalled();
        expect(yield* fs.readDirectory(root)).toHaveLength(1);
      }),
    );
    expect(yield* fs.readDirectory(root)).toEqual([]);
  }).pipe(
    Effect.provide(
      NodeSqliteClient.layer({ filename: ":memory:" }).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.Architecture, "x64"),
  ),
);

it.effect(
  "loads granted text in Main and Worker but rejects native and mixed snapshots before staging on a text-only host",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      yield* runMigrations();
      yield* seedMainBot();
      yield* seedWorker();

      const textDirId = SkillId.make("managed:text-dir");
      const textDoc = "---\nname: local-guide\ndescription: Guide\n---\nRead references/notes.md.";
      const textFiles = [{ path: "references/notes.md", contents: "Reference body" }];
      const textDigest = managedSkillDigest(textDoc, textFiles);
      const notesId = SkillId.make("managed:notes");
      const notes = "---\nname: notes\ndescription: Notes\n---\nSeparate notes";

      const nativeId = SkillId.make("managed:old-native");
      const nativeDigest = "b".repeat(64);
      const nativeDoc = "---\nname: do-it-core\ndescription: Fixture\n---\nNative body";
      const nativeFile = { path: "skills/do-it-core/SKILL.md", contents: nativeDoc };
      const reader = yield* Effect.acquireRelease(
        Effect.sync(() => vi.spyOn(packages, "readNativePackage")),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );

      yield* sql`INSERT INTO exodus_managed_skills
        (skill_id, name, description, release, digest, document, files_json, enabled, version, updated_at)
        VALUES (${textDirId}, 'local-guide', 'Guide', '1.0', ${textDigest}, ${textDoc}, ${JSON.stringify(textFiles)}, 1, 1, '2026-06-21T00:00:00.000Z')`;
      yield* sql`INSERT INTO exodus_managed_skills
        (skill_id, name, description, release, digest, document, native_package, enabled, version, updated_at)
        VALUES (${nativeId}, 'do-it-core', 'Fixture', '0.20.0', ${nativeDigest}, ${nativeDoc}, ${JSON.stringify([nativeFile])}, 1, 1, '2026-06-21T00:00:00.000Z')`;
      yield* sql`INSERT INTO exodus_managed_skills
        (skill_id, name, description, release, digest, document, enabled, version, updated_at)
        VALUES (${notesId}, 'notes', 'Notes', '1.0', ${managedSkillDigest(notes)}, ${notes}, 1, 1, 'now')`;
      for (const skillId of [textDirId, nativeId, notesId]) {
        yield* sql`INSERT INTO exodus_bot_skill_configs
          (bot_id, skill_id, enabled, delegated_workers, automation, version, updated_at)
          VALUES (${mainCaller.botId}, ${skillId}, 1, 1, 1, 1, '2026-06-21T00:00:00.000Z')`;
      }

      const makeSnapshot = (
        id: string,
        target: typeof mainCaller,
        skillIds: readonly SkillId[],
        origin?:
          | { readonly kind: "bot"; readonly botId: typeof mainCaller.botId }
          | { readonly kind: "automation"; readonly deliveryId: string },
      ) =>
        decodeExecutionSnapshot({
          snapshotId: id,
          bindingId: target.bindingId,
          bindingGeneration: target.generation,
          conversationId: target.conversationId,
          projectId: target.projectId,
          t3ThreadId: target.threadId,
          workspaceIdentity: {
            cwd: "/fixture",
            cwdSource: "projectRoot",
            trackedRoots: [],
            extraRoots: [],
          },
          modelSelection: { instanceId: "pi", model: "local/fixture", effort: "off" },
          allowedToolIds: [],
          toolPolicyRevision: 1,
          allowedSkillIds: [...skillIds],
          managedSkillVersions: Object.fromEntries(skillIds.map((skillId) => [skillId, 1])),
          personaVersionRefs: {
            publicBaselineVersion: null,
            aboutMeVersion: null,
            selfAgreementVersion: null,
            selfHabitsVersion: null,
          },
          ...(origin === undefined ? {} : { origin }),
          createdAt: "2026-06-21T00:00:00.000Z",
        });

      const resolve = yield* makeManagedSkillFiles(sql);
      const catalog = [yield* makeSkill("unrelated", null)];
      const path = yield* Path.Path;
      const [other] = yield* resolve(yield* makeSnapshot("notes", mainCaller, [notesId]));
      const invalid = { _tag: "target_invalidated" };
      for (const [target, origin] of [
        [mainCaller, undefined],
        [workerCaller, { kind: "bot", botId: mainCaller.botId }],
        [workerCaller, { kind: "automation", deliveryId: "delivery-1" }],
      ] as const) {
        const text = yield* makeSnapshot("text", target, [textDirId], origin);
        expect(yield* checkManagedSkillGrants(text)).toBe(true);
        const [staged] = yield* resolveFrozenExecutionSkills(text, catalog, undefined, resolve);
        expect(staged?.id).toBe(textDirId);
        expect(staged?.piPackage).toBeUndefined();
        expect(path.dirname(staged!.path)).not.toBe(path.dirname(other!.path));
        expect(yield* fs.readFileString(staged!.path)).toContain("Read references/notes.md.");
        const readText = (snapshot: ExecutionSnapshot) =>
          readManagedSkillFile(sql, snapshot, textDigest, textFiles[0]!.path);
        expect(yield* readText(text)).toBe(textFiles[0]!.contents);
        for (const ids of [[nativeId], [nativeId, textDirId]]) {
          const stale = yield* makeSnapshot("stale", target, ids, origin);
          expect(yield* checkManagedSkillGrants(stale)).toBe(false);
          expect(yield* Effect.flip(resolve(stale))).toEqual(invalid);
          expect(
            yield* Effect.flip(resolveFrozenExecutionSkills(stale, catalog, undefined, resolve)),
          ).toBeInstanceOf(ExecutionSkillDiscoveryError);
          expect(
            yield* Effect.flip(readManagedSkillFile(sql, stale, nativeDigest, nativeFile.path)),
          ).toEqual(invalid);
          expect(yield* Effect.flip(readText(stale))).toEqual(invalid);
        }
      }
      expect(reader).not.toHaveBeenCalled();
    }).pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Architecture, "arm64"),
      Effect.provide(
        NodeSqliteClient.layer({ filename: ":memory:" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
);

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

      const errorWorkspaceInstance = {
        ...failingInstance,
        snapshotForCwd: () =>
          Effect.succeed({
            instanceId: piInstance,
            driver: PI_DRIVER_KIND,
            enabled: true,
            installed: true,
            version: "1.6.0",
            status: "error" as const,
            auth: { status: "authenticated" as const, type: "pi" },
            checkedAt: "2026-06-21T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          }),
      };
      expect(
        yield* Effect.flip(
          discoverExecutionSkills(errorWorkspaceInstance as never, projectA, "/repo/project-a"),
        ),
      ).toBeInstanceOf(ExecutionSkillDiscoveryError);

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
