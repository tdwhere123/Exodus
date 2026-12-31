// @effect-diagnostics nodeBuiltinImport:off - Contents are small fixed native release resources, never browser input.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";

export const PI_NATIVE_SEARCH_TOOLS = ["rg", "fd"] as const;
export type PiNativeSearchTool = (typeof PI_NATIVE_SEARCH_TOOLS)[number];
export const PI_NATIVE_SEARCH_TARGETS = [
  "linux-x64",
  "win32-x64",
  "darwin-x64",
  "darwin-arm64",
] as const;
export type PiNativeSearchTarget = (typeof PI_NATIVE_SEARCH_TARGETS)[number];
export const PI_NATIVE_SEARCH_DIRECTORY = "pi-native-search";
export const MAX_SEARCH_ARCHIVE_BYTES = 16 * 1024 * 1024;
export const MAX_SEARCH_BINARY_BYTES = 24 * 1024 * 1024;
export const MAX_SEARCH_BUNDLE_BYTES = 32 * 1024 * 1024;

type SearchArtifactPin = {
  readonly archive: string;
  readonly archiveSha256: string;
  readonly binary: string;
};
export type PiNativeSearchPins = Record<
  PiNativeSearchTool,
  {
    readonly version: string;
    readonly releaseBaseUrl: string;
    readonly artifacts: Record<PiNativeSearchTarget, SearchArtifactPin>;
  }
>;

export const isPiNativeSearchTarget = (target: string): target is PiNativeSearchTarget =>
  PI_NATIVE_SEARCH_TARGETS.some((supported) => supported === target);

export function piNativeSearchTargets(platform: string, arch: string): PiNativeSearchTarget[] {
  const normalized = platform === "mac" ? "darwin" : platform === "win" ? "win32" : platform;
  const targets =
    arch === "universal" && normalized === "darwin"
      ? ["darwin-x64", "darwin-arm64"]
      : [normalized + "-" + arch];
  return targets.filter(isPiNativeSearchTarget);
}

export const piNativeSearchBundleFilename = (target: PiNativeSearchTarget) => target + ".json";
export const sha256 = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

export function matchesSearchBinaryTarget(
  bytes: Uint8Array,
  target: PiNativeSearchTarget,
): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (target === "linux-x64") {
    return (
      bytes.length >= 64 &&
      view.getUint32(0, false) === 0x7f454c46 &&
      bytes[4] === 2 &&
      bytes[5] === 1 &&
      view.getUint16(18, true) === 62
    );
  }
  if (target === "win32-x64") {
    if (bytes.length < 64 || view.getUint16(0, true) !== 0x5a4d) return false;
    const offset = view.getUint32(0x3c, true);
    return (
      offset >= 64 &&
      offset <= bytes.length - 26 &&
      view.getUint32(offset, true) === 0x00004550 &&
      view.getUint16(offset + 4, true) === 0x8664 &&
      view.getUint16(offset + 24, true) === 0x20b
    );
  }
  return (
    bytes.length >= 32 &&
    view.getUint32(0, true) === 0xfeedfacf &&
    view.getUint32(4, true) === (target === "darwin-arm64" ? 0x0100000c : 0x01000007)
  );
}

export type PiNativeSearchInput = {
  readonly bytes: Uint8Array;
  readonly notices: Readonly<Record<string, string>>;
};
export type PiNativeSearchEntry = PiNativeSearchInput & { readonly binary: string };
export type PiNativeSearchBundle = Record<PiNativeSearchTool, PiNativeSearchEntry>;

const validNotices = (value: unknown): value is Readonly<Record<string, string>> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length > 0 &&
  Object.keys(value).length <= 8 &&
  Object.entries(value).every(
    ([name, text]) =>
      /^(?:LICENSE|COPYING|UNLICENSE|NOTICE)[A-Za-z0-9_.-]*$/i.test(name) &&
      typeof text === "string" &&
      text.length > 0 &&
      text.length <= 128 * 1024,
  );

