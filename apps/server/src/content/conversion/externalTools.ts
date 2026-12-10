import { resolveCommandPaths } from "@exodus/shared/shell";
import * as HostProcess from "@exodus/shared/HostProcess";
import { FormatConversionError, type ConversionTool } from "@exodus/contracts/content";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { type HtmlRenderBrowserError, printPreparedHtmlToPdf } from "../artifact/headlessChrome.ts";
import { prepareRenderDocument } from "../artifact/documentPolicy.ts";
import * as ProcessRunner from "../../platform/process/processRunner.ts";

const isFormatConversionError = Schema.is(FormatConversionError);

const TOOL_HINTS: Record<Exclude<ConversionTool, "pdf-text">, string> = {
  pandoc: "pandoc is not installed. Exodus does not bundle pandoc.",
  ffmpeg: "ffmpeg is not installed. Exodus does not bundle ffmpeg.",
  libreoffice: "LibreOffice (soffice) is not installed. Exodus does not bundle LibreOffice.",
  chrome: "Chrome or Chromium is not installed. Exodus does not bundle a browser.",
};

export const unsupportedTool = (tool: ConversionTool, hint?: string) =>
  new FormatConversionError({
    code: "UNSUPPORTED_IN_ENV",
    tool,
    detail: hint ?? TOOL_HINTS[tool === "pdf-text" ? "libreoffice" : tool],
    hint: hint ?? TOOL_HINTS[tool === "pdf-text" ? "libreoffice" : tool],
  });

const windowsNative = (file: string) => /\.(?:com|exe)$/i.test(file);

const lookupCommand = Effect.fn("FormatConversion.lookupCommand")(function* (command: string) {
  const windows = (yield* HostProcess.Platform) === "win32";
  const environment = yield* HostProcess.Environment;
  // Do not let a PATH script become a shell invocation: direct native launches only.
  const rawExtensions = Object.entries(environment).find(
    ([key]) => key.toUpperCase() === "PATHEXT",
  )?.[1];
  const extensions = (rawExtensions || ".COM;.EXE")
    .split(";")
    .map((item) => item.trim())
    .filter((item) => /^\.?(?:com|exe)$/i.test(item));
  if (windows && extensions.length === 0) return undefined;
  const path = yield* Path.Path;
  const found = yield* resolveCommandPaths(command, {
    env: windows ? { ...environment, PATHEXT: extensions.join(";") } : environment,
    until: () => true,
  }).pipe(Effect.timeoutOption("2 seconds"));
  const first = Option.getOrUndefined(found)?.[0];
  return first === undefined ? undefined : path.resolve(first);
});

export const probeExternalTools = Effect.fn("FormatConversion.probeExternalTools")(function* () {
  const [pandoc, ffmpeg, soffice, libreoffice, chrome, chromium] = yield* Effect.forEach(
    ["pandoc", "ffmpeg", "soffice", "libreoffice", "google-chrome", "chromium"],
    lookupCommand,
    { concurrency: "unbounded" },
  );
  return {
    pandoc,
    ffmpeg,
    libreoffice: soffice ?? libreoffice,
    chrome: chrome ?? chromium ?? (yield* lookupCommand("google-chrome-stable")),
  };
});

const runTool = Effect.fn("FormatConversion.runTool")(function* (
  tool: ConversionTool,
  binary: string,
  args: ReadonlyArray<string>,
  cwd: string,
  timeout: number,
) {
  const failure = () =>
    new FormatConversionError({
      code: "CONVERSION_FAILED",
      tool,
      detail: `${tool} could not convert this file.`,
    });
  if ((yield* HostProcess.Platform) === "win32" && !windowsNative(binary)) return yield* failure();
  const runner = yield* ProcessRunner.make();
  const result = yield* runner
    .run({
      command: binary,
      args,
      cwd,
      timeout,
      env: { HOME: cwd, XDG_CONFIG_HOME: cwd, XDG_CACHE_HOME: cwd },
      maxOutputBytes: 0,
      outputMode: "truncate",
    })
    .pipe(Effect.mapError(failure));
  if (result.code !== 0) return yield* failure();
});

