// @effect-diagnostics nodeBuiltinImport:off - Build-only bounded archive acquisition and gzip data staging.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { extractFile } from "@electron/asar";
import JSZip from "jszip";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  decodePiNativeSearchBundle,
  encodePiNativeSearchBundle,
  MAX_SEARCH_ARCHIVE_BYTES,
  MAX_SEARCH_BUNDLE_BYTES,
  PI_NATIVE_SEARCH_DIRECTORY,
  piNativeSearchBundleFilename,
  piNativeSearchTargets,
  sha256,
  type PiNativeSearchInput,
  type PiNativeSearchTarget,
  type PiNativeSearchTool,
} from "@exodus/shared/piNativeSearchBundle";
import pins from "../../../pins.json" with { type: "json" };

const nativePins = pins.pi.nativeSearch;
const MAX_TAR_BYTES = 64 * 1024 * 1024;

type ReleaseMember = { readonly name: string; readonly bytes: Uint8Array };
const basename = (name: string) => name.split("/").at(-1)!;
const noticeFilename = /^(?:LICENSE|COPYING|UNLICENSE|NOTICE)[A-Za-z0-9_.-]*$/i;

function normalizedMember(raw: string): string {
  const value = raw.replace(/^\.\//, "");
  if (
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[A-Za-z]:/.test(value) ||
    value.split("/").some((part) => part === "..")
  )
    throw new Error("Unexpected path in native search archive: " + raw);
  return value;
}

function isNeeded(name: string, binary: string, root: string): boolean {
  const parent = name.slice(0, -basename(name).length).replace(/\/$/, "");
  return (
    (parent === "" || parent === root) &&
    (basename(name) === binary || noticeFilename.test(basename(name)))
  );
}

async function zipMembers(
  archive: Uint8Array,
  binary: string,
  root: string,
): Promise<ReleaseMember[]> {
  const zip = await JSZip.loadAsync(archive);
  const entries: ReleaseMember[] = [];
  for (const file of Object.values(zip.files)) {
    const originalName = file.unsafeOriginalName ?? file.name;
    const name = normalizedMember(originalName);
    if (!isNeeded(name, binary, root)) continue;
    const mode =
      typeof file.unixPermissions === "string"
        ? parseInt(file.unixPermissions, 8)
        : (file.unixPermissions ?? 0);
    if (file.dir || ((mode & 0o170000) !== 0 && (mode & 0o170000) !== 0o100000))
      throw new Error("Unexpected native search archive member type: " + name);
    entries.push({ name: basename(name), bytes: await file.async("uint8array") });
  }
  return entries;
}

// Read only exact named regular members from the already hash-verified tar.
// No archive paths are materialized to a filesystem.
function tarMembers(archive: Uint8Array, binary: string, root: string): ReleaseMember[] {
  const tar = NodeZlib.gunzipSync(archive, { maxOutputLength: MAX_TAR_BYTES });
  const entries: ReleaseMember[] = [];
  let offset = 0;
  const field = (header: Buffer, start: number, length: number) =>
    header
      .subarray(start, start + length)
      .toString("utf8")
      .split("\0", 1)[0]!;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const rawSize = field(header, 124, 12).trim();
    if (!/^[0-7]+$/.test(rawSize)) throw new Error("Invalid tar member size.");
    const size = parseInt(rawSize, 8);
    const start = offset + 512;
    if (!Number.isSafeInteger(size) || start + size > tar.length)
      throw new Error("Invalid tar member extent.");
    const prefix = field(header, 345, 155);
    const name = normalizedMember((prefix ? prefix + "/" : "") + field(header, 0, 100));
    if (isNeeded(name, binary, root)) {
      const type = header[156];
      if (type !== 0 && type !== 48)
        throw new Error("Native search member is not a regular file: " + name);
      entries.push({ name: basename(name), bytes: tar.subarray(start, start + size) });
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  return entries;
}

export async function extractPinnedSearchArchive(input: {
  readonly archive: Uint8Array;
  readonly archiveName: string;
  readonly archiveSha256: string;
  readonly binary: string;
}): Promise<PiNativeSearchInput> {
  if (
    input.archive.byteLength > MAX_SEARCH_ARCHIVE_BYTES ||
    sha256(input.archive) !== input.archiveSha256
  )
    throw new Error("Native search archive failed its pinned SHA-256 check: " + input.archiveName);
  const root = input.archiveName.replace(/\.(?:tar\.gz|zip)$/, "");
  const members = input.archiveName.endsWith(".zip")
    ? await zipMembers(input.archive, input.binary, root)
    : input.archiveName.endsWith(".tar.gz")
      ? tarMembers(input.archive, input.binary, root)
      : (() => {
          throw new Error("Unsupported native search release archive.");
        })();
  const files = members.filter((member) => member.name === input.binary);
  const notices: Record<string, string> = {};
  for (const member of members) {
    if (!noticeFilename.test(member.name)) continue;
    if (
      Object.hasOwn(notices, member.name) ||
      member.bytes.length === 0 ||
      member.bytes.length > 128 * 1024
    )
      throw new Error("Invalid or duplicate native search license notice.");
    notices[member.name] = new TextDecoder("utf-8", { fatal: true }).decode(member.bytes);
  }
  if (files.length !== 1 || Object.keys(notices).length === 0)
    throw new Error("Expected one executable and license notices in " + input.archiveName);
  return { bytes: files[0]!.bytes, notices };
}

async function archiveBytes(
  tool: PiNativeSearchTool,
  target: PiNativeSearchTarget,
): Promise<Uint8Array> {
  const { archive, archiveSha256 } = nativePins[tool].artifacts[target];
  const cache = process.env.EXODUS_NATIVE_SEARCH_ARCHIVE_DIR?.trim();
  if (cache) {
    const file = NodePath.join(cache, archive);
    const stat = await NodeFSP.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SEARCH_ARCHIVE_BYTES)
      throw new Error("Invalid cached native search archive: " + archive);
    const bytes = await NodeFSP.readFile(file);
    if (sha256(bytes) !== archiveSha256)
      throw new Error("Cached native search archive checksum mismatch: " + archive);
    return bytes;
  }
  // Only release-build code fetches these exact versioned official URLs.
  // @effect-diagnostics-next-line globalFetch:off - The release-only async archive reader enforces its byte bound on the native response stream.
  const response = await fetch(nativePins[tool].releaseBaseUrl + "/" + archive, {
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok || !response.body || new URL(response.url).protocol !== "https:")
    throw new Error("Could not acquire native search archive: " + archive);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.byteLength;
      if (total > MAX_SEARCH_ARCHIVE_BYTES)
        throw new Error("Native search archive is oversized: " + archive);
      chunks.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = Buffer.concat(chunks, total);
  if (sha256(bytes) !== archiveSha256)
    throw new Error("Native search archive checksum mismatch: " + archive);
  return bytes;
}

async function fetchPinnedTool(tool: PiNativeSearchTool, target: PiNativeSearchTarget) {
  const pin = nativePins[tool].artifacts[target];
  return extractPinnedSearchArchive({
    archive: await archiveBytes(tool, target),
    archiveName: pin.archive,
    archiveSha256: pin.archiveSha256,
    binary: pin.binary,
  });
}

const stageSearch = async (root: string, platform: string, arch: string) => {
  const targets = piNativeSearchTargets(platform, arch);
  if (targets.length === 0) return;
  const destination = NodePath.join(root, PI_NATIVE_SEARCH_DIRECTORY);
  await NodeFSP.mkdir(destination, { recursive: true });
  for (const target of targets) {
    const rg = await fetchPinnedTool("rg", target);
    const fd = await fetchPinnedTool("fd", target);
    const text = encodePiNativeSearchBundle(target, nativePins, { rg, fd });
    const file = NodePath.join(destination, piNativeSearchBundleFilename(target));
    await NodeFSP.writeFile(file, text, { flag: "wx" });
  }
  await verifySearchDirectory(root, platform, arch);
};

async function verifySearchDirectory(root: string, platform: string, arch: string) {
  for (const target of piNativeSearchTargets(platform, arch)) {
    const file = NodePath.join(
      root,
      PI_NATIVE_SEARCH_DIRECTORY,
      piNativeSearchBundleFilename(target),
    );
    const stat = await NodeFSP.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SEARCH_BUNDLE_BYTES)
      throw new Error("Invalid staged native search data resource.");
    decodePiNativeSearchBundle(await NodeFSP.readFile(file, "utf8"), target, nativePins);
  }
}

class NativeSearchDistributionError extends Schema.TaggedError<NativeSearchDistributionError>()(
  "NativeSearchDistributionError",
  { message: Schema.String, cause: Schema.Defect() },
) {}
const distributionError = (label: string, cause: unknown) =>
  new NativeSearchDistributionError({
    message: label + ": " + String(cause),
    cause,
  });
const effect = <A>(label: string, work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => distributionError(label, cause),
  });

