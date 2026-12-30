// @effect-diagnostics nodeBuiltinImport:off -- the fixture observes the lifetime of its own native child and scratch directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { FormatConversionError } from "@exodus/contracts/content";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { convertAuthorized } from "../../../src/content/conversion/FormatConversion.ts";
import * as tools from "../../../src/content/conversion/externalTools.ts";
import { PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import {
  layerTestAdmission,
  makeLaunchBroker,
} from "../../host/admission/resourceAdmission.testkit.ts";

const isFormatConversionError = Schema.is(FormatConversionError);

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
};

const makeConverter = Effect.fn("ConversionTest.makeConverter")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-cancel-test-" });
  const fake = path.join(dir, "fixture");
  const ready = path.join(dir, "ready.json");
  const stopped = path.join(dir, "stopped.json");
  yield* fs.writeFileString(
    fake,
    `#!${process.execPath}
const fs = require("node:fs");
const [source, output] = process.argv.slice(-2);
const ready = ${JSON.stringify(ready)};
const input = fs.readFileSync(source, "utf8");
if (input === "complete") {
  fs.writeFileSync(output, "converted");
} else if (input === "first") {
  const cwd = process.cwd();
  process.on("SIGTERM", () => setTimeout(() => {
    // Leave partial output so publishing it on cancellation would be observable.
    fs.writeFileSync(output, "partial");
    fs.writeFileSync(${JSON.stringify(stopped)}, JSON.stringify({
      cwd: fs.existsSync(cwd), source: fs.existsSync(source)
    }));
    process.exit(0);
  }, 150));
  setTimeout(() => process.exit(3), 4000);
  fs.writeFileSync(ready + ".tmp", JSON.stringify({ pid: process.pid, cwd, source }));
  fs.renameSync(ready + ".tmp", ready);
} else {
  const {pid, cwd, source} = JSON.parse(fs.readFileSync(ready));
  let active = true;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== "ESRCH") throw e; active = false; }
  fs.writeFileSync(output, JSON.stringify({ active, outputStaged:fs.existsSync(cwd), inputStaged:fs.existsSync(source) }));
}
`,
    { mode: 0o700 },
  );
  const discovery = vi.spyOn(tools, "probeExternalTools").mockImplementation(() =>
    Effect.succeed({
      ffmpeg: fake,
      libreoffice: undefined,
      pandoc: undefined,
      chrome: undefined,
    }),
  );
  yield* Effect.addFinalizer(() => Effect.sync(() => discovery.mockRestore()));

  const started = Effect.callback<void, Error>((resume) => {
    const check = () => {
      void NodeFSP.access(ready).then(
        () => resume(Effect.void),
        () => undefined,
      );
    };
    const watcher = NodeFS.watch(dir, check);
    watcher.on("error", (error) => resume(Effect.fail(error)));
    check();
    return Effect.sync(() => watcher.close());
  });
  const inspect = () => {
    const { pid, cwd, source } = JSON.parse(NodeFS.readFileSync(ready, "utf8")) as {
      pid: number;
      cwd: string;
      source: string;
    };
    return {
      active: isProcessAlive(pid),
      stopped: NodeFS.existsSync(stopped),
      outputStaged: NodeFS.existsSync(cwd),
      inputStaged: NodeFS.existsSync(path.dirname(source)),
    };
  };
  const nextRead = yield* Deferred.make<void>();
  const opened: string[] = [];
  const outputs: Uint8Array[] = [];
  const run = (text: "first" | "second" | "complete") =>
    convertAuthorized({
      claimedRoot: dir,
      authorizedRoots: [dir],
      homeDir: path.join(dir, "fixture-home"),
      sourceRelativePath: "input.wav",
      outputRelativePath: "out.mp3",
      from: "wav",
      to: "mp3",
      open: (_, relativePath) =>
        Effect.sync(() => {
          opened.push(relativePath);
          return {
            read: () =>
              text === "second"
                ? Deferred.succeed(nextRead, undefined).pipe(Effect.as(Buffer.from(text)))
                : Effect.succeed(Buffer.from(text)),
            create: (bytes) =>
              Effect.sync(() => {
                outputs.push(bytes);
              }),
          };
        }),
    });
  return { run, started, inspect, stopped, nextRead, opened, outputs };
});

