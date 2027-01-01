import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { DraftProposalRejectedError } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ServerEnvironment from "../../../../src/platform/identity/ServerEnvironmentTag.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import * as DraftProposalStore from "../../../../src/workspace/files/leases/draftProposalStore.ts";
import * as KnownWorkspaces from "../../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as SpaceLayoutStore from "../../../../src/host/settings/spaceLayout.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

const environment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(EnvironmentId.make("env-be11")),
  getDescriptor: Effect.die("unused"),
});

const allowedRoots: string[] = [];

const knownWorkspaces = Layer.effect(
  KnownWorkspaces.KnownWorkspaces,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    return KnownWorkspaces.KnownWorkspaces.of({
      contains: () => Effect.succeed(false),
      assertContains: (cwd) =>
        Effect.gen(function* () {
          const real = yield* fs
            .realPath(path.resolve(cwd))
            .pipe(
              Effect.mapError((cause) => new KnownWorkspaces.UnknownWorkspaceError({ cwd, cause })),
            );
          const inside = allowedRoots.some(
            (root) => real === root || real.startsWith(`${root}${path.sep}`),
          );
          if (!inside) return yield* new KnownWorkspaces.UnknownWorkspaceError({ cwd });
        }),
    });
  }),
);

const files = WorkspaceFileSystem.layer.pipe(
  Layer.provide(knownWorkspaces),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provide(ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "be11-draft-" })),
);

const persistence = Layer.mergeAll(SqlitePersistence.layerMemory, environment, files).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const draftPersistence = DraftProposalStore.layer.pipe(Layer.provideMerge(persistence));
const draftPersistenceWithWriter = <E, R>(
  writer: Layer.Layer<WorkspaceFileSystem.WorkspaceFileSystem, E, R>,
) => DraftProposalStore.layer.pipe(Layer.provideMerge(writer), Layer.provideMerge(persistence));

it.effect("dismisses a persisted stale draft without changing the file", () =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "be11-draft-" });
    allowedRoots.push(yield* fs.realPath(cwd));
    yield* fs.writeFileString(path.join(cwd, "note.txt"), "base\n");
    const read = yield* workspace.readFile({ cwd, relativePath: "note.txt" });
    const proposal = yield* drafts.submit({
      resource: {
        kind: "workspace_file",
        projectId: ProjectId.make("project-be11"),
        relativePath: "note.txt",
        cwd,
      },
      baseDigest: read.digest ?? "",
      content: "draft\n",
      authorKind: "bot",
      authorLabel: "Ada",
    });
    yield* fs.writeFileString(path.join(cwd, "note.txt"), "changed\n");
    const stale = yield* drafts
      .review({ proposalId: proposal.proposalId, decision: "apply" })
      .pipe(Effect.flip);
    expect(stale).toBeInstanceOf(DraftProposalRejectedError);
    expect(stale.reason).toBe("stale");
    expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("changed\n");
    const snapshot = Option.getOrUndefined(yield* Stream.runHead(drafts.subscribe()));
    expect(
      snapshot?.proposals.find((item) => item.proposalId === proposal.proposalId)?.status,
    ).toBe("stale");

    // Reopen the store to ensure this is persisted stale, not just a preview digest mismatch.
    const reopened = yield* openFreshDraftStore;
    expect(yield* proposalStatus(reopened, proposal.proposalId)).toBe("stale");
    const dismissals = yield* Effect.forEach(
      [1, 2],
      () =>
        reopened.review({ proposalId: proposal.proposalId, decision: "reject" }).pipe(Effect.exit),
      { concurrency: 2 },
    );
    expect(dismissals.filter(Exit.isSuccess).map((exit) => exit.value.status)).toEqual([
      "rejected",
    ]);
    const failed = dismissals.find(Exit.isFailure);
    expect(failed && Cause.squash(failed.cause)).toMatchObject({ reason: "not_pending" });
    const restarted = yield* openFreshDraftStore;
    expect(yield* proposalStatus(restarted, proposal.proposalId)).toBe("rejected");
    const applyAgain = yield* restarted
      .review({ proposalId: proposal.proposalId, decision: "apply" })
      .pipe(Effect.flip);
    expect(applyAgain.reason).toBe("not_pending");
    expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("changed\n");
  }).pipe(Effect.provide(draftPersistence)),
);

it.effect("stores a space layout and rejects a stale revision", () =>
  Effect.gen(function* () {
    const layouts = yield* SpaceLayoutStore.SpaceLayoutStore;
    expect((yield* layouts.read()).revision).toBe(0);
    const saved = yield* layouts.put({
      expectedRevision: 0,
      layout: { version: 3 },
      viewOverrides: { files: false },
    });
    expect(saved.revision).toBe(1);
    const conflict = yield* layouts
      .put({ expectedRevision: 0, layout: { version: 2 }, viewOverrides: {} })
      .pipe(Effect.flip);
    expect(conflict.latest.revision).toBe(1);
    expect(conflict.latest.layout).toEqual({ version: 3 });
    const again = yield* layouts.put({
      expectedRevision: 1,
      layout: { version: 3, active: "main" },
      viewOverrides: { files: false },
    });
    expect(again.revision).toBe(2);
  }).pipe(Effect.provide(SpaceLayoutStore.layer.pipe(Layer.provideMerge(persistence)))),
);

