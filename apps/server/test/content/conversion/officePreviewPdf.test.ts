// @effect-diagnostics nodeBuiltinImport:off -- tests stage executable fake soffice scripts and inspect child lifetimes/cache files on disk.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { renderOfficePreviewPdf } from "../../../src/content/conversion/officePreviewPdf.ts";
import { PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { layerTestAdmission } from "../../host/admission/resourceAdmission.testkit.ts";

const conversionLayer = Layer.merge(layerTestAdmission(), NodeServices.layer);

const VALID_PDF = "%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n";

const writeFakeSoffice = Effect.fn("OfficePreviewPdfTest.writeFakeSoffice")(function* (
  binDir: string,
  invocationsLogPath: string,
  options?: { readonly scriptName?: string; readonly body?: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const binPath = path.join(binDir, options?.scriptName ?? "soffice");
  yield* fs.makeDirectory(binDir, { recursive: true });
  yield* fs.writeFileString(
    binPath,
    options?.body ??
      `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const outdirIdx = args.indexOf("--outdir");
const outdir = outdirIdx >= 0 ? args[outdirIdx + 1] : process.cwd();
const profileArgs = args.filter((arg) => arg.includes("env:UserInstallation="));
const profileFlag = "-env:UserInstallation=";
if (profileArgs.length !== 1 || !profileArgs[0].startsWith(profileFlag)) process.exit(1);
const profile = require("node:url").fileURLToPath(profileArgs[0].slice(profileFlag.length));
if (profile !== path.join(outdir, "profile") || !fs.statSync(profile).isDirectory()) process.exit(1);
const source = args[args.length - 1];
const base = path.basename(source, path.extname(source));
fs.appendFileSync(${JSON.stringify(invocationsLogPath)}, JSON.stringify({ source, args }) + "\\n");
fs.writeFileSync(path.join(outdir, base + ".pdf"), ${JSON.stringify(VALID_PDF)});
`,
    { mode: 0o700 },
  );
  return binPath;
});

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("renderOfficePreviewPdf", () => {
  it.effect(
    "caches rendered PDFs on disk, coalesces concurrent requests, and invalidates on file change",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-office-pdf-unit-" });
        const binDir = path.join(root, "bin");
        const cacheDir = path.join(root, "cache");
        const invocationsPath = path.join(root, "invocations.ndjson");
        const deckPath = path.join(root, "deck.pptx");
        yield* fs.writeFileString(deckPath, "fake-pptx-v1");
        yield* writeFakeSoffice(binDir, invocationsPath);

        const envLayer = Layer.succeed(HostProcess.Environment, { PATH: binDir });

        const [first, second] = yield* Effect.all(
          [
            renderOfficePreviewPdf({ filePath: deckPath, cacheDir }),
            renderOfficePreviewPdf({ filePath: deckPath, cacheDir }),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.provide(envLayer));

        expect(first.pdfPath).toBe(second.pdfPath);
        expect(yield* fs.readFileString(first.pdfPath)).toBe(VALID_PDF);

        const linesAfterCoalesced = (yield* fs.readFileString(invocationsPath)).trim().split("\n");
        expect(linesAfterCoalesced).toHaveLength(1);

        const third = yield* renderOfficePreviewPdf({ filePath: deckPath, cacheDir }).pipe(
          Effect.provide(envLayer),
        );
        expect(third.cacheHit).toBe(true);
        expect(third.pdfPath).toBe(first.pdfPath);
        expect((yield* fs.readFileString(invocationsPath)).trim().split("\n")).toHaveLength(1);

        yield* fs.writeFileString(deckPath, "fake-pptx-v2-modified-content");
        const fourth = yield* renderOfficePreviewPdf({ filePath: deckPath, cacheDir }).pipe(
          Effect.provide(envLayer),
        );
        expect(fourth.cacheHit).toBe(false);
        expect(fourth.pdfPath).not.toBe(first.pdfPath);
        expect((yield* fs.readFileString(invocationsPath)).trim().split("\n")).toHaveLength(2);
      }).pipe(Effect.scoped, Effect.provide(conversionLayer)),
  );

  it.effect("evicts least-recently-used PDF entries when cache exceeds bounds", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-office-pdf-lru-" });
      const binDir = path.join(root, "bin");
      const cacheDir = path.join(root, "cache");
      const invocationsPath = path.join(root, "invocations.ndjson");
      yield* writeFakeSoffice(binDir, invocationsPath);

      const docA = path.join(root, "a.docx");
      const docB = path.join(root, "b.docx");
      const docC = path.join(root, "c.docx");
      yield* fs.writeFileString(docA, "a");
      yield* fs.writeFileString(docB, "b");
      yield* fs.writeFileString(docC, "c");

      const envLayer = Layer.succeed(HostProcess.Environment, { PATH: binDir });
      const opts = { cacheDir, maxCacheFiles: 2 };

      const resA = yield* renderOfficePreviewPdf({ filePath: docA, ...opts }).pipe(
        Effect.provide(envLayer),
      );
      yield* TestClock.adjust("1 second");
      const resB = yield* renderOfficePreviewPdf({ filePath: docB, ...opts }).pipe(
        Effect.provide(envLayer),
      );
      yield* TestClock.adjust("1 second");
      // Touch A so B becomes the least-recently-used entry.
      const hitA = yield* renderOfficePreviewPdf({ filePath: docA, ...opts }).pipe(
        Effect.provide(envLayer),
      );
      expect(hitA.cacheHit).toBe(true);
      yield* TestClock.adjust("1 second");

      const resC = yield* renderOfficePreviewPdf({ filePath: docC, ...opts }).pipe(
        Effect.provide(envLayer),
      );

      expect(yield* fs.exists(resA.pdfPath)).toBe(true);
      expect(yield* fs.exists(resC.pdfPath)).toBe(true);
      expect(yield* fs.exists(resB.pdfPath)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(conversionLayer)),
  );

  it.effect(
    "probes on demand so installing LibreOffice recovers without restart and honors admission denial",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-office-pdf-probe-" });
        const emptyBin = path.join(root, "empty-bin");
        const cacheDir = path.join(root, "cache");
        const invocationsPath = path.join(root, "invocations.ndjson");
        const docPath = path.join(root, "report.docx");
        yield* fs.makeDirectory(emptyBin, { recursive: true });
        yield* fs.writeFileString(docPath, "docx-body");

        const missingError = yield* renderOfficePreviewPdf({ filePath: docPath, cacheDir }).pipe(
          Effect.provideService(HostProcess.Environment, { PATH: emptyBin }),
          Effect.flip,
        );
        expect(missingError).toMatchObject({ code: "UNSUPPORTED_IN_ENV", tool: "libreoffice" });

        // Install soffice into the same PATH directory without recreating services.
        yield* writeFakeSoffice(emptyBin, invocationsPath);
        const recovered = yield* renderOfficePreviewPdf({ filePath: docPath, cacheDir }).pipe(
          Effect.provideService(HostProcess.Environment, { PATH: emptyBin }),
        );
        expect(recovered.cacheHit).toBe(false);
        expect(yield* fs.readFileString(recovered.pdfPath)).toBe(VALID_PDF);

        // Broker refusal prevents an uncached conversion from starting.
        const docTwo = path.join(root, "report2.docx");
        yield* fs.writeFileString(docTwo, "docx-body-2");
        type AdmissionSnapshot =
          PhysicalResourceAdmission["Service"]["snapshot"] extends SubscriptionRef.SubscriptionRef<
            infer S
          >
            ? S
            : never;
        const deniedSnapshot = yield* SubscriptionRef.make<AdmissionSnapshot>({
          epoch: "test-epoch",
          revision: 1,
          operations: [],
          reservedBytes: 0,
          availableBytes: 0,
          heavyAdmissionFreeSlots: 0,
          notices: [],
        });
        const admissionLayer = Layer.mock(PhysicalResourceAdmission)({
          snapshot: deniedSnapshot,
          handle: () => Effect.succeed({ status: 503, reason: "containment_unavailable" }),
        });
        const deniedError = yield* renderOfficePreviewPdf({ filePath: docTwo, cacheDir }).pipe(
          Effect.provideService(HostProcess.Environment, { PATH: emptyBin }),
          Effect.provide(admissionLayer),
          Effect.flip,
        );
        expect(deniedError.code).toBe("ADMISSION_DENIED");
      }).pipe(Effect.scoped, Effect.provide(conversionLayer)),
  );

  it.live(
    "terminates slow soffice subprocess and removes temp directories on fiber interruption",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-office-b9-" });
        const binDir = path.join(root, "bin");
        const cacheDir = path.join(root, "cache");
        const readyPath = path.join(root, "ready.json");
        const secondLogPath = path.join(root, "second.json");

        yield* writeFakeSoffice(binDir, path.join(root, "unused"), {
          body: `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const outdir = args[args.indexOf("--outdir") + 1];
const source = args[args.length - 1];
const base = path.basename(source, path.extname(source));
const content = fs.readFileSync(source, "utf8");
if (content === "slow-first") {
  process.on("SIGTERM", () => setTimeout(() => process.exit(0), 100));
  setTimeout(() => process.exit(3), 5000);
  fs.writeFileSync(${JSON.stringify(readyPath)}, JSON.stringify({ pid: process.pid, cwd: process.cwd(), source }));
} else {
  const { pid, cwd, source: firstSource } = JSON.parse(fs.readFileSync(${JSON.stringify(readyPath)}, "utf8"));
  let alive = true;
  try { process.kill(pid, 0); } catch (error) { if (error.code !== "ESRCH") throw error; alive = false; }
  fs.writeFileSync(${JSON.stringify(secondLogPath)}, JSON.stringify({
    alive,
    convertDirExists: fs.existsSync(cwd),
    stagedSourceExists: fs.existsSync(firstSource),
    stagedParentExists: fs.existsSync(path.dirname(firstSource)),
  }));
  fs.writeFileSync(path.join(outdir, base + ".pdf"), ${JSON.stringify(VALID_PDF)});
}
`,
        });

        const slowDoc = path.join(root, "slow.pptx");
        const fastDoc = path.join(root, "fast.pptx");
        yield* fs.writeFileString(slowDoc, "slow-first");
        yield* fs.writeFileString(fastDoc, "fast-second");

        const envLayer = Layer.merge(
          Layer.succeed(HostProcess.Environment, { PATH: binDir }),
          ServerConfig.layerTest(root, path.join(root, "server-base")),
        );

        const firstFiber = yield* renderOfficePreviewPdf({ filePath: slowDoc, cacheDir }).pipe(
          Effect.provide(envLayer),
          Effect.forkScoped,
        );

        yield* Effect.callback<void, Error>((resume) => {
          const watcher = NodeFS.watch(root, (_event, name) => {
            if (name === "ready.json") resume(Effect.void);
          });
          watcher.on("error", (error) => resume(Effect.fail(error)));
          void NodeFSP.access(readyPath).then(
            () => resume(Effect.void),
            () => undefined,
          );
          return Effect.sync(() => watcher.close());
        });

        const secondReady = yield* Deferred.make<void>();
        const secondFiber = yield* Deferred.succeed(secondReady, undefined).pipe(
          Effect.andThen(renderOfficePreviewPdf({ filePath: fastDoc, cacheDir })),
          Effect.provide(envLayer),
          Effect.forkScoped,
        );
        yield* Deferred.await(secondReady);

        yield* Fiber.interrupt(firstFiber);
        const secondResult = yield* Fiber.join(secondFiber);
        expect(yield* fs.readFileString(secondResult.pdfPath)).toBe(VALID_PDF);

        const observed = JSON.parse(yield* fs.readFileString(secondLogPath));
        expect(observed).toEqual({
          alive: false,
          convertDirExists: false,
          stagedSourceExists: false,
          stagedParentExists: false,
        });

        const cacheEntries = yield* fs.readDirectory(cacheDir);
        expect(cacheEntries.every((name) => !name.endsWith(".tmp"))).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(conversionLayer)),
  );
});
