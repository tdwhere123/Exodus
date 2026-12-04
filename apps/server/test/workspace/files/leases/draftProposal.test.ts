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

const environment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(EnvironmentId.make("env-be11")),
  getDescriptor: Effect.die("unused"),
});

const files = WorkspaceFileSystem.layer.pipe(
  Layer.provide(Layer.mock(KnownWorkspaces.KnownWorkspaces)({ assertContains: () => Effect.void })),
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
