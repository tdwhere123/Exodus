import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@exodus/shared/HostProcess";
import { unsetInheritedGitRepositoryEnv } from "@exodus/shared/testing/gitRepositoryEnv";

class ReplayFixtureGitCommandError extends Schema.TaggedError<ReplayFixtureGitCommandError>()(
  "ReplayFixtureGitCommandError",
  {
    command: Schema.String,
    exitCode: Schema.Number,
  },
) {
  override get message(): string {
    return `${this.command} failed with exit ${this.exitCode}.`;
  }
}

function runGit(
  cwd: string,
  args: ReadonlyArray<string>,
): Effect.Effect<
  void,
  ReplayFixtureGitCommandError | PlatformError.PlatformError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const env = unsetInheritedGitRepositoryEnv(process.env, yield* HostProcess.Platform);
    const exitCode = yield* spawner.exitCode(
      ChildProcess.make("git", args, { cwd, env, extendEnv: true }),
    );
    if (Number(exitCode) !== 0) {
      return yield* new ReplayFixtureGitCommandError({
        command: `git ${args.join(" ")}`,
        exitCode: Number(exitCode),
      });
    }
  });
}

export type ReplayWorkspaceFiles = Readonly<Record<string, string>>;

const initializeCheckpointWorkspace = Effect.fn("initializeCheckpointWorkspace")(function* (
  cwd: string,
  fixtureName: string,
  files: ReplayWorkspaceFiles = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* runGit(cwd, ["init"]);
  yield* runGit(cwd, ["config", "user.name", "T3 Code Test"]);
  yield* runGit(cwd, ["config", "user.email", "t3code-test@example.com"]);
  yield* fs.writeFileString(path.join(cwd, "README.md"), `# ${fixtureName}\n`);
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(cwd, relativePath);
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, contents);
  }
  yield* runGit(cwd, ["add", "README.md", ...Object.keys(files)]);
  yield* runGit(cwd, ["commit", "-m", "initial"]);
});

const removeCheckpointWorkspaceEffect = Effect.fn("removeCheckpointWorkspace")(function* (
  cwd: string,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(cwd, { recursive: true });
});

const acquireCheckpointWorkspaceEffect = Effect.fn("checkpointWorkspace")(function* (
  fixtureName: string,
  files?: ReplayWorkspaceFiles,
) {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* Effect.acquireRelease(
    fs.makeTempDirectory({ prefix: `t3-orchestrator-v2-${fixtureName}-` }),
    (dir) => removeCheckpointWorkspaceEffect(dir).pipe(Effect.orDie),
  );
  yield* initializeCheckpointWorkspace(cwd, fixtureName, files);
  return cwd;
});

export const checkpointWorkspace = (fixtureName: string, files?: ReplayWorkspaceFiles) =>
  acquireCheckpointWorkspaceEffect(fixtureName, files).pipe(Effect.provide(NodeServices.layer));

const makeUnscopedCheckpointWorkspaceEffect = Effect.fn("makeCheckpointWorkspace")(function* (
  fixtureName: string,
  files?: ReplayWorkspaceFiles,
) {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectory({ prefix: `t3-orchestrator-v2-${fixtureName}-` });
  yield* initializeCheckpointWorkspace(cwd, fixtureName, files).pipe(
    Effect.onError(() => removeCheckpointWorkspaceEffect(cwd).pipe(Effect.ignore)),
  );
  return cwd;
});

export async function makeCheckpointWorkspace(
  fixtureName: string,
  files?: ReplayWorkspaceFiles,
): Promise<string> {
  return await Effect.runPromise(
    makeUnscopedCheckpointWorkspaceEffect(fixtureName, files).pipe(
      Effect.provide(NodeServices.layer),
    ),
  );
}
