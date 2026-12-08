// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- the worker deadline kills the child process outside Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

import { FormatConversionError } from "@exodus/contracts/content";
import * as Effect from "effect/Effect";

const WORKER_TIMEOUT_MS = 45_000;
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;

const workerEntry = () =>
  NodeURL.fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts") ? "../../composition/startup/bin.ts" : "./bin.mjs",
      import.meta.url,
    ),
  );

const extensionFor = (format: "docx" | "odt" | "epub") => `.${format}`;

const killProcess = (child: NodeChildProcess.ChildProcess) => {
  if (child.pid === undefined) return;
  try {
    process.kill(child.pid, "SIGKILL");
  } catch {
    // The worker already exited.
  }
};

export const extractWithDocumentWorker = (filePath: string, format: "docx" | "odt" | "epub") =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        const child = NodeChildProcess.spawn(
          process.execPath,
          [
            ...(import.meta.url.endsWith(".ts") ? ["--experimental-strip-types"] : []),
            workerEntry(),
            "__document-text",
            filePath,
            extensionFor(format),
          ],
          {
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            env: {
              ...process.env,
              ELECTRON_RUN_AS_NODE: "1",
              NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=192`,
            },
          },
        );
        const stdout: Buffer[] = [];
        let bytes = 0;
        let settled = false;
        const finish = (error?: Error, text?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          killProcess(child);
          if (error) reject(error);
          else resolve(text ?? "");
        };
        const timer = setTimeout(
          () => finish(new Error("Document worker timed out.")),
          WORKER_TIMEOUT_MS,
        );
        child.stdout?.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_DOCUMENT_BYTES) {
            finish(new Error("Document worker output exceeded the limit."));
            return;
          }
          stdout.push(chunk);
        });
        child.on("error", (error) => finish(error));
        child.on("close", (code) => {
          if (code === 0) finish(undefined, Buffer.concat(stdout).toString("utf8"));
          else finish(new Error(`Document worker exited ${code ?? "signaled"}.`));
        });
      }),
    catch: () =>
      new FormatConversionError({
        code: "CONVERSION_FAILED",
        detail: `Could not extract text from the ${format} document.`,
      }),
  });

const unescapePdf = (value: string) =>
  value.replaceAll(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, token: string) => {
    if (token === "n") return "\n";
    if (token === "r") return "\r";
    if (token === "t") return "\t";
    if (token === "b") return "";
    if (token === "f") return "";
    if (token === "(" || token === ")" || token === "\\") return token;
    return String.fromCharCode(Number.parseInt(token, 8));
  });

const literalStrings = (source: string) => {
  const parts: string[] = [];
  for (const match of source.matchAll(/\((?:\\.|[^\\)])*\)/g)) {
    parts.push(unescapePdf(match[0]!.slice(1, -1)));
  }
  return parts;
};

const inflateStream = (body: Buffer) => {
  try {
    return NodeZlib.inflateSync(body).toString("latin1");
  } catch {
    try {
      return NodeZlib.inflateRawSync(body).toString("latin1");
    } catch {
      return body.toString("latin1");
    }
  }
};

/** Literal and Flate text only. Full PDF layout and scanned pages stay NOT_VERIFIED. */
export const extractPdfText = (bytes: Buffer) => {
  const raw = bytes.toString("latin1");
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map((match) =>
    inflateStream(Buffer.from(match[1] ?? "", "latin1")),
  );
  const parts = literalStrings(streams.length === 0 ? raw : streams.join("\n"));
  return parts.join(" ").replaceAll(/\s+/g, " ").trim();
};
