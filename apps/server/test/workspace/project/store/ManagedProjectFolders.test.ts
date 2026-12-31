import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { VcsProcessSpawnError, VcsProcessTimeoutError } from "@exodus/contracts/workspace";
import * as HostProcess from "@exodus/shared/HostProcess";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";
import * as Scope from "effect/Scope";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as GitManager from "../../../../src/workspace/source-control/git/workflows/GitManager.ts";
import * as GitWorkflow from "../../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as RuntimeLayer from "../../../../src/composition/runtime/runtimeLayer.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import * as ProcessRunner from "../../../../src/platform/process/processRunner.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as GitVcsDriver from "../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProcess from "../../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as WorkspacePaths from "../../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as ProjectEnrichmentService from "../../../../src/workspace/project/store/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../../../src/workspace/project/store/ProjectFaviconResolver.ts";
import * as ProjectService from "../../../../src/workspace/project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";

const layerGitWorkflow = (vcsProcess?: Layer.Layer<VcsProcess.VcsProcess>) =>
  GitWorkflow.layer.pipe(
    Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(vcsProcess ?? VcsProcess.layer))),
    Layer.provide(Layer.mock(GitManager.GitManager)({})),
  );

const layerEnrichment = ProjectEnrichmentService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Effect.succeed(null),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    ),
  ),
);

const layerRealGit = GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer));

interface HarnessOptions {
  readonly vcsProcess?: Layer.Layer<VcsProcess.VcsProcess>;
  readonly git?: typeof layerRealGit;
  readonly projects?: (
    real: ProjectService.ProjectService["Service"],
  ) => ProjectService.ProjectService["Service"];
}

