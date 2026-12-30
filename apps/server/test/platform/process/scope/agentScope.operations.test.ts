// @effect-diagnostics nodeBuiltinImport:off -- temporary directories exercise operation cleanup.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@exodus/shared/HostProcess";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import { resolveOperationScope } from "../../../../src/platform/process/scope/agentScope.ts";
import {
  agentWorkloadDomain,
  linuxOperationScope,
  workloadControlGroup,
} from "../../../../src/platform/process/scope/linuxOperationScope.ts";

const {
  createOperationScope,
  drainOperationScope,
  operationScopeDirectory,
  prepareWorkloadDomain,
  scanOperationScopes,
  verifyOperationMember,
} = linuxOperationScope;

const GiB = 1024 ** 3;

describe("operation scope primitives", () => {
  it.effect.each([
    { privateRoot: false, controllers: "cpu memory io", expected: "linux" },
    { privateRoot: true, controllers: "cpu memory io", expected: "native" },
    { privateRoot: false, controllers: "cpu io", expected: "native" },
  ])(
    "chooses $expected for controllers $controllers and private root $privateRoot",
    ({ privateRoot, controllers, expected }) =>
      Effect.gen(function* () {
        const fs = FileSystem.makeNoop({
          exists: (file) => Effect.succeed(file !== "/sys/fs/cgroup/cgroup.type" || privateRoot),
          readFileString: (file) =>
            Effect.succeed(
              file === "/proc/self/mountinfo"
                ? "31 22 0:25 / /sys/fs/cgroup rw - cgroup2 cgroup rw"
                : controllers,
            ),
        });
        const result = yield* resolveOperationScope().pipe(
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(FileSystem.FileSystem, fs),
        );
        expect(result?.kind).toBe(expected);
      }),
  );

  const fsError = (
    _tag: "NotFound" | "PermissionDenied" | "AlreadyExists",
    method: string,
    pathOrDescriptor: string,
  ) =>
    PlatformError.systemError({
      _tag,
      module: "FileSystem",
      method,
      pathOrDescriptor,
    });

  it("places operation scopes under the workload control group", () => {
    const id = "01234567-1234-4321-8123-123456789abc";
    expect(operationScopeDirectory(id)).toBe(`${workloadControlGroup}/operation-${id}`);
    expect(operationScopeDirectory()).toMatch(
      /^\/sys\/fs\/cgroup\/.*\/exodus-workloads\/operation-[0-9a-f-]{36}$/,
    );
  });

  it.effect("prepares delegated memory and requires bwrap before admitting heavy scopes", () =>
    Effect.gen(function* () {
      let hasBwrap = false;
      let domainExists = false;
      let mkdirMode: "ok" | "exists" | "denied" = "ok";
      let controllers = "pids";
      let enableMemoryOnWrite = true;
      const writes: Array<readonly [string, string]> = [];
      const domain = agentWorkloadDomain(1000);

      const files = FileSystem.layerNoop({
        exists: (target) =>
          Effect.succeed(
            target === "/usr/bin/bwrap" ? hasBwrap : target === domain && domainExists,
          ),
        makeDirectory: (target) => {
          if (mkdirMode === "exists") {
            return Effect.fail(fsError("AlreadyExists", "makeDirectory", target));
          }
          if (mkdirMode === "denied") {
            return Effect.fail(fsError("PermissionDenied", "makeDirectory", target));
          }
          domainExists = true;
          return Effect.void;
        },
        readFileString: () => Effect.sync(() => controllers),
        writeFileString: (target, data) =>
          Effect.sync(() => {
            writes.push([target, data]);
            if (enableMemoryOnWrite && data === "+memory") controllers = "memory pids";
          }),
      });

      yield* Effect.gen(function* () {
        expect(yield* prepareWorkloadDomain(domain)).toBe(false);
        expect(writes).toEqual([]);

        hasBwrap = true;
        mkdirMode = "exists";
        expect(yield* prepareWorkloadDomain(domain)).toBe(true);
        expect(writes).toEqual([[`${domain}/cgroup.subtree_control`, "+memory"]]);

        // Already delegated: does not rewrite cgroup.subtree_control.
        expect(yield* prepareWorkloadDomain(domain)).toBe(true);
        expect(writes).toHaveLength(1);

        // Missing delegation after +memory write fails closed.
        controllers = "pids";
        enableMemoryOnWrite = false;
        expect(yield* prepareWorkloadDomain(domain)).toBe(false);

        // Non-AlreadyExists directory error propagates so callers fail closed.
        domainExists = false;
        mkdirMode = "denied";
        const failed = yield* prepareWorkloadDomain(domain).pipe(Effect.exit);
        expect(Exit.isFailure(failed)).toBe(true);
      }).pipe(Effect.provide(files));
    }),
  );

  it.effect(
    "separates directory creation from memory cap verification in createOperationScope",
    () =>
      Effect.gen(function* () {
        const group = operationScopeDirectory(
          "11111111-1111-4111-8111-111111111111",
          agentWorkloadDomain(1000),
        );
        let mkdirFails = true;
        let writeFails = false;
        let readBack = "";

        const files = FileSystem.layerNoop({
          makeDirectory: (target) =>
            mkdirFails
              ? Effect.fail(fsError("PermissionDenied", "makeDirectory", target))
              : Effect.void,
          writeFileString: (target, data) => {
            if (writeFails) {
              return Effect.fail(fsError("PermissionDenied", "writeFileString", target));
            }
            if (readBack === "") readBack = data;
            return Effect.void;
          },
          readFileString: () => Effect.succeed(readBack),
        });

        yield* Effect.gen(function* () {
          expect(yield* createOperationScope(group, GiB)).toEqual({
            created: false,
            capped: false,
          });

          mkdirFails = false;
          writeFails = true;
          expect(yield* createOperationScope(group, GiB)).toEqual({
            created: true,
            capped: false,
          });

          writeFails = false;
          readBack = "max";
          expect(yield* createOperationScope(group, GiB)).toEqual({
            created: true,
            capped: false,
          });

          readBack = "";
          expect(yield* createOperationScope(group, GiB)).toEqual({
            created: true,
            capped: true,
          });
        }).pipe(Effect.provide(files));
      }),
  );

  it.effect("verifies /proc/<pid>/cwd when expectedCwd is requested", () =>
    Effect.gen(function* () {
      const group = "/sys/fs/cgroup/fixture/operation";
      let procCwd: string | null = "/workspace/other";
      const files = FileSystem.layerNoop({
        readFileString: (target) =>
          Effect.succeed(
            target === "/proc/42/cgroup"
              ? "0::/fixture/operation"
              : target.endsWith("/cgroup.procs")
                ? "42\n"
                : target.endsWith("/memory.max")
                  ? String(GiB)
                  : "",
          ),
        realPath: (target) =>
          procCwd === null
            ? Effect.fail(fsError("NotFound", "realPath", target))
            : Effect.succeed(procCwd),
      });

      yield* Effect.gen(function* () {
        expect(yield* verifyOperationMember(group, 42, GiB, "/workspace/project")).toBe(false);
        procCwd = "/workspace/project";
        expect(yield* verifyOperationMember(group, 42, GiB, "/workspace/project")).toBe(true);
        procCwd = null;
        const missing = yield* verifyOperationMember(group, 42, GiB, "/workspace/project").pipe(
          Effect.exit,
        );
        expect(Exit.isFailure(missing)).toBe(true);
      }).pipe(Effect.provide(files));
    }),
  );

  it.effect(
    "scans cross-user workload domains, skips non-directory entries, and rejects unknown or inaccessible groups",
    () =>
      Effect.gen(function* () {
        const domain1000 = agentWorkloadDomain(1000);
        const domain1001 = agentWorkloadDomain(1001);
        const domain1002 = agentWorkloadDomain(1002);
        const op1 = "operation-11111111-1111-4111-8111-111111111111";
        const op2 = "operation-22222222-2222-4222-8222-222222222222";
        const op3 = "operation-33333333-3333-4333-8333-333333333333";

        const slices = ["cgroup.procs", "user-1000.slice", "user-1001.slice", "user-1002.slice"];
        let domain1001Entries = ["memory.max", op2, op3];
        let domain1001Denied = false;
        let rogueType: FileSystem.File.Info["type"] = "File";

        const files = FileSystem.layerNoop({
          readDirectory: (target) => {
            if (target === "/sys/fs/cgroup/user.slice") return Effect.succeed(slices);
            if (target === domain1000) return Effect.succeed(["cgroup.procs", op1]);
            if (target === domain1001) {
              return domain1001Denied
                ? Effect.fail(fsError("PermissionDenied", "readDirectory", target))
                : Effect.succeed(domain1001Entries);
            }
            if (target === domain1002) {
              return Effect.fail(fsError("NotFound", "readDirectory", target));
            }
            return Effect.fail(fsError("NotFound", "readDirectory", target));
          },
          stat: (target) => {
            if (target === `${domain1001}/rogue-group`) {
              return Effect.succeed({ type: rogueType } as FileSystem.File.Info);
            }
            return Effect.succeed({ type: "File" } as FileSystem.File.Info);
          },
          readFileString: (target) => {
            if (target === `${domain1000}/${op1}/memory.max`) return Effect.succeed(String(GiB));
            if (target === `${domain1001}/${op2}/memory.max`) return Effect.succeed("max");
            if (target === `${domain1001}/${op3}/memory.max`) {
              return Effect.fail(fsError("PermissionDenied", "readFileString", target));
            }
            return Effect.fail(fsError("NotFound", "readFileString", target));
          },
        });

        yield* Effect.gen(function* () {
          // Non-directory cgroup files and missing inactive user-1002 slice are ignored;
          // valid caps, "max", and unreadable memory.max are surfaced distinctly.
          expect(yield* scanOperationScopes()).toEqual({
            ok: true,
            scopes: [
              { directory: `${domain1000}/${op1}`, capBytes: GiB },
              { directory: `${domain1001}/${op2}`, capBytes: null },
              { directory: `${domain1001}/${op3}`, capBytes: null },
            ],
          });

          // A non-directory entry with an unknown name is ignored, while a cross-user unknown
          // directory fails closed with unknown_group.
          domain1001Entries = ["cgroup.procs", "rogue-group", op2];
          rogueType = "File";
          expect(yield* scanOperationScopes()).toEqual({
            ok: true,
            scopes: [
              { directory: `${domain1000}/${op1}`, capBytes: GiB },
              { directory: `${domain1001}/${op2}`, capBytes: null },
            ],
          });

          rogueType = "Directory";
          expect(yield* scanOperationScopes()).toEqual({
            ok: false,
            reason: "unknown_group",
          });

          // An inaccessible cross-user domain propagates PlatformError instead of looking empty.
          domain1001Denied = true;
          const denied = yield* scanOperationScopes().pipe(Effect.exit);
          expect(Exit.isFailure(denied)).toBe(true);
        }).pipe(Effect.provide(files));

        // Missing cgroup root propagates PlatformError.
        const missingRoot = yield* scanOperationScopes().pipe(
          Effect.provide(
            FileSystem.layerNoop({
              readDirectory: (target) => Effect.fail(fsError("NotFound", "readDirectory", target)),
            }),
          ),
          Effect.exit,
        );
        expect(Exit.isFailure(missingRoot)).toBe(true);
      }),
  );

  it.effect(
    "drains active and passive operation scopes and atomically removes only empty dirs",
    () =>
      Effect.gen(function* () {
        const parent = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-op-scope-drain-"));
        const activeDir = NodePath.join(parent, "active");
        const passiveDir = NodePath.join(parent, "passive");
        const raceDir = NodePath.join(parent, "race");
        NodeFS.mkdirSync(activeDir);
        NodeFS.mkdirSync(passiveDir);
        NodeFS.mkdirSync(raceDir);
        NodeFS.writeFileSync(NodePath.join(raceDir, "late-child"), "");

        return yield* Effect.gen(function* () {
          let activePopulated = 1;
          let passivePopulated = 1;
          const killed: Array<string> = [];

          const files = FileSystem.layerNoop({
            readFileString: (target) => {
              if (target === `${activeDir}/cgroup.events`) {
                return Effect.succeed(`populated ${activePopulated}\nfrozen 0\n`);
              }
              if (target === `${activeDir}/memory.events`) {
                return Effect.succeed("oom 1\noom_kill 1\n");
              }
              if (target === `${passiveDir}/cgroup.events`) {
                return Effect.succeed(`populated ${passivePopulated}\nfrozen 0\n`);
              }
              if (target === `${passiveDir}/memory.events`) {
                return Effect.succeed("oom 0\noom_kill 0\n");
              }
              if (target === `${raceDir}/cgroup.events`) {
                return Effect.succeed("populated 0\nfrozen 0\n");
              }
              if (target === `${raceDir}/memory.events`) {
                return Effect.succeed("oom 0\noom_kill 0\n");
              }
              return Effect.fail(fsError("NotFound", "readFileString", target));
            },
            writeFileString: (target, data) =>
              Effect.sync(() => {
                killed.push(`${target}=${data}`);
                if (target === `${activeDir}/cgroup.kill` && data === "1") {
                  activePopulated = 0;
                }
              }),
          });

          yield* Effect.gen(function* () {
            // Passive drain (prior server after restart) never writes cgroup.kill and leaves
            // populated directories intact.
            expect(yield* drainOperationScope(passiveDir, false)).toEqual({
              empty: false,
              oomKilled: false,
            });
            expect(killed).toEqual([]);
            expect(NodeFS.existsSync(passiveDir)).toBe(true);

            // Once passive scope empties, rmdir removes it.
            passivePopulated = 0;
            expect(yield* drainOperationScope(passiveDir, false)).toEqual({
              empty: true,
              oomKilled: false,
            });
            expect(NodeFS.existsSync(passiveDir)).toBe(false);

            // Active drain writes cgroup.kill, reports confirmed OOM, and removes the empty dir.
            expect(yield* drainOperationScope(activeDir, true)).toEqual({
              empty: true,
              oomKilled: true,
            });
            expect(killed).toEqual([`${activeDir}/cgroup.kill=1`]);
            expect(NodeFS.existsSync(activeDir)).toBe(false);

            // If a late child prevents rmdir after populated 0, PlatformError propagates so
            // admission keeps cleanup_unknown charged.
            const raceExit = yield* drainOperationScope(raceDir, false).pipe(Effect.exit);
            expect(Exit.isFailure(raceExit)).toBe(true);
            expect(NodeFS.existsSync(raceDir)).toBe(true);
          }).pipe(Effect.provide(files));
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => NodeFS.rmSync(parent, { recursive: true, force: true })),
          ),
        );
      }),
  );
});
