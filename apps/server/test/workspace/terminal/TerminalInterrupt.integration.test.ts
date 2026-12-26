import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as PtyAdapter from "@exodus/shared/PtyAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { expect } from "vite-plus/test";
import * as ProcessRunner from "../../../src/platform/process/processRunner.ts";
import * as Manager from "../../../src/workspace/terminal/Manager.ts";
import * as NodePtyAdapter from "../../../src/workspace/terminal/NodePtyAdapter.ts";

const system = NodeServices.layer;
const layer = Layer.mergeAll(
  system,
  NodePtyAdapter.layer.pipe(Layer.provide(system)),
  ProcessRunner.layer.pipe(Layer.provide(system)),
);

it.live(
  "rejects an old interrupt and delivers the observed generation's interrupt to an isolated real PTY",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-terminal-interrupt-" });
      const ptyAdapter = yield* PtyAdapter.PtyAdapter;
      const manager = yield* Manager.makeWithOptions({
        logsDir: `${root}/logs`,
        ptyAdapter,
        shellResolver: () => "/bin/sh",
        env: {
          PATH: "/usr/bin:/bin",
          HOME: root,
          SHELL: "/bin/sh",
          ENV: "/dev/null",
          TERM: "xterm",
        },
        subprocessInspector: () =>
          Effect.succeed({ hasRunningSubprocess: false, childCommand: null, processIds: [] }),
        processTable: Effect.succeed([]),
        foregroundProcessGroup: (pid) => Effect.succeed(pid),
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, root));
      const input = { threadId: "isolated", terminalId: "term-1", cwd: root };
      const first = yield* manager
        .open(input)
        .pipe(Effect.provideService(HostProcess.HomeDirectory, root));
      yield* manager.close(input);
      const current = yield* manager
        .open(input)
        .pipe(Effect.provideService(HostProcess.HomeDirectory, root));
      expect(current.processGeneration).not.toBe(first.processGeneration);
      const ready = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      let output = "";
      const stop = yield* manager.subscribe((event) => {
        if (event.type !== "output") return Effect.void;
        output += event.data;
        return Effect.all(
          [
            output.includes("PTY-READY") ? Deferred.succeed(ready, undefined) : Effect.void,
            output.includes("INT-RECEIVED")
              ? Deferred.succeed(interrupted, undefined)
              : Effect.void,
          ],
          { discard: true },
        );
      });
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      yield* manager.write({
        ...input,
        data: "stty -echo; trap 'printf \"%s%s\\n\" INT- RECEIVED' INT; printf '%s%s\\n' PTY- READY; while :; do read -r line; done\n",
      });
      yield* Deferred.await(ready).pipe(Effect.timeout("5 seconds"));
      const denied = yield* manager
        .write({ ...input, data: "\u0003", expectedProcessGeneration: first.processGeneration! })
        .pipe(Effect.flip);
      expect(denied).toMatchObject({ _tag: "TerminalWriteError", reason: "process-changed" });
      expect(output).not.toContain("INT-RECEIVED");
      yield* manager.write({
        ...input,
        data: "\u0003",
        expectedProcessGeneration: current.processGeneration!,
      });
      yield* Deferred.await(interrupted).pipe(Effect.timeout("5 seconds"));
      yield* manager.close(input);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