const digest = "a".repeat(64);

const allowWorkspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "be11-draft-" });
  allowedRoots.push(yield* fs.realPath(cwd));
  return cwd;
});

const escapedSubmit = (cwd: string, relativePath: string) =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const rejected = yield* drafts
      .submit({
        resource: {
          kind: "workspace_file",
          projectId: ProjectId.make("project-be11"),
          relativePath,
          cwd,
        },
        baseDigest: digest,
        content: "draft\n",
        authorKind: "user",
        authorLabel: "Ada",
      })
      .pipe(Effect.flip);
    expect(rejected.reason).toBe("write_failed");
    expect(rejected.message).not.toContain(digest);
    const sql = yield* SqlClient.SqlClient;
    expect(yield* sql`SELECT proposal_id FROM exodus_draft_proposals`).toEqual([]);
    return rejected.message;
  });

it.effect("rejects an absolute draft path and a parent escape with the same failure", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* allowWorkspace;
    const outside = path.resolve(cwd, "..", "secret.txt");
    yield* fs.writeFileString(outside, "secret\n");
    const missing = yield* escapedSubmit(cwd, path.resolve(cwd, "..", "missing-secret.txt"));
    const present = yield* escapedSubmit(cwd, "../secret.txt");
    expect(missing).toBe(present);
    expect(yield* fs.readFileString(outside)).toBe("secret\n");
  }).pipe(Effect.provide(draftPersistence)),
);

it.effect("applies a patch-only draft through compare-and-swap", () =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    const cwd = yield* allowWorkspace;
    yield* fs.writeFileString(path.join(cwd, "note.txt"), "base\n");
    const read = yield* workspace.readFile({ cwd, relativePath: "note.txt" });
    const proposal = yield* drafts.submit({
      resource: {
        kind: "workspace_file",
        projectId: ProjectId.make("project-be11"),
        relativePath: "note.txt",
        cwd,
      },
      baseDigest: read.digest ?? "",
      patch: "--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-base\n+draft\n",
      authorKind: "bot",
      authorLabel: "Ada",
    });
    const applied = yield* drafts.review({ proposalId: proposal.proposalId, decision: "apply" });
    expect(applied.status).toBe("applied");
    expect(proposal.updatedAt.includes("#")).toBe(false);
    expect(Number.isNaN(Date.parse(proposal.updatedAt))).toBe(false);
    expect(applied.updatedAt.includes("#")).toBe(false);
    expect(Number.isNaN(Date.parse(applied.updatedAt))).toBe(false);
    expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("draft\n");
  }).pipe(Effect.provide(draftPersistence)),
);

const openFreshDraftStore = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const built = yield* Layer.buildWithMemoMap(
    DraftProposalStore.layer,
    Layer.makeMemoMapUnsafe(),
    scope,
  );
  return Context.get(built, DraftProposalStore.DraftProposalStore);
});

it.effect("recovers a claimed draft after a crash between the write and the status commit", () =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    const cwd = yield* allowWorkspace;
    const file = path.join(cwd, "note.txt");
    yield* fs.writeFileString(file, "base\n");
    const read = yield* workspace.readFile({ cwd, relativePath: "note.txt" });
    const proposal = yield* drafts.submit({
      resource: {
        kind: "workspace_file",
        projectId: ProjectId.make("project-be11"),
        relativePath: "note.txt",
        cwd,
      },
      baseDigest: read.digest ?? "",
      content: "draft\n",
      authorKind: "user",
      authorLabel: "Ada",
    });
    yield* sql`
      CREATE TRIGGER draft_apply_abort
      BEFORE UPDATE ON exodus_draft_proposals
      WHEN NEW.status = 'applied'
      BEGIN
        SELECT RAISE(ABORT, 'apply blocked');
      END
    `;
    const rejected = yield* drafts
      .review({ proposalId: proposal.proposalId, decision: "apply" })
      .pipe(Effect.flip);
    expect(rejected.reason).toBe("write_failed");
    expect(yield* fs.readFileString(file)).toBe("draft\n");
    const [claimed] = yield* sql<{ status: string; claimDigest: string | null }>`
      SELECT status, claim_digest AS claimDigest
      FROM exodus_draft_proposals WHERE proposal_id = ${proposal.proposalId}
    `;
    expect(claimed?.status).toBe("applying");
    expect(claimed?.claimDigest).toMatch(/^[a-f0-9]{64}$/);
    yield* sql`DROP TRIGGER draft_apply_abort`;
    const restarted = yield* openFreshDraftStore;
    const [row] = yield* sql<{ status: string }>`
      SELECT status FROM exodus_draft_proposals WHERE proposal_id = ${proposal.proposalId}
    `;
    expect(row?.status).toBe("applied");
    expect(yield* fs.readFileString(file)).toBe("draft\n");
    const snapshot = Option.getOrUndefined(yield* Stream.runHead(restarted.subscribe()));
    expect(
      snapshot?.proposals.find((item) => item.proposalId === proposal.proposalId)?.status,
    ).toBe("applied");
  }).pipe(Effect.provide(draftPersistence)),
);