// The executable fixture is a POSIX shebang script.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "native conversion cancellation",
  () => {
    it.live("withholds a completed conversion until the host confirms cleanup", () =>
      Effect.gen(function* () {
        const fixture = yield* makeConverter();
        const { broker, requests } = yield* makeLaunchBroker({
          finish: () => Effect.succeed({ status: 409, reason: "cleanup_unknown" }),
        });
        const failure = yield* fixture
          .run("complete")
          .pipe(Effect.provideService(PhysicalResourceAdmission, broker), Effect.flip);
        expect(failure).toMatchObject({
          code: "ADMISSION_DENIED",
          detail: "Host resource admission refused heavy conversion (cleanup_unknown).",
        });
        expect(requests.map(({ action }) => action)).toEqual(["reserve", "finish"]);
        expect(fixture.opened).toEqual(["input.wav"]);
        expect(fixture.outputs).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.live("drains the cancelled converter before another heavy conversion gets the slot", () =>
      Effect.gen(function* () {
        const fixture = yield* makeConverter();
        const first = yield* fixture.run("first").pipe(Effect.forkScoped);
        yield* fixture.started;
        const next = yield* fixture.run("second").pipe(Effect.forkScoped);
        yield* Deferred.await(fixture.nextRead);
        yield* Fiber.interrupt(first);
        yield* Fiber.join(next);
        expect(fixture.outputs).toHaveLength(1);
        expect(JSON.parse(Buffer.from(fixture.outputs[0]!).toString())).toEqual({
          active: false,
          outputStaged: false,
          inputStaged: false,
        });
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerTestAdmission(), NodeServices.layer))),
    );

    it.effect(
      "drains the converter and removes temp files before finish when resource renewal fails",
      () =>
        Effect.gen(function* () {
          const fixture = yield* makeConverter();
          const fs = yield* FileSystem.FileSystem;
          const { broker, requests } = yield* makeLaunchBroker({
            renew: () => Effect.succeed({ status: 409, reason: "lease_expired" }),
          });
          const observations = new Map<string, ReturnType<typeof fixture.inspect>>();
          const conversion = yield* fixture.run("first").pipe(
            Effect.provideService(PhysicalResourceAdmission, {
              ...broker,
              handle: (request) =>
                Effect.suspend(() => {
                  if (request.action === "renew" || request.action === "finish") {
                    observations.set(request.action, fixture.inspect());
                  }
                  return broker.handle(request);
                }),
            }),
            Effect.flip,
            Effect.forkScoped,
          );
          yield* fixture.started;
          yield* TestClock.adjust("5 seconds");
          const failure = yield* Fiber.join(conversion);

          expect(requests.map(({ action }) => action)).toEqual(["reserve", "renew", "finish"]);
          for (const request of requests.slice(1)) {
            expect(request).toMatchObject({
              epoch: "epoch",
              operationId: "lease",
              runId: "native:format-conversion",
            });
          }
          expect(observations.get("renew")).toEqual({
            active: true,
            stopped: false,
            outputStaged: true,
            inputStaged: true,
          });
          expect(JSON.parse(yield* fs.readFileString(fixture.stopped))).toEqual({
            cwd: true,
            source: true,
          });
          expect(observations.get("finish")).toEqual({
            active: false,
            stopped: true,
            outputStaged: false,
            inputStaged: false,
          });
          expect(isFormatConversionError(failure)).toBe(true);
          expect(failure).toMatchObject({
            code: "ADMISSION_DENIED",
            detail: "Host resource admission refused heavy conversion (lease_expired).",
          });
          expect(failure.tool).toBeUndefined();
          expect(fixture.opened).toEqual(["input.wav"]);
          expect(fixture.outputs).toEqual([]);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  },
);
