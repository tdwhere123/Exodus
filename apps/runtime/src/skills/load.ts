import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ErrorCode } from "@exodus/contracts";
import { SkillError, skillError } from "./errors.js";
import { hashSkillContent } from "./hash.js";
import {
  MAX_PACKAGE_BYTES,
  MAX_RESOURCE_BYTES,
  MAX_RESOURCE_COUNT,
  MAX_SKILL_MD_BYTES,
  SKILL_ENTRY_NAME,
} from "./limits.js";
import { parseSkillMarkdown } from "./parse-frontmatter.js";
import { assertPathInsideAllowedRoots } from "./path-guard.js";
import type { LoadedSkill, SkillResource } from "./types.js";

export type LoadSkillOptions = {
  /** Absolute or relative skill package directory containing SKILL.md. */
  readonly skillDirectory: string;
  /** Roots the skill directory (and resources) must stay inside. */
  readonly allowedRoots: readonly string[];
};

function readBoundedFile(filePath: string, maxBytes: number, label: string): Buffer {
  let st;
  try {
    st = statSync(filePath);
  } catch {
    throw skillError(
      label === SKILL_ENTRY_NAME ? "missing_entry" : "missing_resource",
      ErrorCode.NOT_FOUND,
      `${label} not found: ${filePath}`,
    );
  }
  if (!st.isFile()) {
    throw skillError(
      "missing_entry",
      ErrorCode.VALIDATION,
      `${label} is not a regular file: ${filePath}`,
    );
  }
  if (st.size > maxBytes) {
    throw skillError(
      "size_exceeded",
      ErrorCode.RESOURCE_LIMIT,
      `${label} exceeds size limit (${st.size} > ${maxBytes} bytes)`,
    );
  }
  return readFileSync(filePath);
}

/**
 * Load a local skill package from a user-specified directory.
 * Validates path containment, entry presence, resource presence, and size ceilings.
 * Does not grant tools or mutate enabledSkillIds.
 */
export function loadSkillFromDirectory(opts: LoadSkillOptions): LoadedSkill {
  const dirReal = assertPathInsideAllowedRoots(opts.skillDirectory, opts.allowedRoots);
  const entryPath = path.join(dirReal, SKILL_ENTRY_NAME);

  // Entry must also stay inside roots (defensive).
  assertPathInsideAllowedRoots(entryPath, opts.allowedRoots);

  let entryBuf: Buffer;
  try {
    entryBuf = readBoundedFile(entryPath, MAX_SKILL_MD_BYTES, SKILL_ENTRY_NAME);
  } catch (err) {
    if (err instanceof SkillError && err.kind === "missing_entry") {
      throw skillError(
        "missing_entry",
        ErrorCode.NOT_FOUND,
        `SKILL.md missing in skill directory: ${dirReal}`,
      );
    }
    throw err;
  }

  const rawText = entryBuf.toString("utf8");
  const parsed = parseSkillMarkdown(rawText);

  if (parsed.frontmatter.resources.length > MAX_RESOURCE_COUNT) {
    throw skillError(
      "size_exceeded",
      ErrorCode.RESOURCE_LIMIT,
      `skill resource count ${parsed.frontmatter.resources.length} exceeds limit ${MAX_RESOURCE_COUNT}`,
    );
  }

  const resources: SkillResource[] = [];
  let totalBytes = entryBuf.byteLength;

  for (const rel of parsed.frontmatter.resources) {
    if (path.isAbsolute(rel) || rel.split(/[/\\]/).includes("..")) {
      throw skillError(
        "path_escape",
        ErrorCode.VALIDATION,
        `resource path must be relative without '..': ${rel}`,
      );
    }
    const abs = assertPathInsideAllowedRoots(path.join(dirReal, rel), opts.allowedRoots);
    // Ensure resource stays under the skill directory itself as well.
    const skillPrefix = dirReal.endsWith(path.sep) ? dirReal : dirReal + path.sep;
    if (abs !== dirReal && !abs.startsWith(skillPrefix)) {
      throw skillError(
        "path_escape",
        ErrorCode.FORBIDDEN,
        `resource resolves outside skill directory: ${rel}`,
      );
    }

    let buf: Buffer;
    try {
      buf = readBoundedFile(abs, MAX_RESOURCE_BYTES, rel);
    } catch (err) {
      if (
        err instanceof SkillError &&
        (err.kind === "missing_resource" || err.kind === "missing_entry")
      ) {
        throw skillError(
          "missing_resource",
          ErrorCode.NOT_FOUND,
          `declared resource missing: ${rel}`,
        );
      }
      throw err;
    }
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_PACKAGE_BYTES) {
      throw skillError(
        "size_exceeded",
        ErrorCode.RESOURCE_LIMIT,
        `skill package exceeds total size limit (${totalBytes} > ${MAX_PACKAGE_BYTES} bytes)`,
      );
    }
    resources.push({
      relativePath: rel,
      absolutePath: abs,
      bytes: buf,
      byteLength: buf.byteLength,
    });
  }

  const hashParts: Array<string | Uint8Array> = [SKILL_ENTRY_NAME, entryBuf];
  for (const r of resources) {
    hashParts.push(r.relativePath, r.bytes);
  }
  const contentHash = hashSkillContent(hashParts);

  return {
    id: parsed.frontmatter.name,
    name: parsed.frontmatter.name,
    description: parsed.frontmatter.description,
    directory: dirReal,
    entryPath,
    body: parsed.body,
    frontmatterRaw: parsed.frontmatterRaw,
    resources,
    contentHash,
    totalBytes,
  };
}