const proposalStatus = (
  drafts: DraftProposalStore.DraftProposalStore["Service"],
  proposalId: string,
) =>
  Effect.gen(function* () {
    const snapshot = Option.getOrUndefined(yield* Stream.runHead(drafts.subscribe()));
    return snapshot?.proposals.find((item) => item.proposalId === proposalId)?.status;
  });

const failFirstWrite = Layer.effect(
  WorkspaceFileSystem.WorkspaceFileSystem,
  Effect.gen(function* () {
    const real = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    const fail = yield* Ref.make(true);
    return WorkspaceFileSystem.WorkspaceFileSystem.of({
      getMetadata: (input) => real.getMetadata(input),
      openBoundedBytes: (input) => real.openBoundedBytes(input),
      readFile: (input) => real.readFile(input),
      containWriteTarget: (input) => real.containWriteTarget(input),
      writeFile: (input) =>
        Effect.gen(function* () {
          if (!(yield* Ref.get(fail))) return yield* real.writeFile(input);
          yield* Ref.set(fail, false);
          return yield* new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: input.relativePath,
            operationPath: input.relativePath,
            operation: "write-file",
            cause: "disk full",
          });
        }),
    });
  }),
);

it.effect("keeps a draft retryable when the write fails before the bytes change", () =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* allowWorkspace;
    const file = path.join(cwd, "note.txt");
    yield* fs.writeFileString(file, "base\n");
    const proposal = yield* drafts.submit({
      resource: resource(cwd),
      baseDigest: yield* fileDigest(cwd, "note.txt"),
      content: "draft\n",
      authorKind: "user",
      authorLabel: "Ada",
    });
    const rejected = yield* drafts
      .review({ proposalId: proposal.proposalId, decision: "apply" })
      .pipe(Effect.flip);
    expect(rejected.reason).toBe("write_failed");
    expect(yield* fs.readFileString(file)).toBe("base\n");
    expect(yield* proposalStatus(drafts, proposal.proposalId)).toBe("pending");
    const applied = yield* drafts.review({ proposalId: proposal.proposalId, decision: "apply" });
    expect(applied.status).toBe("applied");
    expect(yield* fs.readFileString(file)).toBe("draft\n");
  }).pipe(Effect.provide(draftPersistenceWithWriter(failFirstWrite))),
);

it.effect(
  "keeps a written draft visible when the status commit fails, then applies it on the same store",
  () =>
    Effect.gen(function* () {
      const drafts = yield* DraftProposalStore.DraftProposalStore;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const cwd = yield* allowWorkspace;
      const file = path.join(cwd, "note.txt");
      yield* fs.writeFileString(file, "base\n");
      const proposal = yield* drafts.submit({
        resource: resource(cwd),
        baseDigest: yield* fileDigest(cwd, "note.txt"),
        content: "draft\n",
        authorKind: "user",
        authorLabel: "Ada",
      });
      yield* sql`
      CREATE TRIGGER draft_status_commit_abort
      BEFORE UPDATE ON exodus_draft_proposals
      WHEN NEW.status = 'applied'
      BEGIN
        SELECT RAISE(ABORT, 'status commit blocked');
      END
    `;
      const rejected = yield* drafts
        .review({ proposalId: proposal.proposalId, decision: "apply" })
        .pipe(Effect.flip);
      expect(rejected.reason).toBe("write_failed");
      expect(yield* fs.readFileString(file)).toBe("draft\n");
      expect(yield* proposalStatus(drafts, proposal.proposalId)).toBe("applying");
      // On reconnect there is exactly one update for the recovered terminal state.
      // A second submit is the ordered sentinel; no sleeps or timeout-based assertion.
      const observe = Effect.gen(function* () {
        const subscribed = yield* Deferred.make<void>();
        const updates = yield* Effect.forkChild(
          drafts.subscribe().pipe(
            Stream.tap(() => Deferred.succeed(subscribed, undefined)),
            Stream.take(3),
            Stream.map((snapshot) => snapshot.proposals.map(({ status }) => status).toSorted()),
            Stream.runCollect,
          ),
        );
        yield* Deferred.await(subscribed);
        return updates;
      });
      const first = yield* observe;
      const second = yield* observe;
      yield* sql`DROP TRIGGER draft_status_commit_abort`;
      let scans = 0;
      const applied = yield* drafts
        .review({ proposalId: proposal.proposalId, decision: "apply" })
        .pipe(
          Effect.provideService(Statement.CurrentTransformer, (statement) => {
            if (
              /FROM exodus_draft_proposals\s+WHERE environment_id = \? AND task_review_id IS NULL\s+ORDER BY/i.test(
                statement.compile()[0],
              )
            )
              scans++;
            return Effect.succeed(statement);
          }),
        );
      yield* drafts.submit({
        resource: resource(cwd),
        baseDigest: yield* fileDigest(cwd, "note.txt"),
        content: "another draft\n",
        authorKind: "user",
        authorLabel: "Ada",
      });
      expect(scans).toBe(1);
      for (const subscriber of [first, second]) {
        expect(Array.from(yield* Fiber.join(subscriber))).toEqual([
          ["applying"],
          ["applied"],
          ["applied", "pending"],
        ]);
      }
      expect(applied.status).toBe("applied");
      expect(yield* fs.readFileString(file)).toBe("draft\n");
      expect(yield* proposalStatus(drafts, proposal.proposalId)).toBe("applied");
    }).pipe(Effect.provide(draftPersistence)),
);