const inToolDirectory = <R>(
  use: (
    fs: FileSystem.FileSystem,
    path: Path.Path,
    cwd: string,
  ) => Effect.Effect<
    Uint8Array,
    FormatConversionError | import("effect/PlatformError").PlatformError,
    R
  >,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-convert-" });
      return Buffer.from(yield* use(fs, path, cwd));
    }),
  ).pipe(
    Effect.mapError((cause) =>
      isFormatConversionError(cause)
        ? cause
        : new FormatConversionError({
            code: "CONVERSION_FAILED",
            detail: "The conversion working directory could not be prepared.",
          }),
    ),
  );

export const runPandoc = (binary: string, sourcePath: string, from: string, to: string) =>
  inToolDirectory((fs, path, cwd) =>
    Effect.gen(function* () {
      const output = path.join(cwd, `out.${to === "markdown" ? "md" : to}`);
      yield* runTool(
        "pandoc",
        binary,
        ["-f", from, "-t", to, "-o", output, sourcePath],
        cwd,
        30_000,
      );
      return yield* fs.readFile(output);
    }),
  );

export const runFfmpeg = (binary: string, sourcePath: string, extension: string) =>
  inToolDirectory((fs, path, cwd) =>
    Effect.gen(function* () {
      const output = path.join(cwd, `out.${extension}`);
      yield* runTool("ffmpeg", binary, ["-y", "-i", sourcePath, output], cwd, 60_000);
      return yield* fs.readFile(output);
    }),
  );

export const runLibreOffice = (binary: string, sourcePath: string, extension: string) =>
  inToolDirectory((fs, path, cwd) =>
    Effect.gen(function* () {
      const profile = path.join(cwd, "profile");
      yield* fs.makeDirectory(profile);
      const profileUrl = yield* path.toFileUrl(profile).pipe(
        Effect.mapError(
          () =>
            new FormatConversionError({
              code: "CONVERSION_FAILED",
              tool: "libreoffice",
              detail: "The LibreOffice profile URL could not be prepared.",
            }),
        ),
      );
      yield* runTool(
        "libreoffice",
        binary,
        [
          "--headless",
          "--norestore",
          `-env:UserInstallation=${profileUrl.href}`,
          "--convert-to",
          extension,
          "--outdir",
          cwd,
          sourcePath,
        ],
        cwd,
        60_000,
      );
      const files = yield* fs.readDirectory(cwd);
      const output = files.find((name) => name.endsWith(`.${extension}`));
      if (!output)
        return yield* new FormatConversionError({
          code: "CONVERSION_FAILED",
          tool: "libreoffice",
          detail: "LibreOffice did not write an output file.",
        });
      return yield* fs.readFile(path.join(cwd, output));
    }),
  );

// Only positively identified startup failures say anything about host capability.
// Never expose browser stderr, paths or document data through the conversion RPC.
const pdfBrowserFailure = (error: HtmlRenderBrowserError): FormatConversionError => {
  if (error.duringStartup && error.reason === "the browser exited unexpectedly") {
    const output = error.output ?? "";
    if (
      /process_singleton_posix\.cc:\d+\][^\r\n]*\bsocket\(\) failed: (?:Operation not permitted|Permission denied)\b/.test(
        output,
      )
    )
      return unsupportedTool(
        "chrome",
        "Chrome is installed, but this host denies the local profile socket needed by the sandboxed browser.",
      );
    if (/No usable sandbox|Running as root without --no-sandbox is not supported/.test(output))
      return unsupportedTool(
        "chrome",
        "Chrome is installed, but its sandbox cannot start on this host.",
      );
    if (
      /error while loading shared libraries: [^:\s]+: cannot open shared object file/.test(output)
    )
      return unsupportedTool(
        "chrome",
        "Chrome is installed, but this host is missing a required browser library.",
      );
  }
  return new FormatConversionError({
    code: "CONVERSION_FAILED",
    tool: "chrome",
    detail: `The sandboxed browser could not print this document: ${error.reason}.`,
  });
};

/** A conversion authorizes source bytes, not additional disk or network reads. Self-contained images are preserved. */
export const printHtmlToPdf = (executable: string, html: string) =>
  printPreparedHtmlToPdf({ executable, html: prepareRenderDocument(html) }).pipe(
    Effect.mapError(pdfBrowserFailure),
  );
