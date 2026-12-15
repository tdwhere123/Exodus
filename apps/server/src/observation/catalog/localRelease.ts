// @effect-diagnostics nodeBuiltinImport:off -- Bounded binary reads, Git object access and gzip decoding; never execute package contents.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import {
  DOCUMENT_PACKAGE_BYTES,
  parseDocumentPackage,
} from "@exodus/observation-core/documentPackage";
import { parseUniqueJson } from "@exodus/observation-core/documentProgram";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { documentPackageDigest } from "../documentRegistry.ts";

const path = Schema.String.check(Schema.isBetweenLength(1, 4096));
const sources = Schema.Array(
  Schema.Union([
    Schema.Struct({ kind: Schema.Literals(["directory", "npm"]), path }),
    Schema.Struct({
      kind: Schema.Literal("git"),
      path,
      commit: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)),
    }),
  ]),
).check(Schema.isMaxLength(16));
const decode = Schema.decodeUnknownSync(sources, { onExcessProperty: "error" });
export function localSources(json: string) {
  return decode(parseUniqueJson(json)).map((source) => {
    if (!NodePath.isAbsolute(source.path)) throw new Error("Local source must be absolute");
    // A release can be replaced in the same operator-selected location. Never expose Host paths.
    const origin =
      "local:" + source.kind + ":" + documentPackageDigest(NodePath.resolve(source.path));
    return { ...source, origin };
  });
}

const filename = "exodus-extension.json";
const archiveLimit = 2 * 1024 * 1024;

async function readFile(file: string, limit: number) {
  const stat = await NodeFSP.lstat(file, { bigint: true });
  if (!stat.isFile() || stat.size > limit) throw new Error("Invalid release file");
  const handle = await NodeFSP.open(file, "r");
  try {
    const current = await handle.stat({ bigint: true });
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size)
      throw new Error("Release changed");
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead !== Number(stat.size)) throw new Error("Incomplete release");
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

// Read just the fixed package member in a small npm pack archive. No filesystem extraction,
// symlinks, extended path records, package.json scripts or installation hooks.
function npmPackage(compressed: Buffer) {
  const tar = NodeZlib.gunzipSync(compressed, { maxOutputLength: archiveLimit });
  let result: Buffer | undefined;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      if (result && tar.subarray(offset).every((byte) => byte === 0)) return result;
      break;
    }
    const size = header.toString("latin1", 124, 136).replace(/[\0 ]+$/, "");
    const checksum = header.toString("latin1", 148, 156).replace(/[\0 ]+$/, "");
    const sum = header.reduce((total, value, i) => total + (i >= 148 && i < 156 ? 32 : value), 0);
    if (
      !/^[0-7]+$/.test(size) ||
      !/^[0-7]+$/.test(checksum) ||
      parseInt(checksum, 8) !== sum ||
      (header[156] !== 0 && header[156] !== 48) ||
      header.subarray(345, 500).some((byte) => byte !== 0)
    )
      throw new Error("Unsupported npm member");
    const bytes = parseInt(size, 8);
    const name = header.toString("latin1", 0, 100).replace(/\0+$/, "");
    offset += 512;
    if (name === "package/" + filename) {
      if (result || bytes > DOCUMENT_PACKAGE_BYTES) throw new Error("Invalid npm extension");
      result = tar.subarray(offset, offset + bytes);
    }
    offset += Math.ceil(bytes / 512) * 512;
  }
  throw new Error("Invalid npm archive");
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

async function gitPackage(root: string, commit: string, signal: AbortSignal) {
  const directory = NodePath.join(root, ".git");
  if (!(await NodeFSP.lstat(directory)).isDirectory())
    throw new Error("Expected a local repository");
  // Read a committed regular blob, never check out a working tree or run filters.
  const git = async (args: string[]) =>
    (
      await execFile("git", ["--no-replace-objects", "--git-dir=" + directory, ...args], {
        signal,
        timeout: 3000,
        maxBuffer: DOCUMENT_PACKAGE_BYTES,
        encoding: "buffer",
        windowsHide: true,
        env: {
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: NodePath.sep === "\\" ? "NUL" : "/dev/null",
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
        },
      })
    ).stdout;
  const entry = await git(["ls-tree", "-z", commit + "^{commit}", "--", filename]);
  const blob = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64})\texodus-extension\.json\0$/.exec(
    entry.toString("latin1"),
  );
  if (!blob) throw new Error("Missing Git release");
  return git(["cat-file", "blob", blob[1]!]);
}

export const readLocalRelease = Effect.fn("ExtensionCatalog.local")(function* (
  source: ReturnType<typeof localSources>[number],
) {
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const bytes =
        source.kind === "git"
          ? await gitPackage(source.path, source.commit, signal)
          : source.kind === "npm"
            ? npmPackage(await readFile(source.path, archiveLimit))
            : await readFile(NodePath.join(source.path, filename), DOCUMENT_PACKAGE_BYTES);
      const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      const { id, version } = parseDocumentPackage(json).manifest;
      if (id.startsWith("exodus.")) throw new Error("Reserved extension");
      return {
        json,
        release: { id, version, digest: documentPackageDigest(json), withdrawn: false },
      };
    },
    catch: () => ({ reason: "invalid_release" as const }),
  });
});