function requireBytes(bytes: Uint8Array, target: PiNativeSearchTarget) {
  if (bytes.length > MAX_SEARCH_BINARY_BYTES || !matchesSearchBinaryTarget(bytes, target))
    throw new Error("Native search executable does not match protected target " + target);
}

/** Build stage provides the exact executable and notices extracted after archive SHA verification. */
export function encodePiNativeSearchBundle(
  target: PiNativeSearchTarget,
  pins: PiNativeSearchPins,
  inputs: Record<PiNativeSearchTool, PiNativeSearchInput>,
): string {
  const tools = Object.fromEntries(
    PI_NATIVE_SEARCH_TOOLS.map((tool) => {
      const input = inputs[tool];
      const pin = pins[tool].artifacts[target];
      requireBytes(input.bytes, target);
      if (!validNotices(input.notices))
        throw new Error("Native search license notices are missing or invalid.");
      return [
        tool,
        {
          version: pins[tool].version,
          archiveSha256: pin.archiveSha256,
          binary: pin.binary,
          binarySha256: sha256(input.bytes),
          binarySize: input.bytes.length,
          gzipBase64: NodeZlib.gzipSync(input.bytes, { level: 9 }).toString("base64"),
          notices: input.notices,
        },
      ];
    }),
  );
  const json = JSON.stringify({ version: 1, target, tools });
  if (Buffer.byteLength(json) > MAX_SEARCH_BUNDLE_BYTES)
    throw new Error("Native search bundle is oversized.");
  return json;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Malformed native search resource.");
  return value as Record<string, unknown>;
}

function decodeEntry(
  raw: unknown,
  tool: PiNativeSearchTool,
  target: PiNativeSearchTarget,
  pins: PiNativeSearchPins,
): PiNativeSearchEntry {
  const entry = object(raw);
  const pin = pins[tool].artifacts[target];
  if (
    entry.version !== pins[tool].version ||
    entry.archiveSha256 !== pin.archiveSha256 ||
    entry.binary !== pin.binary ||
    typeof entry.binarySize !== "number" ||
    !Number.isSafeInteger(entry.binarySize) ||
    entry.binarySize <= 0 ||
    entry.binarySize > MAX_SEARCH_BINARY_BYTES ||
    typeof entry.binarySha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(entry.binarySha256) ||
    typeof entry.gzipBase64 !== "string" ||
    !validNotices(entry.notices)
  ) {
    throw new Error("Native search resource does not match the pinned release: " + tool);
  }
  const encoded = Buffer.from(entry.gzipBase64, "base64");
  if (encoded.length > MAX_SEARCH_ARCHIVE_BYTES || encoded.toString("base64") !== entry.gzipBase64)
    throw new Error("Malformed native search gzip payload: " + tool);
  const bytes = NodeZlib.gunzipSync(encoded, { maxOutputLength: MAX_SEARCH_BINARY_BYTES });
  if (bytes.length !== entry.binarySize || sha256(bytes) !== entry.binarySha256)
    throw new Error("Native search executable failed its size or SHA-256 check: " + tool);
  requireBytes(bytes, target);
  return { binary: pin.binary, bytes, notices: entry.notices };
}

/** Identical verifier runs on the stage, extracted installer data, and before local provisioning. */
export function decodePiNativeSearchBundle(
  text: string,
  target: PiNativeSearchTarget,
  pins: PiNativeSearchPins,
): PiNativeSearchBundle {
  if (Buffer.byteLength(text) > MAX_SEARCH_BUNDLE_BYTES)
    throw new Error("Native search bundle is oversized.");
  const bundle = object(JSON.parse(text));
  if (bundle.version !== 1 || bundle.target !== target)
    throw new Error("Native search bundle target mismatch.");
  const tools = object(bundle.tools);
  if (Object.keys(tools).length !== PI_NATIVE_SEARCH_TOOLS.length)
    throw new Error("Native search bundle incomplete.");
  return {
    rg: decodeEntry(tools.rg, "rg", target, pins),
    fd: decodeEntry(tools.fd, "fd", target, pins),
  };
}