it.effect("a stored escaping path fails review without reading the outside file", () =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const cwd = yield* allowWorkspace;
    const outside = path.resolve(cwd, "..", "secret.txt");
    yield* fs.writeFileString(outside, "secret\n");
    yield* sql`
      INSERT INTO exodus_draft_proposals (
        proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
        base_digest, patch, content, author_kind, author_bot_id, author_label, status, created_at, updated_at
      ) VALUES (
        'proposal-escape', 'env-be11', 'workspace_file', 'project-be11', '../secret.txt', ${cwd},
        NULL, ${digest}, NULL, 'stolen\n', 'user', NULL, 'Ada', 'pending',
        '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'
      )
    `;
    const rejected = yield* drafts
      .review({ proposalId: "proposal-escape", decision: "apply" })
      .pipe(Effect.flip);
    expect(rejected.reason).toBe("write_failed");
    expect(rejected.message).not.toContain("secret");
    expect(yield* fs.readFileString(outside)).toBe("secret\n");
    const [row] = yield* sql<{ status: string }>`
      SELECT status FROM exodus_draft_proposals WHERE proposal_id = 'proposal-escape'
    `;
    expect(row?.status).toBe("pending");
  }).pipe(Effect.provide(draftPersistence)),
);

const resource = (cwd: string, relativePath = "note.txt") => ({
  kind: "workspace_file" as const,
  projectId: ProjectId.make("project-be11"),
  relativePath,
  cwd,
});

const fileDigest = (cwd: string, relativePath: string) =>
  Effect.gen(function* () {
    const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    return (yield* workspace.readFile({ cwd, relativePath })).digest ?? "";
  });

it.effect("recovery keeps a later human edit and returns an unwritten claim to pending", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const cwd = yield* allowWorkspace;
    yield* fs.writeFileString(path.join(cwd, "base.txt"), "base\n");
    yield* fs.writeFileString(path.join(cwd, "human.txt"), "base\n");
    yield* fs.writeFileString(path.join(cwd, "scratch.txt"), "draft\n");
    const baseDigest = yield* fileDigest(cwd, "base.txt");
    const claim = yield* fileDigest(cwd, "scratch.txt");
    yield* fs.writeFileString(path.join(cwd, "human.txt"), "human\n");
    const insert = (proposalId: string, relativePath: string) => sql`
      INSERT INTO exodus_draft_proposals (
        proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
        base_digest, patch, content, author_kind, author_bot_id, author_label, status, claim_digest,
        created_at, updated_at
      ) VALUES (
        ${proposalId}, 'env-be11', 'workspace_file', 'project-be11', ${relativePath}, ${cwd},
        NULL, ${baseDigest}, NULL, 'draft\n', 'user', NULL, 'Ada', 'applying', ${claim},
        '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'
      )
    `;
    yield* insert("proposal-base", "base.txt");
    yield* insert("proposal-human", "human.txt");
    yield* openFreshDraftStore;
    const [base] = yield* sql<{ status: string }>`
      SELECT status FROM exodus_draft_proposals WHERE proposal_id = 'proposal-base'
    `;
    const [human] = yield* sql<{ status: string }>`
      SELECT status FROM exodus_draft_proposals WHERE proposal_id = 'proposal-human'
    `;
    expect(base?.status).toBe("pending");
    expect(human?.status).toBe("stale");
    expect(yield* fs.readFileString(path.join(cwd, "base.txt"))).toBe("base\n");
    expect(yield* fs.readFileString(path.join(cwd, "human.txt"))).toBe("human\n");
  }).pipe(Effect.provide(draftPersistence)),
);

