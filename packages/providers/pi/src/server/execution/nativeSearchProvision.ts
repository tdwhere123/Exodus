// @effect-diagnostics nodeBuiltinImport:off - Atomic non-replacing hard link and lstat checks for local native executable installation.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  decodePiNativeSearchBundle,
  isPiNativeSearchTarget,
  MAX_SEARCH_BUNDLE_BYTES,
  PI_NATIVE_SEARCH_DIRECTORY,
  PI_NATIVE_SEARCH_TOOLS,
  piNativeSearchBundleFilename,
  type PiNativeSearchPins,
  type PiNativeSearchTool,
} from "@exodus/shared/piNativeSearchBundle";

const missing = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
const existsError = (error: unknown) =>
  (error as NodeJS.ErrnoException | undefined)?.code === "EEXIST";

async function lstatOptional(file: string) {
  try {
    return await NodeFSP.lstat(file);
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

async function ownedDirectory(parent: string, name: string): Promise<string> {
  const dir = NodePath.join(parent, name);
  try {
    await NodeFSP.mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if (!existsError(error)) throw error;
  }
  const stat = await NodeFSP.lstat(dir);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    NodePath.relative(dir, await NodeFSP.realpath(dir)) !== ""
  )
    throw new Error("The default Pi search directory is not an owned regular directory.");
  return dir;
}

async function existingBinary(file: string, platform: string): Promise<boolean> {
  const stat = await lstatOptional(file);
  if (!stat) return false;
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (platform !== "win32" && (stat.mode & 0o111) === 0)
  )
    throw new Error(
      "An existing Pi search executable is not a regular executable file. Repair the installation.",
    );
  // Existing regular user-installed tools are not silently overwritten.
  return true;
}

/** Publish a complete executable atomically, without replacing a racing or existing file. */
async function publishMissingBinary(
  bin: string,
  name: string,
  bytes: Uint8Array,
  platform: string,
) {
  const target = NodePath.join(bin, name);
  if (await existingBinary(target, platform)) return;
  const staging = await NodeFSP.mkdtemp(NodePath.join(bin, ".search-install-"));
  try {
    const temporary = NodePath.join(staging, name);
    await NodeFSP.writeFile(temporary, bytes, { flag: "wx", mode: 0o755 });
    if (platform !== "win32") await NodeFSP.chmod(temporary, 0o755);
    // rename() replaces files on POSIX. A hard link is atomic and cannot replace destination.
    try {
      await NodeFSP.link(temporary, target);
    } catch (error) {
      if (!existsError(error) || !(await existingBinary(target, platform))) throw error;
    }
  } finally {
    await NodeFSP.rm(staging, { recursive: true, force: true });
  }
}

export interface PiNativeSearchProvisionInput {
  readonly baseDir: string;
  readonly agentDir: string;
  /** Fixed Host entry point (or SEA executable), not a provider command or project path. */
  readonly hostEntry: string | undefined;
  readonly platform: string;
  readonly arch: string;
  readonly pins: PiNativeSearchPins;
}

/** No network and no PATH fallback. Only provision absent bins in the Exodus-owned agent directory. */
export async function provisionMissingPiSearchTools(
  input: PiNativeSearchProvisionInput,
): Promise<"ready" | "unbundled" | "custom-agent-dir"> {
  const target = input.platform + "-" + input.arch;
  if (!input.hostEntry || !isPiNativeSearchTarget(target)) return "unbundled";
  if (
    NodePath.relative(
      NodePath.resolve(input.baseDir, "pi", "agent"),
      NodePath.resolve(input.agentDir),
    ) !== ""
  )
    return "custom-agent-dir";
  const bundleFile = NodePath.join(
    NodePath.dirname(input.hostEntry),
    PI_NATIVE_SEARCH_DIRECTORY,
    piNativeSearchBundleFilename(target),
  );
  const resourceStat = await lstatOptional(bundleFile);
  // Source and directly built (non-distributed) Host instances do not have a staged resource.
  if (!resourceStat) return "unbundled";
  if (
    !resourceStat.isFile() ||
    resourceStat.isSymbolicLink() ||
    resourceStat.size > MAX_SEARCH_BUNDLE_BYTES
  )
    throw new Error("The packaged Pi search resource is invalid. Repair the Exodus installation.");

  const base = await NodeFSP.realpath(input.baseDir);
  const pi = await ownedDirectory(base, "pi");
  const agent = await ownedDirectory(pi, "agent");
  const bin = await ownedDirectory(agent, "bin");
  const absent: PiNativeSearchTool[] = [];
  for (const tool of PI_NATIVE_SEARCH_TOOLS) {
    const name = input.pins[tool].artifacts[target].binary;
    if (!(await existingBinary(NodePath.join(bin, name), input.platform))) absent.push(tool);
  }
  if (absent.length === 0) return "ready";
  // Decode and check both resources before writing either missing executable.
  const bundle = decodePiNativeSearchBundle(
    await NodeFSP.readFile(bundleFile, "utf8"),
    target,
    input.pins,
  );
  for (const tool of absent) {
    const entry = bundle[tool];
    await publishMissingBinary(bin, entry.binary, entry.bytes, input.platform);
  }
  return "ready";
}
