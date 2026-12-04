import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { DraftProposalRejectedError } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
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
          const real = yield* fs.realPath(path.resolve(cwd)).pipe(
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

it.effect("rejects a draft whose file changed and keeps the file", () =>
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
    const stale = yield* drafts.review({ proposalId: proposal.proposalId, decision: "apply" }).pipe(Effect.flip);
    expect(stale).toBeInstanceOf(DraftProposalRejectedError);
    expect(stale.reason).toBe("stale");
    expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("changed\n");
    const snapshot = Option.getOrUndefined(yield* Stream.runHead(drafts.subscribe()));
    expect(snapshot?.proposals.find((item) => item.proposalId === proposal.proposalId)?.status).toBe(
      "stale",
    );
  }).pipe(Effect.provide(DraftProposalStore.layer), Effect.provide(persistence)),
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
  }).pipe(Effect.provide(SpaceLayoutStore.layer), Effect.provide(persistence)),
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
  }).pipe(Effect.provide(DraftProposalStore.layer), Effect.provide(persistence)),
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
    expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("draft\n");
  }).pipe(Effect.provide(DraftProposalStore.layer), Effect.provide(persistence)),
);

it.effect("restores the file when the proposal update does not commit", () =>
  Effect.gen(function* () {
    const drafts = yield* DraftProposalStore.DraftProposalStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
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
    expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("base\n");
    const [row] = yield* sql<{ status: string }>`
      SELECT status FROM exodus_draft_proposals WHERE proposal_id = ${proposal.proposalId}
    `;
    expect(row?.status).toBe("pending");
  }).pipe(Effect.provide(DraftProposalStore.layer), Effect.provide(persistence)),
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
  }).pipe(Effect.provide(DraftProposalStore.layer), Effect.provide(persistence)),
);