it.effect("one of two concurrent reviews claims the draft and the other does not write", () =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const cwd = yield* allowWorkspace;
    const file = path.join(cwd, "note.txt");
    yield* fs.writeFileString(file, "base\n");
    const proposal = yield* drafts.submit({
      resource: resource(cwd),
      baseDigest: yield* fileDigest(cwd, "note.txt"),
      content: "draft\n",
      authorKind: "user",
      authorLabel: "Ada",
    });
    const review = (decision: "apply" | "reject") =>
      drafts.review({ proposalId: proposal.proposalId, decision }).pipe(Effect.exit);
    const applyFiber = yield* Effect.forkChild(review("apply"));
    const rejectFiber = yield* Effect.forkChild(review("reject"));
    const applied = yield* Fiber.join(applyFiber);
    const rejected = yield* Fiber.join(rejectFiber);
    const [row] = yield* sql<{ status: string }>`
      SELECT status FROM exodus_draft_proposals WHERE proposal_id = ${proposal.proposalId}
    `;
    const text = yield* fs.readFileString(file);
    if (Exit.isSuccess(applied)) {
      expect(Exit.isFailure(rejected)).toBe(true);
      if (Exit.isFailure(rejected)) expect(rejected.cause).toBeDefined();
      expect(row?.status).toBe("applied");
      expect(text).toBe("draft\n");
    } else {
      expect(Exit.isSuccess(rejected)).toBe(true);
      expect(row?.status).toBe("rejected");
      expect(text).toBe("base\n");
    }
    const loser = Exit.isSuccess(applied) ? rejected : applied;
    expect(Exit.isFailure(loser)).toBe(true);
    if (Exit.isFailure(loser)) {
      expect(Cause.squash(loser.cause)).toMatchObject({ reason: "not_pending" });
    }
  }).pipe(Effect.provide(draftPersistence)),
);

it.effect("two applies together leave a single applied draft", () =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* allowWorkspace;
    const file = path.join(cwd, "note.txt");
    yield* fs.writeFileString(file, "base\n");
    const proposal = yield* drafts.submit({
      resource: resource(cwd),
      baseDigest: yield* fileDigest(cwd, "note.txt"),
      content: "draft\n",
      authorKind: "bot",
      authorLabel: "Ada",
    });
    const review = drafts
      .review({ proposalId: proposal.proposalId, decision: "apply" })
      .pipe(Effect.exit);
    const firstFiber = yield* Effect.forkChild(review);
    const secondFiber = yield* Effect.forkChild(review);
    const first = yield* Fiber.join(firstFiber);
    const second = yield* Fiber.join(secondFiber);
    const wins = [first, second].filter(Exit.isSuccess);
    const losses = [first, second].filter(Exit.isFailure);
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);
    expect(Cause.squash(losses[0]!.cause)).toMatchObject({ reason: "not_pending" });
    expect(yield* fs.readFileString(file)).toBe("draft\n");
  }).pipe(Effect.provide(draftPersistence)),
);

const applyPatch = (source: string, patch: string) =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* allowWorkspace;
    const file = path.join(cwd, "note.txt");
    yield* fs.writeFileString(file, source);
    const proposal = yield* drafts.submit({
      resource: resource(cwd),
      baseDigest: yield* fileDigest(cwd, "note.txt"),
      patch,
      authorKind: "bot",
      authorLabel: "Ada",
    });
    return {
      file,
      result: yield* drafts
        .review({ proposalId: proposal.proposalId, decision: "apply" })
        .pipe(Effect.exit),
      text: yield* fs.readFileString(file),
    };
  });

it.effect("adds and removes a trailing newline exactly", () =>
  Effect.gen(function* () {
    const added = yield* applyPatch(
      "hello",
      [
        "--- a/note.txt",
        "+++ b/note.txt",
        "@@ -1 +1 @@",
        "-hello",
        "\\ No newline at end of file",
        "+hello",
      ].join("\n"),
    );
    expect(Exit.isSuccess(added.result)).toBe(true);
    expect(added.text).toBe("hello\n");
    const removed = yield* applyPatch(
      "hello\n",
      [
        "--- a/note.txt",
        "+++ b/note.txt",
        "@@ -1 +1 @@",
        "-hello",
        "+hello",
        "\\ No newline at end of file",
      ].join("\n"),
    );
    expect(Exit.isSuccess(removed.result)).toBe(true);
    expect(removed.text).toBe("hello");
  }).pipe(Effect.provide(draftPersistence)),
);

