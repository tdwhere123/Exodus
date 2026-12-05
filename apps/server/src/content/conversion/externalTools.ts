// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- optional tools are killed on a wall-clock deadline outside Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { FormatConversionError, type ConversionTool } from "@exodus/contracts/content";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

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

const lookupCommand = (command: string) =>
  new Promise<string | undefined>((resolve) => {
    const locator = process.platform === "win32" ? "where" : "which";
    const child = NodeChildProcess.spawn(locator, [command], { stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(undefined);
    }, 2_000);
    child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve(undefined);
        return;
      }
      const found = Buffer.concat(chunks).toString("utf8").split(/\r?\n/).find((line) => line.trim().length > 0);
      resolve(found?.trim());
    });
  });

export const probeExternalTools = Effect.fn("FormatConversion.probeExternalTools")(function* () {
  const [pandoc, ffmpeg, soffice, libreoffice, chrome, chromium] = yield* Effect.tryPromise({
    try: () =>
      Promise.all([
        lookupCommand("pandoc"),
        lookupCommand("ffmpeg"),
        lookupCommand("soffice"),
        lookupCommand("libreoffice"),
        lookupCommand("google-chrome"),
        lookupCommand("chromium"),
      ]),
    catch: () => unsupportedTool("pandoc"),
  });
  const chromePath =
    chrome ??
    chromium ??
    (yield* Effect.tryPromise({
      try: () => lookupCommand("google-chrome-stable"),
      catch: () => unsupportedTool("chrome"),
    }));
  return {
    pandoc,
    ffmpeg,
    libreoffice: soffice ?? libreoffice,
    chrome: chromePath,
  };
});

const killGroup = (child: NodeChildProcess.ChildProcess) => {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {
      // The tool already exited.
    }
  }
};

const runTool = (
  tool: ConversionTool,
  binary: string,
  args: ReadonlyArray<string>,
  cwd: string,
  timeoutMs: number,
) =>
  Effect.tryPromise({
    try: () =>
      new Promise<void>((resolve, reject) => {
        const child = NodeChildProcess.spawn(binary, args, {
          cwd,
          detached: true,
          stdio: "ignore",
          env: {
            ...process.env,
            HOME: cwd,
            XDG_CONFIG_HOME: cwd,
            XDG_CACHE_HOME: cwd,
          },
        });
        const timer = setTimeout(() => {
          killGroup(child);
          reject(new Error(`${tool} timed out.`));
        }, timeoutMs);
        child.on("error", (error) => {
          clearTimeout(timer);
          killGroup(child);
          reject(error);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else {
            killGroup(child);
            reject(new Error(`${tool} exited ${code ?? "signaled"}.`));
          }
        });
      }),
    catch: () =>
      new FormatConversionError({
        code: "CONVERSION_FAILED",
        tool,
        detail: `${tool} could not convert this file.`,
      }),
  });

const withTempDir = <A>(use: (directory: string) => Promise<A>) =>
  Effect.tryPromise({
    try: async () => {
      const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-convert-"));
      try {
        return await use(directory);
      } finally {
        await NodeFSP.rm(directory, { recursive: true, force: true });
      }
    },
    catch: (cause) =>
      isFormatConversionError(cause)
        ? cause
        : new FormatConversionError({
            code: "CONVERSION_FAILED",
            detail: "The conversion working directory could not be prepared.",
          }),
  });

export const runPandoc = (
  binary: string,
  sourcePath: string,
  from: string,
  to: string,
) =>
  withTempDir(async (directory) => {
    const outputPath = NodePath.join(directory, `out.${to === "markdown" ? "md" : to}`);
    await Effect.runPromise(runTool("pandoc", binary, ["-f", from, "-t", to, "-o", outputPath, sourcePath], directory, 30_000));
    return NodeFSP.readFile(outputPath);
  });

