// @effect-diagnostics nodeBuiltinImport:off -- path grants are resolved on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { FormatConversionError } from "@exodus/contracts/content";
import * as Schema from "effect/Schema";

const isFormatConversionError = Schema.is(FormatConversionError);

export const PROTECTED_HOME_NAMES = [".t3", ".pi", ".codex", ".claude"] as const;

const PROTECTED_COMPONENT =
  /^(?:\.t3|\.pi|\.codex|\.claude|\.ssh|\.gnupg|\.git|\.env(?:\..*)?)$/i;

export const isWithin = (parent: string, candidate: string) => {
  const relative = NodePath.relative(parent, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative));
};

export const protectedRoots = (homeDir: string) =>
  PROTECTED_HOME_NAMES.map((name) => NodePath.resolve(homeDir, name));

export const protectionReason = (candidate: string, homeDir: string) => {
  const resolved = NodePath.resolve(candidate);
  if (protectedRoots(homeDir).some((root) => isWithin(root, resolved))) {
    return "The path is inside a protected tool home.";
  }
  const base = NodePath.basename(resolved);
  if (base === ".env" || base.startsWith(".env.")) return "The path is an environment file.";
  if (resolved.split(/[\\/]/).some((component) => PROTECTED_COMPONENT.test(component))) {
    return "The path uses a protected directory name.";
  }
  return undefined;
};

const relativeSegments = (relativePath: string) => {
  if (relativePath.includes("\0") || NodePath.isAbsolute(relativePath)) return undefined;
  const segments = relativePath.split(/[\\/]/).filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    return undefined;
  }
  return segments;
};

export const resolveGrantedPath = async (input: {
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly homeDir: string;
  readonly mustExist: boolean;
}) => {
  const denied = (detail: string) => new FormatConversionError({ code: "PATH_DENIED", detail });
  const segments = relativeSegments(input.relativePath);
  if (segments === undefined) throw denied("The path escapes the granted workspace.");
  let workspace = NodePath.resolve(input.workspaceRoot);
  try {
    workspace = await NodeFSP.realpath(workspace);
    const info = await NodeFSP.stat(workspace);
    if (!info.isDirectory()) throw denied("The workspace root is not a directory.");
  } catch (cause) {
    if (isFormatConversionError(cause)) throw cause;
    throw denied("The workspace root is not available.");
  }
  const workspaceReason = protectionReason(workspace, input.homeDir);
  if (workspaceReason !== undefined) throw denied(workspaceReason);
  const candidate = NodePath.resolve(workspace, ...segments);
  if (!isWithin(workspace, candidate)) throw denied("The path escapes the granted workspace.");
  const reason = protectionReason(candidate, input.homeDir);
  if (reason !== undefined) throw denied(reason);
  if (!input.mustExist) {
    await NodeFSP.mkdir(NodePath.dirname(candidate), { recursive: true });
    return candidate;
  }
  let resolved = candidate;
  try {
    resolved = await NodeFSP.realpath(candidate);
  } catch {
    throw denied("The source file is not available in the granted workspace.");
  }
  if (!isWithin(workspace, resolved)) throw denied("The path escapes the granted workspace.");
  const resolvedReason = protectionReason(resolved, input.homeDir);
  if (resolvedReason !== undefined) throw denied(resolvedReason);
  const info = await NodeFSP.stat(resolved);
  if (!info.isFile()) throw denied("The source path is not a file.");
  return resolved;
};