it.effect("rejects a multi-file patch, a bad hunk count, and a patch that does not match", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const multi = yield* applyPatch(
      "base\n",
      [
        "--- a/one",
        "+++ b/one",
        "@@ -1 +1 @@",
        "-base",
        "+next",
        "--- a/two",
        "+++ b/two",
        "@@ -1 +1 @@",
        "-c",
        "+d",
      ].join("\n"),
    );
    expect(Exit.isFailure(multi.result)).toBe(true);
    if (Exit.isFailure(multi.result)) {
      expect(Cause.squash(multi.result.cause)).toMatchObject({ reason: "write_failed" });
    }
    expect(multi.text).toBe("base\n");
    const counted = yield* applyPatch(
      "only\n",
      ["--- a/note.txt", "+++ b/note.txt", "@@ -1,2 +1,1 @@", "-only", "+new"].join("\n"),
    );
    expect(Exit.isFailure(counted.result)).toBe(true);
    expect(counted.text).toBe("only\n");
    const mismatched = yield* applyPatch(
      "base\n",
      ["--- a/note.txt", "+++ b/note.txt", "@@ -1 +1 @@", "-other", "+new"].join("\n"),
    );
    expect(Exit.isFailure(mismatched.result)).toBe(true);
    if (Exit.isFailure(mismatched.result)) {
      expect(Cause.squash(mismatched.result.cause)).toMatchObject({ reason: "write_failed" });
    }
    expect(mismatched.text).toBe("base\n");
    expect(yield* fs.readFileString(multi.file)).toBe("base\n");
  }).pipe(Effect.provide(draftPersistence)),
);

it.effect("applies a deleted line that starts with ---", () =>
  Effect.gen(function* () {
    const applied = yield* applyPatch(
      "keep\n--- gone\n",
      ["--- a/note.txt", "+++ b/note.txt", "@@ -1,2 +1,1 @@", " keep", "---- gone"].join("\n"),
    );
    expect(Exit.isSuccess(applied.result)).toBe(true);
    expect(applied.text).toBe("keep\n");
  }).pipe(Effect.provide(draftPersistence)),
);

it.effect("inserts a zero-length hunk after the named old line", () =>
  Effect.gen(function* () {
    const source = "a\nb\nc\n";
    const start = yield* applyPatch(
      source,
      ["--- a/note.txt", "+++ b/note.txt", "@@ -0,0 +1 @@", "+X"].join("\n"),
    );
    expect(Exit.isSuccess(start.result)).toBe(true);
    expect(start.text).toBe("X\na\nb\nc\n");
    const middle = yield* applyPatch(
      source,
      ["--- a/note.txt", "+++ b/note.txt", "@@ -1,0 +2 @@", "+X"].join("\n"),
    );
    expect(Exit.isSuccess(middle.result)).toBe(true);
    expect(middle.text).toBe("a\nX\nb\nc\n");
    const end = yield* applyPatch(
      source,
      ["--- a/note.txt", "+++ b/note.txt", "@@ -3,0 +4 @@", "+X"].join("\n"),
    );
    expect(Exit.isSuccess(end.result)).toBe(true);
    expect(end.text).toBe("a\nb\nc\nX\n");
  }).pipe(Effect.provide(draftPersistence)),
);

it.effect(
  "reconciles an unresolved claim on the same store without marking an unreadable file stale",
  () =>
    Effect.gen(function* () {
      const drafts = yield* DraftProposalStore.DraftProposalStore;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const cwd = yield* allowWorkspace;
      yield* fs.writeFileString(path.join(cwd, "base.txt"), "base\n");
      yield* fs.writeFileString(path.join(cwd, "human.txt"), "human\n");
      const baseDigest = yield* fileDigest(cwd, "base.txt");
      const claim = "a".repeat(64);
      const insert = (proposalId: string, relativePath: string) => sql`
      INSERT INTO exodus_draft_proposals (
        proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
        base_digest, patch, content, author_kind, author_bot_id, author_label, status, claim_digest,
        created_at, updated_at
      ) VALUES (
        ${proposalId}, 'env-be11', 'workspace_file', 'project-be11', ${relativePath}, ${cwd},
        NULL, ${baseDigest}, NULL, 'draft\n', 'user', NULL, 'Ada', 'applying', ${claim},
        '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'
      )
    `;
      yield* insert("proposal-unread", "missing.txt");
      yield* insert("proposal-conflict", "human.txt");
      const unread = yield* drafts
        .review({ proposalId: "proposal-unread", decision: "apply" })
        .pipe(Effect.flip);
      expect(unread.reason).toBe("write_failed");
      expect(yield* proposalStatus(drafts, "proposal-unread")).toBe("applying");
      const conflict = yield* drafts
        .review({ proposalId: "proposal-conflict", decision: "apply" })
        .pipe(Effect.flip);
      expect(conflict.reason).toBe("stale");
      expect(yield* fs.readFileString(path.join(cwd, "human.txt"))).toBe("human\n");
      expect(yield* proposalStatus(drafts, "proposal-conflict")).toBe("stale");
    }).pipe(Effect.provide(draftPersistence)),
);