export const runFfmpeg = (binary: string, sourcePath: string, extension: string) =>
  withTempDir(async (directory) => {
    const outputPath = NodePath.join(directory, `out.${extension}`);
    await Effect.runPromise(
      runTool("ffmpeg", binary, ["-y", "-i", sourcePath, outputPath], directory, 60_000),
    );
    return NodeFSP.readFile(outputPath);
  });

export const runLibreOffice = (binary: string, sourcePath: string, targetExtension: string) =>
  withTempDir(async (directory) => {
    const profile = NodePath.join(directory, "profile");
    await NodeFSP.mkdir(profile, { recursive: true });
    await Effect.runPromise(
      runTool(
        "libreoffice",
        binary,
        [
          "--headless",
          "--norestore",
          `--env:UserInstallation=file://${profile}`,
          "--convert-to",
          targetExtension,
          "--outdir",
          directory,
          sourcePath,
        ],
        directory,
        60_000,
      ),
    );
    const files = await NodeFSP.readdir(directory);
    const produced = files.find((name) => name.endsWith(`.${targetExtension}`));
    if (produced === undefined) {
      throw new FormatConversionError({
        code: "CONVERSION_FAILED",
        tool: "libreoffice",
        detail: "LibreOffice did not write an output file.",
      });
    }
    return NodeFSP.readFile(NodePath.join(directory, produced));
  });

const chromeArgs = (binaryExtra: ReadonlyArray<string>, htmlPath: string, pdfPath: string, profile: string) => [
  "--headless=new",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--no-first-run",
  "--no-default-browser-check",
  `--user-data-dir=${profile}`,
  ...binaryExtra,
  `--print-to-pdf=${pdfPath}`,
  "--no-pdf-header-footer",
  htmlPath,
];

const printOnce = (binary: string, htmlPath: string, pdfPath: string, profile: string, extra: ReadonlyArray<string>) =>
  new Promise<void>((resolve, reject) => {
    const child = NodeChildProcess.spawn(binary, chromeArgs(extra, htmlPath, pdfPath, profile), {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        HOME: NodePath.dirname(profile),
        XDG_CONFIG_HOME: NodePath.dirname(profile),
      },
    });
    let settled = false;
    let lastSize = 0;
    let stable = 0;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      killGroup(child);
      if (error) reject(error);
      else resolve();
    };
    const poll = setInterval(() => {
      void NodeFSP.stat(pdfPath)
        .then((info) => {
          if (info.size > 5 && info.size === lastSize) stable += 1;
          else stable = 0;
          lastSize = info.size;
          if (stable >= 2) finish();
        })
        .catch(() => {
          stable = 0;
        });
    }, 150);
    const timer = setTimeout(() => finish(new Error("Chrome did not write a PDF.")), 20_000);
    child.on("error", (error) => finish(error));
    child.on("close", () => {
      void NodeFSP.stat(pdfPath)
        .then((info) => {
          if (info.size > 5) finish();
          else finish(new Error("Chrome exited without a PDF."));
        })
        .catch(() => finish(new Error("Chrome exited without a PDF.")));
    });
  });

export const printHtmlToPdf = (binary: string, html: string) =>
  withTempDir(async (directory) => {
    const htmlPath = NodePath.join(directory, "page.html");
    const pdfPath = NodePath.join(directory, "page.pdf");
    const profile = NodePath.join(directory, "chrome-profile");
    await NodeFSP.mkdir(profile, { recursive: true });
    await NodeFSP.writeFile(htmlPath, html);
    try {
      await printOnce(binary, htmlPath, pdfPath, profile, []);
    } catch {
      await NodeFSP.rm(pdfPath, { force: true });
      await printOnce(binary, htmlPath, pdfPath, profile, ["--no-sandbox"]);
    }
    const bytes = await NodeFSP.readFile(pdfPath);
    if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      throw new FormatConversionError({
        code: "CONVERSION_FAILED",
        tool: "chrome",
        detail: "Chrome did not produce a PDF.",
      });
    }
    return bytes;
  });