export const stagePiNativeSearch = (root: string, platform: string, arch: string) =>
  effect("Staging pinned native search tools", () => stageSearch(root, platform, arch));

export const verifyPiNativeSearchDirectory = (root: string, platform: string, arch: string) =>
  effect("Verifying native search tools in release directory", () =>
    verifySearchDirectory(root, platform, arch),
  );

function verifySearchAsar(asar: string, platform: string, arch: string) {
  for (const target of piNativeSearchTargets(platform, arch)) {
    const inside = [
      "apps",
      "server",
      "dist",
      PI_NATIVE_SEARCH_DIRECTORY,
      piNativeSearchBundleFilename(target),
    ].join("/");
    const bytes = extractFile(asar, inside);
    if (bytes.length > MAX_SEARCH_BUNDLE_BYTES)
      throw new Error("Packaged native search resource is oversized.");
    decodePiNativeSearchBundle(bytes.toString("utf8"), target, nativePins);
  }
}

export const verifyPiNativeSearchAsar = (asar: string, platform: string, arch: string) =>
  Effect.try({
    try: () => verifySearchAsar(asar, platform, arch),
    catch: (cause) => distributionError("Verifying native search tools in packaged ASAR", cause),
  });

async function verifySearchDesktopOutput(stageDistDir: string, platform: string, arch: string) {
  if (piNativeSearchTargets(platform, arch).length === 0) return;
  const directories = await NodeFSP.readdir(stageDistDir, { withFileTypes: true });
  const asars: string[] = [];
  for (const dir of directories) {
    if (!dir.isDirectory() || !dir.name.startsWith(platform)) continue;
    const base = NodePath.join(stageDistDir, dir.name);
    if (platform === "mac") {
      for (const app of await NodeFSP.readdir(base))
        if (app.endsWith(".app"))
          asars.push(NodePath.join(base, app, "Contents", "Resources", "app.asar"));
    } else if (dir.name.endsWith("-unpacked")) {
      asars.push(NodePath.join(base, "resources", platform === "win" ? "server.asar" : "app.asar"));
    }
  }
  if (asars.length === 0)
    throw new Error("Could not find packaged Host ASAR to verify native search tools.");
  for (const asar of asars) verifySearchAsar(asar, platform, arch);
}
export const verifyPiNativeSearchDesktopOutput = (
  stageDistDir: string,
  platform: string,
  arch: string,
) =>
  effect("Verifying native search tools in packaged desktop output", () =>
    verifySearchDesktopOutput(stageDistDir, platform, arch),
  );