const layer = (baseDir: string, options?: HarnessOptions) =>
  ManagedProjectFolders.layer.pipe(
    Layer.provide(
      options?.projects === undefined
        ? Layer.empty
        : Layer.effect(
            ProjectService.ProjectService,
            ProjectService.ProjectService.pipe(Effect.map(options.projects)),
          ),
    ),
    Layer.provideMerge(RuntimeLayer.layerProjectService),
    Layer.provideMerge(layerEnrichment),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(layerGitWorkflow(options?.vcsProcess)),
    Layer.provideMerge(options?.git ?? layerRealGit),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const withScratch = <A, E>(
  body: (input: {
    readonly baseDir: string;
  }) => Effect.Effect<
    A,
    E,
    | ManagedProjectFolders.ManagedProjectFolders
    | ProjectService.ProjectService
    | NodeServices.NodeServices
    | Scope.Scope
  >,
  options?: HarnessOptions,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-managed-folders-" });
    return yield* body({ baseDir }).pipe(Effect.provide(layer(baseDir, options)));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const git = (cwd: string, args: ReadonlyArray<string>) =>
  ProcessRunner.ProcessRunner.pipe(
    Effect.flatMap((runner) => runner.run({ command: "git", args: ["-C", cwd, ...args] })),
    Effect.provide(ProcessRunner.layer),
  );

const requireRoot = Effect.gen(function* () {
  const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
  return Option.getOrThrow(yield* scratch.scratchRoot);
});

it.effect("places scratch beside the checkout when the data dir sits inside Git", () => {
  const warnings: string[] = [];
  const logger = Logger.make(({ logLevel, message }) => {
    if (logLevel === "Warn") warnings.push(String(message));
  });
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sandbox = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-scratch-repo-" });
    const checkout = path.join(sandbox, "checkout");
    yield* fileSystem.makeDirectory(checkout);
    yield* git(checkout, ["init", "--quiet"]);
    const baseDir = path.join(checkout, ".exodus");
    yield* fileSystem.makeDirectory(baseDir);
    yield* Effect.gen(function* () {
      const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
      const root = Option.getOrThrow(yield* scratch.scratchRoot);
      assert.equal(path.basename(path.dirname(root)), ".exodus-scratch");
      assert.equal(path.dirname(path.dirname(root)), sandbox);
      assert.notEqual(path.basename(root), ".exodus-scratch");
      const createdRoot = yield* scratch.ensureScratchRoot;
      assert.equal(createdRoot, root);
      assert.isFalse(root === checkout || root.startsWith(`${checkout}${path.sep}`));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(layer(baseDir), Logger.layer([logger], { mergeWithExisting: false })),
      ),
    );
    assert.equal(warnings.length, 0);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
});

const scratchRootFor = (baseDir: string) =>
  Effect.gen(function* () {
    const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
    return Option.getOrThrow(yield* scratch.scratchRoot);
  }).pipe(Effect.provide(layer(baseDir)));

const initCheckout = (parent: string, name: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const checkout = path.join(parent, name);
    const baseDir = path.join(checkout, ".exodus");
    yield* fileSystem.makeDirectory(baseDir, { recursive: true });
    yield* git(checkout, ["init", "--quiet"]);
    return { checkout, baseDir };
  });

it.effect("keeps two Exodus homes that share a parent on different scratch roots", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sandbox = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-scratch-homes-" });
    const left = yield* initCheckout(sandbox, "repo-a");
    const right = yield* initCheckout(sandbox, "repo-b");
    const rootA = yield* scratchRootFor(left.baseDir);
    const rootB = yield* scratchRootFor(right.baseDir);

    assert.notEqual(rootA, rootB);
    assert.equal(path.dirname(rootA), path.dirname(rootB));
    assert.equal(path.basename(path.dirname(rootA)), ".exodus-scratch");
    assert.equal(path.dirname(path.dirname(rootA)), sandbox);
    for (const root of [rootA, rootB]) {
      for (const checkout of [left.checkout, right.checkout]) {
        assert.isFalse(root === checkout || root.startsWith(`${checkout}${path.sep}`));
      }
    }

    const shared = yield* initCheckout(sandbox, "shared");
    const homeA = path.join(shared.checkout, "home-a");
    const homeB = path.join(shared.checkout, "home-b");
    yield* fileSystem.makeDirectory(homeA);
    yield* fileSystem.makeDirectory(homeB);
    const sharedA = yield* scratchRootFor(homeA);
    const sharedB = yield* scratchRootFor(homeB);
    assert.notEqual(sharedA, sharedB);
    assert.equal(path.dirname(sharedA), path.dirname(sharedB));
    assert.isFalse(sharedA.startsWith(`${shared.checkout}${path.sep}`));
    assert.isFalse(sharedB.startsWith(`${shared.checkout}${path.sep}`));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("uses a private user directory when the checkout parent is not writable", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sandbox = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-scratch-unwritable-" });
    yield* Effect.addFinalizer(() => fileSystem.chmod(sandbox, 0o755).pipe(Effect.ignore));
    const { checkout, baseDir } = yield* initCheckout(sandbox, "checkout");
    const privateHome = path.join(sandbox, "user-home");
    yield* fileSystem.makeDirectory(privateHome);
    yield* fileSystem.chmod(sandbox, 0o555);

    const created = yield* Effect.gen(function* () {
      const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
      const ensured = yield* scratch.ensureScratchRoot;
      const root = Option.getOrThrow(yield* scratch.scratchRoot);
      return {
        ensured,
        root,
      };
    }).pipe(
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.HomeDirectory, privateHome),
    );

    const relative = path.relative(privateHome, created.root);
    assert.isFalse(relative.startsWith("..") || path.isAbsolute(relative));
    assert.equal(
      relative.split(path.sep).slice(0, 2).join(path.sep),
      path.join(".exodus-release", "no-project"),
    );
    assert.isFalse(created.root === checkout || created.root.startsWith(`${checkout}${path.sep}`));
    assert.isFalse(yield* fileSystem.exists(path.join(sandbox, ".exodus-scratch")));
    assert.equal(created.ensured, created.root);
    assert.isTrue(yield* fileSystem.exists(created.root));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "falls through to the private home when the first scratch directory already exists and is unusable",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sandbox = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-scratch-readonly-" });
      const { checkout, baseDir } = yield* initCheckout(sandbox, "checkout");
      const canonical = yield* fileSystem.realPath(baseDir);
      const beside = path.join(
        sandbox,
        ".exodus-scratch",
        ManagedProjectFolders.scratchHomeScope(canonical),
      );
      yield* fileSystem.makeDirectory(beside, { recursive: true });
      yield* Effect.addFinalizer(() => fileSystem.chmod(beside, 0o755).pipe(Effect.ignore));
      yield* fileSystem.chmod(beside, 0o555);
      const privateHome = path.join(sandbox, "user-home");
      yield* fileSystem.makeDirectory(privateHome);

      const created = yield* Effect.gen(function* () {
        const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
        const ensured = yield* scratch.ensureScratchRoot;
        const root = Option.getOrThrow(yield* scratch.scratchRoot);
        return {
          ensured,
          root,
        };
      }).pipe(
        Effect.provide(layer(baseDir)),
        Effect.provideService(HostProcess.HomeDirectory, privateHome),
      );

      const relative = path.relative(privateHome, created.root);
      assert.isFalse(relative.startsWith("..") || path.isAbsolute(relative));
      assert.equal(
        relative.split(path.sep).slice(0, 2).join(path.sep),
        path.join(".exodus-release", "no-project"),
      );
      assert.isFalse(created.root.startsWith(`${beside}${path.sep}`) || created.root === beside);
      assert.isFalse(
        created.root === checkout || created.root.startsWith(`${checkout}${path.sep}`),
      );
      assert.equal(created.ensured, created.root);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("offers a Scratch folder when Git is not installed", () =>
  withScratch(
    ({ baseDir }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        assert.equal(yield* requireRoot, path.resolve(baseDir, "scratch"));
      }),
    {
      vcsProcess: Layer.succeed(VcsProcess.VcsProcess, {
        run: (input) =>
          Effect.fail(
            new VcsProcessSpawnError({
              operation: input.operation,
              command: input.command,
              cwd: input.cwd,
              cause: PlatformError.systemError({
                _tag: "NotFound",
                module: "ChildProcess",
                method: "spawn",
                syscall: `spawn ${input.command}`,
              }),
            }),
          ),
      }),
    },
  ),
);

it.effect("offers the Scratch folder once a Git check that timed out is asked again", () =>
  withScratch(
    ({ baseDir }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
        assert.isTrue(Option.isNone(yield* scratch.scratchRoot));
        assert.equal(yield* requireRoot, path.resolve(baseDir, "scratch"));
      }),
    {
      vcsProcess: Layer.effect(
        VcsProcess.VcsProcess,
        Effect.map(VcsProcess.make, (real) => {
          let timedOut = false;
          return VcsProcess.VcsProcess.of({
            run: (input) =>
              Effect.suspend(() => {
                if (timedOut) return real.run(input);
                timedOut = true;
                return Effect.fail(
                  new VcsProcessTimeoutError({
                    operation: input.operation,
                    command: input.command,
                    cwd: input.cwd,
                    timeoutMs: 5_000,
                  }),
                );
              }),
          });
        }),
      ).pipe(
        Layer.provide(ProcessRunner.layer),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    },
  ),
);

it.effect(
  "ensures one Scratch root without creating any pseudo-project, even under concurrent requests",
  () =>
    withScratch(() =>
      Effect.gen(function* () {
        const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
        const projects = yield* ProjectService.ProjectService;
        const racers = yield* Effect.all(
          Array.from({ length: 8 }, () => scratch.ensureScratchRoot),
          { concurrency: "unbounded" },
        );
        const again = yield* scratch.ensureScratchRoot;
        assert.deepEqual(new Set(racers), new Set([again]));

        const snapshot = yield* projects.snapshot;
        assert.lengthOf(snapshot.projects, 0);
      }),
    ),
);

it.effect("recreates the Scratch folder after it is deleted", () =>
  withScratch(() =>
    Effect.gen(function* () {
      const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* scratch.ensureScratchRoot;
      yield* fileSystem.remove(root, { recursive: true });

      assert.equal(yield* scratch.ensureScratchRoot, root);
      assert.isTrue(yield* fileSystem.exists(root));

      yield* fileSystem.remove(root, { recursive: true });
      const folder = yield* scratch.folderForThread({
        projectId: null,
        threadId: ThreadId.make("thread-after-delete"),
        text: "Still works",
      });
      assert.isTrue(yield* fileSystem.exists(Option.getOrThrow(folder)));
    }),
  ),
);

it.effect("gives each Scratch thread its own folder, named from its message", () =>
  withScratch(() =>
    Effect.gen(function* () {
      const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.realPath(yield* scratch.ensureScratchRoot);
      const text = "Convert these PNGs to WebP, please!";
      const first = Option.getOrThrow(
        yield* scratch.folderForThread({
          projectId: null,
          threadId: ThreadId.make("thread:a:0123456789abcdef"),
          text,
        }),
      );
      const second = Option.getOrThrow(
        yield* scratch.folderForThread({
          projectId: null,
          threadId: ThreadId.make("thread:b:0123456789abcdef"),
          text,
        }),
      );

      const third = Option.getOrThrow(
        yield* scratch.folderForThread({
          projectId: null,
          threadId: ThreadId.make("thread:b0123456789abcdef"),
          text,
        }),
      );

      assert.equal(new Set([first, second, third]).size, 3);
      for (const folder of [first, second, third]) {
        assert.equal(path.dirname(folder), root);
        assert.match(path.basename(folder), /^\d{4}-\d{2}-\d{2}-convert-these-pngs-to-webp-/);
        assert.isTrue(yield* fileSystem.exists(folder));
      }

      const pasted = Option.getOrThrow(
        yield* scratch.folderForThread({
          projectId: null,
          threadId: ThreadId.make("thread-pasted"),
          text: `${"word ".repeat(10_000)}../../etc`,
        }),
      );
      assert.equal(path.dirname(pasted), root);
      assert.isAtMost(path.basename(pasted).length, 80);

      const accented = Option.getOrThrow(
        yield* scratch.folderForThread({
          projectId: null,
          threadId: ThreadId.make("thread-diacritics"),
          text: "tìm kiếm skill",
        }),
      );
      assert.match(path.basename(accented), /^\d{4}-\d{2}-\d{2}-tim-kiem-skill-/);
    }),
  ),
);

it.effect("pins canonical Scratch children through a configured ancestor alias", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sandbox = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const actual = path.join(sandbox, "actual");
    const alias = path.join(sandbox, "ancestor-alias");
    yield* fs.makeDirectory(actual);
    // Windows hosts without symlink privilege still exercise canonical allocation;
    // the alias and leaf-link negatives also run on native macOS and Linux.
    if (symlinksSupported) yield* fs.symlink(actual, alias);
    const baseDir = path.join(symlinksSupported ? alias : actual, "home");
    yield* fs.makeDirectory(baseDir);
    yield* Effect.gen(function* () {
      const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
      const lexicalRoot = yield* folders.ensureScratchRoot;
      const realRoot = yield* fs.realPath(lexicalRoot);
      const child = Option.getOrThrow(
        yield* folders.folderForThread({
          projectId: null,
          threadId: ThreadId.make("thread-ancestor-alias"),
          text: "Note",
        }),
      );
      assert.equal(child, yield* fs.realPath(child));
      assert.equal(path.dirname(child), realRoot);
      if (symlinksSupported) {
        assert.notEqual(realRoot, lexicalRoot);
        yield* fs.remove(lexicalRoot, { recursive: true });
        const unrelated = path.join(sandbox, "unrelated");
        yield* fs.makeDirectory(unrelated);
        yield* fs.symlink(unrelated, lexicalRoot);
        const rejected = yield* Effect.flip(
          folders.folderForThread({
            projectId: null,
            threadId: ThreadId.make("thread-invalid-root-link"),
            text: "Note",
          }),
        );
        assert.equal(rejected._tag, "ScratchFolderError");
        assert.deepEqual(yield* fs.readDirectory(unrelated), []);
      }
    }).pipe(Effect.provide(layer(baseDir)));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("leaves threads in real projects alone", () =>
  withScratch(() =>
    Effect.gen(function* () {
      const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* scratch.ensureScratchRoot;

      const folder = yield* scratch.folderForThread({
        projectId: ProjectId.make("project:other"),
        threadId: ThreadId.make("thread-other"),
        text: "Hello",
      });
      assert.isTrue(Option.isNone(folder));
      assert.deepEqual(yield* fileSystem.readDirectory(yield* requireRoot), []);
    }),
  ),
);

it.effect("rejects external user projects inside baseDir while keeping scratch native", () =>
  withScratch(({ baseDir }) =>
    Effect.gen(function* () {
      const scratch = yield* ManagedProjectFolders.ManagedProjectFolders;
      const projects = yield* ProjectService.ProjectService;
      const path = yield* Path.Path;

      // Native scratch works without creating any project row.
      const root = yield* scratch.ensureScratchRoot;
      assert.equal(root, path.resolve(baseDir, "scratch"));

      // External user project pointing inside baseDir (e.g. secrets or state) is still rejected.
      const rejected = yield* Effect.flip(
        projects.create({
          commandId: CommandId.make("command:blocked-inside-basedir"),
          projectId: ProjectId.make("project:blocked-inside-basedir"),
          title: "Blocked",
          workspaceRoot: path.join(baseDir, "secrets"),
          createWorkspaceRootIfMissing: true,
        }),
      );
      assert.equal(rejected._tag, "ProjectInvalidError");
    }),
  ),
);

const GIT_IDENTITY_KEYS = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "EMAIL",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
] as const;

const withGitEnv = <A, E, R>(
  env: Partial<Record<(typeof GIT_IDENTITY_KEYS)[number], string>>,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const emptyConfig = yield* fileSystem.makeTempFileScoped({ prefix: "t3-gitconfig-" });
    const hostEnv: NodeJS.ProcessEnv = { ...(yield* HostProcess.Environment) };
    for (const key of GIT_IDENTITY_KEYS) delete hostEnv[key];
    return yield* effect.pipe(
      Effect.provideService(HostProcess.Environment, {
        ...hostEnv,
        GIT_CONFIG_GLOBAL: emptyConfig,
        GIT_CONFIG_NOSYSTEM: "1",
        ...env,
      }),
    );
  });