it.effect("a stale recovery cannot clear a claim a newer apply already holds", () =>
  Effect.gen(function* () {
    const recoveryEntered = yield* Deferred.make<void>();
    const recoveryProceed = yield* Deferred.make<void>();
    const writeEntered = yield* Deferred.make<void>();
    const writeProceed = yield* Deferred.make<void>();
    yield* Effect.addFinalizer(() =>
      Effect.all(
        [Deferred.succeed(recoveryProceed, undefined), Deferred.succeed(writeProceed, undefined)],
        { discard: true },
      ).pipe(Effect.ignore),
    );
    let contained = false;
    const pauseRecovery = Layer.effect(
      WorkspaceFileSystem.WorkspaceFileSystem,
      Effect.gen(function* () {
        const real = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        return WorkspaceFileSystem.WorkspaceFileSystem.of({
          getMetadata: (input) => real.getMetadata(input),
          openBoundedBytes: (input) => real.openBoundedBytes(input),
          readFile: (input) => real.readFile(input),
          containWriteTarget: (input) =>
            Effect.gen(function* () {
              if (!contained) {
                contained = true;
                yield* Deferred.succeed(recoveryEntered, undefined);
                yield* Deferred.await(recoveryProceed);
              }
              return yield* real.containWriteTarget(input);
            }),
          writeFile: (input) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(writeEntered, undefined);
              yield* Deferred.await(writeProceed);
              return yield* real.writeFile(input);
            }),
        });
      }),
    );
    return yield* Effect.gen(function* () {
      const drafts = yield* DraftProposalStore.DraftProposalStore;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const cwd = yield* allowWorkspace;
      yield* fs.writeFileString(path.join(cwd, "note.txt"), "base\n");
      yield* fs.writeFileString(path.join(cwd, "next.txt"), "draft\n");
      const baseDigest = yield* fileDigest(cwd, "note.txt");
      const claim = yield* fileDigest(cwd, "next.txt");
      yield* sql`
        INSERT INTO exodus_draft_proposals (
          proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
          base_digest, patch, content, author_kind, author_bot_id, author_label, status, claim_digest,
          created_at, updated_at
        ) VALUES (
          'proposal-stale-recovery', 'env-be11', 'workspace_file', 'project-be11', 'note.txt', ${cwd},
          NULL, ${baseDigest}, NULL, 'draft\n', 'user', NULL, 'Ada', 'applying', ${claim},
          '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z'
        )
      `;
      const recovering = yield* Effect.forkChild(
        drafts
          .review({ proposalId: "proposal-stale-recovery", decision: "reject" })
          .pipe(Effect.exit),
      );
      yield* Deferred.await(recoveryEntered);
      const applying = yield* Effect.forkChild(
        drafts
          .review({ proposalId: "proposal-stale-recovery", decision: "apply" })
          .pipe(Effect.exit),
      );
      yield* Deferred.await(writeEntered);
      const [held] = yield* sql<{ status: string; claimDigest: string | null }>`
        SELECT status, claim_digest AS claimDigest
        FROM exodus_draft_proposals WHERE proposal_id = 'proposal-stale-recovery'
      `;
      expect(held?.status).toBe("applying");
      expect(held?.claimDigest).toBe(claim);
      expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("base\n");
      yield* Deferred.succeed(recoveryProceed, undefined);
      const recovered = yield* Fiber.join(recovering);
      expect(Exit.isFailure(recovered)).toBe(true);
      if (Exit.isFailure(recovered)) {
        expect(Cause.squash(recovered.cause)).toMatchObject({ reason: "write_failed" });
      }
      const [after] = yield* sql<{ status: string; claimDigest: string | null }>`
        SELECT status, claim_digest AS claimDigest
        FROM exodus_draft_proposals WHERE proposal_id = 'proposal-stale-recovery'
      `;
      expect(after?.status).toBe("applying");
      expect(after?.claimDigest).toBe(claim);
      const rejecting = yield* drafts
        .review({ proposalId: "proposal-stale-recovery", decision: "reject" })
        .pipe(Effect.exit);
      expect(Exit.isFailure(rejecting)).toBe(true);
      if (Exit.isFailure(rejecting)) {
        expect(Cause.squash(rejecting.cause)).toMatchObject({ reason: "not_pending" });
      }
      expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("base\n");
      yield* Deferred.succeed(writeProceed, undefined);
      const applied = yield* Fiber.join(applying);
      expect(Exit.isSuccess(applied)).toBe(true);
      expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("draft\n");
      const [row] = yield* sql<{ status: string; updatedAt: string; claimRevision: string | null }>`
        SELECT status, updated_at AS updatedAt, claim_revision AS claimRevision
        FROM exodus_draft_proposals WHERE proposal_id = 'proposal-stale-recovery'
      `;
      expect(row?.status).toBe("applied");
      expect(row?.updatedAt.includes("#")).toBe(false);
      expect(row?.claimRevision?.includes("#")).toBe(true);
    }).pipe(Effect.provide(draftPersistenceWithWriter(pauseRecovery)));
  }),
);

