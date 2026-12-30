import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  isolatedCliEnvironment,
  prepareManagedLaunch,
} from "../../../src/host/admission/managedLaunch.ts";
import { layer, PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { LinuxOperationScope } from "../../../src/platform/process/scope/agentScope.ts";
import {
  DesktopEngine,
  desktopEngine,
  makeDesktopOperationScope,
} from "../../../src/platform/process/scope/desktopOperationScope.ts";
import { desktopCheckout } from "../../../src/platform/process/scope/desktopWorkspace.ts";
import { linuxOperationScope } from "../../../src/platform/process/scope/linuxOperationScope.ts";
import { operationWorkspaceReservation } from "../../../src/workspace/files/leases/workspaceLease.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import { WorkspaceThreadRecords } from "../../../src/workspace/project/store/workspaceThreadPorts.ts";
import * as ProjectSetupScriptRunner from "../../../src/workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsDriver from "../../../src/workspace/source-control/git/driver/VcsDriver.ts";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as TerminalManager from "../../../src/workspace/terminal/Manager.ts";
import {
  assertActiveAdmission,
  assertIdleAdmission,
  assertWorkspaceReservation,
  containerExists,
  DESKTOP_TEST_MEMORY_BYTES,
  desktopPlatform,
  inspectContainerRunning,
  listOperationContainers,
  makeDesktopAdmissionLayer,
  makeDesktopGitHostLayer,
  prepareDesktopFixture,
  runDocker,
  TEMP_GIT_IDENTITY_ARGS,
} from "./desktopAdmission.testkit.ts";
import { layerAvailableHost } from "./resourceAdmission.testkit.ts";

const platform = HostProcess.Platform.defaultValue();
const admission = layer.pipe(Layer.provide(layerAvailableHost));

it.live("keeps bounded reads available and refuses uncontained host scripts before bootstrap", () =>
  Effect.gen(function* () {
    const broker = yield* PhysicalResourceAdmission;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const runId = "native-host";
    const denied = yield* Effect.flip(prepareManagedLaunch(broker, fs, path, { cwd, runId }));
    assert.equal(denied.reason, "containment_unavailable");
    const read = yield* broker.handle({
      cwd,
      runId,
      sessionId: "native",
      operationId: "read",
      workload: { kind: "bounded_read", maxBytes: 65536 },
      action: "reserve",
    });
    assert.equal(read.status, 204);
    assert.deepEqual((yield* SubscriptionRef.get(broker.snapshot)).operations, []);
  }).pipe(
    Effect.provide(admission.pipe(Layer.provideMerge(NodeServices.layer))),
    Effect.provideService(DesktopEngine, {
      command: "/nonexistent/exodus-test/docker",
      endpoint: "unused",
    }),
  ),
);

it.live.runIf(process.env.EXODUS_TEST_DESKTOP_ENGINE === "1")(
  "shares a single approved workspace across isolated PowerShell, Bash and Linux Git operations",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const engine =
        platform === "linux"
          ? { command: "/usr/bin/docker", endpoint: "unix:///var/run/docker.sock" }
          : yield* desktopEngine;
      assert.isDefined(engine);
      const env = isolatedCliEnvironment(yield* HostProcess.Environment);
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const cwd = path.join(home, "project with spaces");
      yield* fs.makeDirectory(cwd);
      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        const denied = yield* Effect.scoped(
          Effect.flip(prepareManagedLaunch(broker, fs, path, { cwd: home, runId: "home" })),
        );
        assert.equal(denied.reason, "linux_runtime_unavailable");
        const run = Effect.fn("DesktopTest.run")(function* (program: string, argv: string[]) {
          const launch = yield* prepareManagedLaunch(broker, fs, path, { cwd, runId: program });
          assert.isDefined(launch.isolatedExec);
          const [command, ...args] = launch.command(program, argv);
          yield* launch.supervise(
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make(command!, args, {
                  cwd,
                  extendEnv: false,
                  env: { ...env, HOME: home, USERPROFILE: home },
                }),
              );
              yield* launch.confirm(Number(child.pid));
              assert.equal(Number(yield* child.exitCode), 0);
            }),
          );
          assert.equal((yield* SubscriptionRef.get(broker.snapshot)).reservedBytes, 0);
        }, Effect.scoped);
        yield* run("pwsh", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "if (!$IsLinux -or $PSVersionTable.PSVersion.Major -ne 7) {exit 1}; Set-Content -NoNewline note hello",
        ]);
        yield* run("bash", [
          "-c",
          'test "$PWD" = /workspace && test "$(cat note)" = hello && git init -q && git add note',
        ]);
        yield* run("git", ["ls-files", "--error-unmatch", "note"]);
        assert.equal(yield* fs.readFileString(path.join(cwd, "note")), "hello");
        assert.isTrue(yield* fs.exists(path.join(cwd, ".git", "index")));
      }).pipe(
        Effect.provide(admission),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(DesktopEngine, engine),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live.runIf(process.env.EXODUS_TEST_DESKTOP_ENGINE === "1")(
  "runs structured Git, default project worktrees, and active cancellation through isolated desktop admission",
  () =>
    Effect.gen(function* () {
      const fixture = yield* prepareDesktopFixture;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = path.join(fixture.home, "repo with spaces");
      yield* fs.makeDirectory(cwd);
      let activeContainerId: string | undefined;
      yield* Effect.addFinalizer(() =>
        activeContainerId === undefined
          ? Effect.void
          : runDocker(fixture, ["rm", "--force", activeContainerId]).pipe(Effect.ignore),
      );

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        const vcs = yield* VcsDriver.VcsDriver;
        const git = yield* GitVcsDriver.GitVcsDriver;
        const vcsProcess = yield* VcsProcess.VcsProcess;
        assert.isTrue(yield* broker.reconcileStartup());

        yield* vcs.initRepository({ cwd });
        yield* fs.writeFileString(path.join(cwd, "note.txt"), "hello\n");
        yield* git.execute({ operation: "GitVcsDriver.stage", cwd, args: ["add", "note.txt"] });
        yield* git.execute({
          operation: "GitVcsDriver.initialCommit",
          cwd,
          args: [...TEMP_GIT_IDENTITY_ARGS, "commit", "-m", "initial"],
        });
        const detected = yield* vcs.detectRepository(cwd);
        assert.equal(detected?.kind, "git");
        assert.equal(detected?.rootPath, cwd);
        assert.equal(detected?.metadataPath, ".git");
        assert.include((yield* vcs.listWorkspaceFiles(cwd)).paths, "note.txt");

        // Exercise default project-local desktop worktree creation, linked-cwd read/write/status, and removal.
        const createdWorktree = yield* git.createWorktree({
          cwd,
          refName: "HEAD",
          newRefName: "feature/worktree",
          path: null,
        });
        const worktreePath = createdWorktree.worktree.path;
        assert.equal(createdWorktree.worktree.refName, "feature/worktree");
        assert.equal(desktopCheckout(worktreePath, desktopPlatform)?.root, cwd);
        assert.equal(yield* fs.readFileString(path.join(worktreePath, "note.txt")), "hello\n");
        assert.equal((yield* vcs.detectRepository(worktreePath))?.rootPath, worktreePath);

        yield* fs.writeFileString(path.join(worktreePath, "linked.txt"), "worktree\n");
        const dirtyStatus = yield* git.statusDetailsLocal(worktreePath);
        assert.isTrue(dirtyStatus.isRepo);
        assert.equal(dirtyStatus.branch, "feature/worktree");
        assert.isTrue(dirtyStatus.hasWorkingTreeChanges);
        yield* git.execute({
          operation: "GitVcsDriver.stageLinked",
          cwd: worktreePath,
          args: ["add", "linked.txt"],
        });
        yield* git.execute({
          operation: "GitVcsDriver.commitLinked",
          cwd: worktreePath,
          args: [...TEMP_GIT_IDENTITY_ARGS, "commit", "-m", "linked worktree edit"],
        });
        assert.isFalse((yield* git.statusDetailsLocal(worktreePath)).hasWorkingTreeChanges);
        assert.isFalse(yield* fs.exists(path.join(cwd, "linked.txt")));

        yield* git.removeWorktree({ cwd, path: worktreePath });
        assert.isFalse(yield* fs.exists(worktreePath));
        yield* assertIdleAdmission(broker);

        const beforeIds = new Set(
          (yield* listOperationContainers(fixture)).map((entry) => entry.id),
        );
        const ready = yield* Deferred.make<void>();
        const decoder = new TextDecoder();
        let observedStdout = "";
        const running = yield* vcsProcess
          .run({
            operation: "GitVcsDriver.cancellable",
            command: "git",
            cwd,
            args: ["-C", cwd, "-c", "alias.hold=!echo READY; exec /bin/sleep 60", "hold"],
            onStdoutChunk: (chunk) => {
              observedStdout += decoder.decode(chunk, { stream: true });
              if (observedStdout.includes("READY")) Deferred.doneUnsafe(ready, Effect.void);
            },
            timeoutMs: 30_000,
          })
          .pipe(Effect.forkScoped);

        assert.isTrue(
          Option.isSome(yield* Deferred.await(ready).pipe(Effect.timeoutOption("30 seconds"))),
          "cancellable structured Git command did not emit READY",
        );
        yield* assertActiveAdmission(broker, "native:GitVcsDriver.cancellable");
        const created = (yield* listOperationContainers(fixture)).filter(
          (entry) => !beforeIds.has(entry.id),
        );
        assert.equal(created.length, 1);
        activeContainerId = created[0]!.id;
        assert.isTrue(yield* inspectContainerRunning(fixture, activeContainerId));
        yield* assertWorkspaceReservation(cwd, "blocked");

        yield* Fiber.interrupt(running);

        yield* assertIdleAdmission(broker);
        assert.isFalse(yield* containerExists(fixture, activeContainerId));
        assert.isFalse(
          (yield* listOperationContainers(fixture)).some((entry) => entry.id === activeContainerId),
        );
        yield* assertWorkspaceReservation(cwd, "released");
        assert.equal((yield* vcs.detectRepository(cwd))?.rootPath, cwd);
        yield* assertIdleAdmission(broker);
      }).pipe(Effect.provide(makeDesktopGitHostLayer(fixture)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.runIf(process.env.EXODUS_TEST_DESKTOP_ENGINE === "1")(
  "runs project setup scripts through isolated desktop admission and reclaims active containers on cancellation",
  () =>
    Effect.gen(function* () {
      const fixture = yield* prepareDesktopFixture;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = path.join(fixture.home, "setup with spaces");
      yield* fs.makeDirectory(cwd);
      let activeContainerId: string | undefined;
      yield* Effect.addFinalizer(() =>
        activeContainerId === undefined
          ? Effect.void
          : runDocker(fixture, ["rm", "--force", activeContainerId]).pipe(Effect.ignore),
      );
      let terminalOpens = 0;
      const setupDeps = Layer.mergeAll(
        makeDesktopAdmissionLayer(fixture),
        NodeCrypto.layer,
        ServerSettings.layerTest(),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(WorkspaceThreadRecords)({ getThreadShell: () => Effect.succeed(null) }),
        Layer.mock(TerminalManager.TerminalManager)({
          open: () =>
            Effect.sync(() => {
              terminalOpens += 1;
              throw new Error("Host terminal must not open for desktop isolated project setup");
            }),
          getShell: () => Effect.die("unused"),
          subscribe: () => Effect.die("unused"),
          write: () => Effect.die("unused"),
          closeIdle: () => Effect.void,
          closeOnSettle: () => Effect.void,
        }),
      );

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());

        const outputLines: string[] = [];
        const successCommand =
          desktopPlatform === "win32"
            ? "Set-Content -NoNewline -Path setup-ready.txt -Value ok; [Console]::Out.WriteLine('setup-done')"
            : "printf ok > setup-ready.txt && echo setup-done";
        const successCompletion = yield* Effect.scoped(
          Effect.gen(function* () {
            const runner = yield* ProjectSetupScriptRunner.make;
            const started = yield* runner.runForThread({
              threadId: "thread-desktop-setup",
              worktreePath: cwd,
              observeCompletion: {
                onOutputLine: (line) => Effect.sync(() => void outputLines.push(line)),
              },
              project: {
                id: ProjectId.make("project-desktop-setup"),
                workspaceRoot: cwd,
                scripts: [
                  {
                    id: "setup",
                    name: "Setup",
                    command: successCommand,
                    icon: "configure",
                    runOnWorktreeCreate: true,
                  },
                ],
              },
            });
            assert.equal(started.status, "started");
            if (started.status !== "started" || !started.completion) {
              return yield* Effect.die("expected started project setup run");
            }
            return yield* started.completion;
          }),
        );

        assert.equal(successCompletion.exitCode, 0);
        assert.include(outputLines, "setup-done");
        assert.equal(yield* fs.readFileString(path.join(cwd, "setup-ready.txt")), "ok");
        assert.equal(terminalOpens, 0);
        yield* assertIdleAdmission(broker);

        const beforeIds = new Set(
          (yield* listOperationContainers(fixture)).map((entry) => entry.id),
        );
        const runnerScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
          Scope.close(scope, Exit.void),
        );
        const cancelRunner = yield* ProjectSetupScriptRunner.make.pipe(Scope.provide(runnerScope));
        const ready = yield* Deferred.make<void>();
        const cancelCommand =
          desktopPlatform === "win32"
            ? "[Console]::Out.WriteLine('SETUP_READY'); [Console]::Out.Flush(); Start-Sleep -Seconds 60"
            : "echo SETUP_READY; exec /bin/sleep 60";
        const cancelStarted = yield* cancelRunner.runForThread({
          threadId: "thread-desktop-cancel",
          worktreePath: cwd,
          observeCompletion: {
            onOutputLine: (line) =>
              line.includes("SETUP_READY")
                ? Deferred.succeed(ready, undefined).pipe(Effect.asVoid)
                : Effect.void,
          },
          project: {
            id: ProjectId.make("project-desktop-cancel"),
            workspaceRoot: cwd,
            scripts: [
              {
                id: "setup",
                name: "Setup",
                command: cancelCommand,
                icon: "configure",
                runOnWorktreeCreate: true,
              },
            ],
          },
        });
        assert.equal(cancelStarted.status, "started");
        if (cancelStarted.status !== "started" || !cancelStarted.completion) {
          return yield* Effect.die("expected started cancellable project setup run");
        }

        assert.isTrue(
          Option.isSome(yield* Deferred.await(ready).pipe(Effect.timeoutOption("30 seconds"))),
          "cancellable project setup did not emit SETUP_READY",
        );
        yield* assertActiveAdmission(broker, "native:project-script:thread-desktop-cancel");
        const created = (yield* listOperationContainers(fixture)).filter(
          (entry) => !beforeIds.has(entry.id),
        );
        assert.equal(created.length, 1);
        activeContainerId = created[0]!.id;
        assert.isTrue(yield* inspectContainerRunning(fixture, activeContainerId));
        yield* assertWorkspaceReservation(cwd, "blocked");

        yield* Scope.close(runnerScope, Exit.void);

        assert.isNull((yield* cancelStarted.completion).exitCode);
        assert.equal(terminalOpens, 0);
        yield* assertIdleAdmission(broker);
        assert.isFalse(yield* containerExists(fixture, activeContainerId));
        assert.isFalse(
          (yield* listOperationContainers(fixture)).some((entry) => entry.id === activeContainerId),
        );
        yield* assertWorkspaceReservation(cwd, "released");
      }).pipe(Effect.provide(setupDeps));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.runIf(process.env.EXODUS_TEST_DESKTOP_ENGINE === "1")(
  "reconciles a leftover operation container and releases its workspace reservation when rebuilding the Host",
  () =>
    Effect.gen(function* () {
      const fixture = yield* prepareDesktopFixture;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = path.join(fixture.home, "reconcile with spaces");
      yield* fs.makeDirectory(cwd);

      let createdOrphanId: string | undefined;
      let reservedOrphanName: string | undefined;
      yield* Effect.addFinalizer(() =>
        createdOrphanId === undefined
          ? Effect.void
          : runDocker(fixture, ["rm", "--force", createdOrphanId]).pipe(Effect.ignore),
      );
      yield* Effect.addFinalizer(() =>
        reservedOrphanName === undefined
          ? Effect.void
          : operationWorkspaceReservation.release(reservedOrphanName).pipe(Effect.ignore),
      );

      // Start and confirm a test-exclusive container using the real desktop scope, then exit
      // that scope without draining it to leave a running container across a Host rebuild.
      const { orphanId, orphanName } = yield* Effect.scoped(
        Effect.gen(function* () {
          const orphanScope = yield* makeDesktopOperationScope(fixture.engine);
          const orphanName = orphanScope.operationScopeDirectory();
          const orphanId = yield* orphanScope.start(orphanName, DESKTOP_TEST_MEMORY_BYTES, cwd);
          createdOrphanId = orphanId;
          assert.isDefined(
            yield* orphanScope.confirm(orphanName, orphanId, cwd, DESKTOP_TEST_MEMORY_BYTES),
          );
          return { orphanId, orphanName };
        }),
      ).pipe(
        Effect.provideService(HostProcess.Platform, desktopPlatform),
        Effect.provideService(HostProcess.HomeDirectory, fixture.home),
        Effect.provideService(HostProcess.Environment, fixture.env),
      );

      assert.isTrue(operationWorkspaceReservation.tryReserve(path, cwd, orphanName));
      reservedOrphanName = orphanName;
      assert.isTrue(yield* inspectContainerRunning(fixture, orphanId));
      assert.isTrue(
        (yield* listOperationContainers(fixture)).some(
          (entry) => entry.id === orphanId && entry.name === orphanName,
        ),
      );

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        const vcs = yield* VcsDriver.VcsDriver;

        assert.isTrue(yield* broker.reconcileStartup());
        assert.isFalse(yield* containerExists(fixture, orphanId));
        assert.isFalse(
          (yield* listOperationContainers(fixture)).some(
            (entry) => entry.id === orphanId || entry.name === orphanName,
          ),
        );
        yield* assertIdleAdmission(broker);
        yield* assertWorkspaceReservation(cwd, "released");

        yield* vcs.initRepository({ cwd });
        const detected = yield* vcs.detectRepository(cwd);
        assert.equal(detected?.rootPath, cwd);
        assert.equal(detected?.metadataPath, ".git");
        yield* assertIdleAdmission(broker);
      }).pipe(Effect.provide(makeDesktopGitHostLayer(fixture)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// Only the disposable CI unit delegates a real controller. Never point at existing user scopes.
it.live.runIf(process.env.EXODUS_TEST_DELEGATED_SCOPE === "1")(
  "checks membership and cwd, serves reads during contention and drains a live process tree",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const group = (yield* fs.readFileString("/proc/self/cgroup")).trim();
      assert.match(group, /^0::\/system\.slice\/exodus-admission-[0-9]+\.service\/runner$/);
      const domain = "/sys/fs/cgroup" + path.dirname(group.slice(3)) + "/workloads";
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-managed-" });
      const receipt = path.join(cwd, "launched");
      const service = admission.pipe(
        Layer.provide(
          Layer.succeed(LinuxOperationScope, {
            ...linuxOperationScope,
            prepareWorkloadDomain: () => linuxOperationScope.prepareWorkloadDomain(domain),
            operationScopeDirectory: () =>
              linuxOperationScope.operationScopeDirectory(undefined, domain),
            scanOperationScopes: () => Effect.succeed({ ok: true, scopes: [] } as const),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        for (const correct of [false, true]) {
          const directory = yield* Effect.scoped(
            Effect.gen(function* () {
              const launch = yield* prepareManagedLaunch(broker, fs, path, {
                cwd,
                runId: "ci-script",
              });
              const [command, ...args] = launch.command("/bin/sh", [
                "-c",
                'sleep 45 & printf started > "$1" && printf R; wait',
                "payload",
                receipt,
              ]);
              const child = yield* spawner.spawn(
                ChildProcess.make(command!, args, {
                  cwd: correct ? cwd : path.dirname(cwd),
                  extendEnv: false,
                  env: { PATH: "/usr/bin:/bin", HOME: cwd },
                }),
              );
              const scope = args[3]!;
              assert.equal((yield* fs.readFileString(scope + "/memory.max")).trim(), "1073741824");
              const confirm = launch.confirm(Number(child.pid));
              if (!correct) {
                assert.equal((yield* Effect.flip(confirm)).reason, "membership_unverified");
                assert.isFalse(yield* fs.exists(receipt));
              } else {
                yield* confirm;
                const ready = yield* child.stdout.pipe(
                  Stream.take(1),
                  Stream.decodeText(),
                  Stream.mkString,
                );
                assert.equal(ready, "R");
                assert.equal(yield* fs.readFileString(receipt), "started");
                const members = (yield* fs.readFileString(scope + "/cgroup.procs"))
                  .trim()
                  .split(/\s+/);
                assert.isAtLeast(members.length, 2);
                const [active] = (yield* SubscriptionRef.get(broker.snapshot)).operations;
                assert.equal(active?.containment, "verified");
                const next = {
                  cwd,
                  runId: "second",
                  sessionId: "second",
                  operationId: "pending",
                  workload: { kind: "shell" },
                } as const;
                const queued = yield* broker.handle({ ...next, action: "reserve" });
                assert.equal(queued.status, 202);
                const light = yield* broker.handle({
                  ...next,
                  runId: "third",
                  sessionId: "third",
                  operationId: "read",
                  action: "reserve",
                  workload: { kind: "bounded_read", maxBytes: 4096 },
                });
                assert.equal(light.status, 204);
                const cancelled = yield* broker.handle({
                  ...next,
                  action: "finish",
                  epoch: queued.epoch,
                  operationId: queued.operationId!,
                });
                assert.equal(cancelled.status, 200);
                // Finish before the spawner's scope closes so the broker owns the drain.
                yield* launch.supervise(Effect.void);
                assert.isFalse(yield* fs.exists(scope));
              }
              return scope;
            }),
          );
          assert.isFalse(yield* fs.exists(directory));
          assert.equal((yield* SubscriptionRef.get(broker.snapshot)).reservedBytes, 0);
        }
      }).pipe(Effect.provide(service));
    }).pipe(Effect.provide(NodeServices.layer)),
);