const TEST_IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@test.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@test.com",
};

const gitOutput = (cwd: string, args: ReadonlyArray<string>) =>
  git(cwd, args).pipe(Effect.map((result) => result.stdout.trim()));

it.effect("starts a named project as a committed repository, and suffixes a taken name", () =>
  withScratch(({ baseDir }) =>
    withGitEnv(
      TEST_IDENTITY,
      Effect.gen(function* () {
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const projects = yield* ProjectService.ProjectService;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = path.resolve(baseDir, "projects");
        assert.equal(folders.namedProjectsRoot, root);
        const attributes = path.join(baseDir, "crlf.gitattributes");
        const crlfConfig = path.join(baseDir, "crlf.gitconfig");
        yield* fileSystem.writeFileString(attributes, "* text=auto eol=crlf\n");
        yield* git(baseDir, ["config", "--file", crlfConfig, "core.safecrlf", "true"]);
        yield* git(baseDir, ["config", "--file", crlfConfig, "core.attributesFile", attributes]);
        (yield* HostProcess.Environment).GIT_CONFIG_GLOBAL = crlfConfig;

        const first = yield* folders.createNamedProject({ name: "Pinball Stats" });
        const second = yield* folders.createNamedProject({ name: "pinball stats" });

        assert.equal(first.workspaceRoot, path.join(root, "pinball-stats"));
        assert.equal(second.workspaceRoot, path.join(root, "pinball-stats-2"));
        assert.isUndefined(first.commitError);
        const project = Option.getOrThrow(yield* projects.getById(first.projectId));
        assert.equal(project.title, "Pinball Stats");
        assert.equal(project.workspaceRoot, first.workspaceRoot);

        const readme = yield* fileSystem.readFileString(
          path.join(first.workspaceRoot, "README.md"),
        );
        assert.include(readme, "# Pinball Stats");
        assert.include(readme, `src="assets/icon.svg"`);
        const icon = yield* fileSystem.readFileString(
          path.join(first.workspaceRoot, "assets", "icon.svg"),
        );
        assert.include(icon, ">PS</text>");
        assert.equal(
          yield* gitOutput(first.workspaceRoot, ["log", "--format=%s"]),
          "Initial commit",
        );
        assert.equal(
          yield* gitOutput(first.workspaceRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
          "main",
        );
        assert.equal(yield* gitOutput(first.workspaceRoot, ["status", "--porcelain"]), "");
      }),
    ),
  ),
);

it.effect("gives concurrent named projects with the same name distinct folders", () =>
  withScratch(() =>
    withGitEnv(
      TEST_IDENTITY,
      Effect.gen(function* () {
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const projects = yield* ProjectService.ProjectService;
        const created = yield* Effect.all(
          Array.from({ length: 4 }, () => folders.createNamedProject({ name: "Race" })),
          { concurrency: "unbounded" },
        );

        assert.equal(new Set(created.map((result) => result.workspaceRoot)).size, 4);
        assert.equal(new Set(created.map((result) => result.projectId)).size, 4);
        const snapshot = yield* projects.snapshot;
        for (const result of created) {
          assert.isTrue(
            snapshot.projects.some((project) => project.workspaceRoot === result.workspaceRoot),
          );
        }
      }),
    ),
  ),
);

it.effect("keeps a named project and reports why when Git cannot commit", () =>
  withScratch(({ baseDir }) =>
    withGitEnv(
      {},
      Effect.gen(function* () {
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const projects = yield* ProjectService.ProjectService;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.writeFileString(
          path.join(baseDir, "no-identity.gitconfig"),
          "[user]\n\tuseConfigOnly = true\n",
        );
        (yield* HostProcess.Environment).GIT_CONFIG_GLOBAL = path.join(
          baseDir,
          "no-identity.gitconfig",
        );

        const result = yield* folders.createNamedProject({ name: "No Identity" });

        assert.include(result.commitError ?? "", "no name or email");
        assert.isTrue(Option.isSome(yield* projects.getById(result.projectId)));
        assert.isTrue(yield* fileSystem.exists(path.join(result.workspaceRoot, "README.md")));
        assert.isTrue(yield* fileSystem.exists(path.join(result.workspaceRoot, ".git")));
      }),
    ),
  ),
);

it.effect("says Git is not installed when a named project cannot start Git", () =>
  withScratch(
    () =>
      Effect.gen(function* () {
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;

        const failure = yield* Effect.flip(folders.createNamedProject({ name: "T3Code Test" }));

        assert.strictEqual(
          failure.message,
          "Git isn't installed on this machine. Install Git to create a project.",
        );
      }),
    {
      git: GitVcsDriver.layer.pipe(
        Layer.provide(
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make(() =>
              Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "ChildProcess",
                  method: "spawn",
                  syscall: "spawn git",
                }),
              ),
            ),
          ),
        ),
      ),
    },
  ),
);

