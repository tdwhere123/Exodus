import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { CheckpointRef } from "@exodus/contracts/protocol/identity";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as VcsProcess from "../../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as GitService from "../../../../src/workspace/source-control/git/GitService.ts";

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-git-service-",
});

const baseDeps = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const driverDeps = Layer.merge(layerServerConfig, VcsProcess.layer).pipe(
  Layer.provideMerge(baseDeps),
);

const gitServiceLayer = GitService.layer.pipe(Layer.provide(driverDeps));

it.layer(Layer.merge(driverDeps, gitServiceLayer))("GitService real repository contract", (it) => {
  it.effect(
    "provides unified workspace, repository guard, branch workflow, and checkpoint port ops",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const git = yield* GitService.GitService;
        const direct = yield* GitService.make;

        const emptyDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-empty-" });
        assert.strictEqual(yield* git.repositoryRoot(emptyDir), null);
        assert.strictEqual(yield* direct.currentBranch(emptyDir), null);

        const repoDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-repo-" });
        yield* git.initRepository({ cwd: repoDir, kind: "git" });
        yield* git.execute({
          operation: "GitService.test.configEmail",
          cwd: repoDir,
          args: ["config", "user.email", "test@example.com"],
        });
        yield* git.execute({
          operation: "GitService.test.configName",
          cwd: repoDir,
          args: ["config", "user.name", "Test User"],
        });
        yield* fs.writeFileString(path.join(repoDir, "README.md"), "initial\n");
        yield* git.stageFiles({ cwd: repoDir, filePaths: ["README.md"] });
        yield* git.commit(repoDir, "init commit", "");

        const root = yield* git.repositoryRoot(repoDir);
        assert.isString(root);
        const branch = yield* git.currentBranch(repoDir);
        assert.isNotNull(branch);
        assert.isTrue(yield* git.hasCommit({ cwd: repoDir, refName: "HEAD" }));

        const cp0 = CheckpointRef.make("exodus/cp-0");
        const cp1 = CheckpointRef.make("exodus/cp-1");
        yield* git.checkpoints.captureCheckpoint({ cwd: repoDir, checkpointRef: cp0 });

        yield* fs.writeFileString(path.join(repoDir, "README.md"), "updated\n");
        yield* git.checkpoints.captureCheckpoint({ cwd: repoDir, checkpointRef: cp1 });

        const diff = yield* git.checkpoints.diffCheckpoints({
          cwd: repoDir,
          fromCheckpointRef: cp0,
          toCheckpointRef: cp1,
          ignoreWhitespace: false,
        });
        assert.include(diff, "updated");

        assert.isTrue(
          yield* git.checkpoints.restoreCheckpoint({ cwd: repoDir, checkpointRef: cp0 }),
        );
        assert.strictEqual(yield* fs.readFileString(path.join(repoDir, "README.md")), "initial\n");
      }),
  );
});