it.effect("a second reject does not reopen a claim whose write is still in progress", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const proceed = yield* Deferred.make<void>();
    yield* Effect.addFinalizer(() => Deferred.succeed(proceed, undefined).pipe(Effect.ignore));
    const pauseWrite = Layer.effect(
      WorkspaceFileSystem.WorkspaceFileSystem,
      Effect.gen(function* () {
        const real = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        return WorkspaceFileSystem.WorkspaceFileSystem.of({
          getMetadata: (input) => real.getMetadata(input),
          openBoundedBytes: (input) => real.openBoundedBytes(input),
          readFile: (input) => real.readFile(input),
          containWriteTarget: (input) => real.containWriteTarget(input),
          writeFile: (input) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(proceed);
              return yield* real.writeFile(input);
            }),
        });
      }),
    );
    return yield* Effect.gen(function* () {
      const drafts = yield* DraftProposalStore.DraftProposalStore;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const cwd = yield* allowWorkspace;
      const file = path.join(cwd, "note.txt");
      yield* fs.writeFileString(file, "base\n");
      const proposal = yield* drafts.submit({
        resource: resource(cwd),
        baseDigest: yield* fileDigest(cwd, "note.txt"),
        content: "draft\n",
        authorKind: "user",
        authorLabel: "Ada",
      });
      const applying = yield* Effect.forkChild(
        drafts.review({ proposalId: proposal.proposalId, decision: "apply" }).pipe(Effect.exit),
      );
      yield* Deferred.await(entered);
      const rejected = yield* drafts
        .review({ proposalId: proposal.proposalId, decision: "reject" })
        .pipe(Effect.flip);
      expect(rejected).toMatchObject({ reason: "not_pending" });
      const [held] = yield* sql<{ status: string }>`
        SELECT status FROM exodus_draft_proposals WHERE proposal_id = ${proposal.proposalId}
      `;
      expect(held?.status).toBe("applying");
      expect(yield* fs.readFileString(file)).toBe("base\n");
      yield* Deferred.succeed(proceed, undefined);
      const applied = yield* Fiber.join(applying);
      expect(Exit.isSuccess(applied)).toBe(true);
      expect(yield* fs.readFileString(file)).toBe("draft\n");
      const [row] = yield* sql<{ status: string }>`
        SELECT status FROM exodus_draft_proposals WHERE proposal_id = ${proposal.proposalId}
      `;
      expect(row?.status).toBe("applied");
    }).pipe(Effect.provide(draftPersistenceWithWriter(pauseWrite)));
  }),
);

it.effect(
  "does not record a rejected CAS as applied when a later editor saved identical bytes",
  () =>
    Effect.gen(function* () {
      const writeEntered = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() => Deferred.succeed(resume, undefined));
      const pauseWrite = Layer.effect(
        WorkspaceFileSystem.WorkspaceFileSystem,
        Effect.gen(function* () {
          const real = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          return WorkspaceFileSystem.WorkspaceFileSystem.of({
            ...real,
            writeFile: (input) =>
              Deferred.succeed(writeEntered, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.andThen(real.writeFile(input)),
              ),
          });
        }),
      );
      yield* Effect.gen(function* () {
        const drafts = yield* DraftProposalStore.DraftProposalStore;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* allowWorkspace;
        const file = path.join(cwd, "note.txt");
        yield* fs.writeFileString(file, "base\n");
        const proposal = yield* drafts.submit({
          resource: resource(cwd),
          baseDigest: yield* fileDigest(cwd, "note.txt"),
          content: "same edit\n",
          authorKind: "user",
          authorLabel: "Ada",
        });
        const applying = yield* Effect.forkChild(
          drafts.review({ proposalId: proposal.proposalId, decision: "apply" }).pipe(Effect.exit),
        );
        yield* Deferred.await(writeEntered);
        yield* fs.writeFileString(file, "same edit\n");
        yield* Deferred.succeed(resume, undefined);
        const rejected = yield* Fiber.join(applying);
        expect(Exit.isFailure(rejected)).toBe(true);
        if (Exit.isFailure(rejected))
          expect(Cause.squash(rejected.cause)).toMatchObject({ reason: "stale" });
        expect(yield* proposalStatus(drafts, proposal.proposalId)).toBe("stale");
        expect(yield* fs.readFileString(file)).toBe("same edit\n");
      }).pipe(Effect.provide(draftPersistenceWithWriter(pauseWrite)));
    }),
);