it.effect("keeps a folder that another project owns when the create conflicts", () =>
  withScratch(({ baseDir }) =>
    withGitEnv(
      TEST_IDENTITY,
      Effect.gen(function* () {
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const projects = yield* ProjectService.ProjectService;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const taken = path.join(folders.namedProjectsRoot, "taken");
        yield* fileSystem.makeDirectory(taken, { recursive: true });
        yield* projects.bootstrap({
          commandId: CommandId.make("command:owner"),
          projectId: ProjectId.make("project:owner"),
          title: "Owner",
          workspaceRoot: taken,
          createWorkspaceRootIfMissing: true,
          allowManagedNamedProject: true,
        });
        yield* fileSystem.remove(taken, { recursive: true });

        const failure = yield* Effect.flip(folders.createNamedProject({ name: "Taken" }));

        assert.equal(failure._tag, "NamedProjectCreateError");
        assert.equal(failure.message, "Failed to create the project.");
        assert.isTrue(yield* fileSystem.exists(path.join(taken, "README.md")));
        const owner = yield* projects.getByWorkspaceRoot(taken);
        assert.equal(Option.getOrThrow(owner).id, ProjectId.make("project:owner"));
        assert.deepEqual(yield* fileSystem.readDirectory(path.resolve(baseDir, "projects")), [
          "taken",
        ]);
      }),
    ),
  ),
);

it.effect("removes the folder when the project create is rejected for another reason", () =>
  withScratch(
    ({ baseDir }) =>
      withGitEnv(
        TEST_IDENTITY,
        Effect.gen(function* () {
          const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          const failure = yield* Effect.flip(folders.createNamedProject({ name: "Rejected" }));

          assert.equal(failure._tag, "NamedProjectCreateError");
          assert.deepEqual(yield* fileSystem.readDirectory(path.resolve(baseDir, "projects")), []);
        }),
      ),
    {
      projects: (real) =>
        ProjectService.ProjectService.of({
          ...real,
          create: (input) =>
            Effect.fail(
              new ProjectService.ProjectOperationError({
                operation: "dispatch-project-command",
                projectId: input.projectId,
                cause: "store unavailable",
              }),
            ),
        }),
    },
  ),
);

it.effect("removes the folder when the create is cancelled before the project exists", () =>
  Effect.gen(function* () {
    const scaffolding = yield* Deferred.make<void>();
    yield* withScratch(
      ({ baseDir }) =>
        Effect.gen(function* () {
          const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
          const projects = yield* ProjectService.ProjectService;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          const fiber = yield* folders
            .createNamedProject({ name: "Cancelled" })
            .pipe(Effect.forkChild);
          yield* Deferred.await(scaffolding);
          assert.deepEqual(yield* fileSystem.readDirectory(path.resolve(baseDir, "projects")), [
            "cancelled",
          ]);
          yield* Fiber.interrupt(fiber);

          assert.deepEqual(yield* fileSystem.readDirectory(path.resolve(baseDir, "projects")), []);
          assert.deepEqual((yield* projects.snapshot).projects, []);
        }),
      {
        git: Layer.mock(GitVcsDriver.GitVcsDriver)({
          readConfigValue: () => Effect.succeed(null),
          execute: () =>
            Deferred.succeed(scaffolding, undefined).pipe(Effect.andThen(Effect.never)),
        }),
      },
    );
  }),
);

it.effect(
  "does not re-enter ManagedProjectFolders.scratchRoot while probing Git repositoryRoot",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-managed-reentry-" });
      const reentryGuard = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        scratchRoot: Effect.die(
          "ManagedProjectFolders.scratchRoot must not be re-entered during repositoryRoot probe",
        ),
        namedProjectsRoot: path.join(baseDir, "projects"),
      });
      const cyclicGitWorkflow = layerGitWorkflow().pipe(Layer.provide(reentryGuard));
      const testLayer = ManagedProjectFolders.layer.pipe(
        Layer.provideMerge(RuntimeLayer.layerProjectService),
        Layer.provideMerge(layerEnrichment),
        Layer.provideMerge(WorkspacePaths.layer),
        Layer.provideMerge(cyclicGitWorkflow),
        Layer.provideMerge(layerRealGit),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerSettings.layerTest()),
        Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );
      const folders = yield* ManagedProjectFolders.ManagedProjectFolders.pipe(
        Effect.provide(testLayer),
      );
      assert.equal(Option.getOrThrow(yield* folders.scratchRoot), path.resolve(baseDir, "scratch"));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
