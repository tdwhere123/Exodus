import { ErrorCode } from "@exodus/contracts";
import { skillError } from "./errors.js";
import type { SkillFrontmatter } from "./types.js";

/**
 * Minimal YAML-ish frontmatter parser for SKILL.md:
 * ---
 * name: id
 * description: text
 * resources:
 *   - rel/path.md
 * ---
 * body...
 */
export function parseSkillMarkdown(raw: string): {
  frontmatter: SkillFrontmatter;
  frontmatterRaw: string;
  body: string;
} {
  const trimmed = raw.replace(/^\uFEFF/, "");
  if (!trimmed.startsWith("---")) {
    throw skillError(
      "invalid_frontmatter",
      ErrorCode.VALIDATION,
      "SKILL.md must start with YAML frontmatter delimited by ---",
    );
  }
  const end = trimmed.indexOf("\n---", 3);
  if (end < 0) {
    throw skillError(
      "invalid_frontmatter",
      ErrorCode.VALIDATION,
      "SKILL.md frontmatter closing --- not found",
    );
  }
  const frontmatterRaw = trimmed.slice(4, end).trim();
  let body = trimmed.slice(end + 4);
  if (body.startsWith("\n")) body = body.slice(1);

  const lines = frontmatterRaw.split(/\r?\n/);
  let name: string | undefined;
  let description: string | undefined;
  const resources: string[] = [];
  let inResources = false;

  for (const line of lines) {
    const trimmedLine = line.trimEnd();
    if (!trimmedLine.trim()) continue;
    if (/^resources\s*:\s*$/i.test(trimmedLine)) {
      inResources = true;
      continue;
    }
    const resItem = trimmedLine.match(/^\s*-\s+(.+)$/);
    if (inResources && resItem) {
      const p = resItem[1]!.trim().replace(/^["']|["']$/g, "");
      if (p) resources.push(p);
      continue;
    }
    inResources = false;
    const kv = trimmedLine.match(/^([A-Za-z][A-Za-z0-9_]*)\s*:\s*(.*)$/);
    if (!kv) {
      throw skillError(
        "invalid_frontmatter",
        ErrorCode.VALIDATION,
        `unrecognized frontmatter line: ${trimmedLine}`,
      );
    }
    const key = kv[1]!.toLowerCase();
    const value = kv[2]!.trim().replace(/^["']|["']$/g, "");
    if (key === "name") name = value;
    else if (key === "description") description = value;
    else if (key === "resources") {
      // inline empty or single ignored — prefer list form
      if (value && value !== "[]") {
        resources.push(value);
      }
    }
  }

  if (!name) {
    throw skillError(
      "invalid_frontmatter",
      ErrorCode.VALIDATION,
      "SKILL.md frontmatter requires name",
    );
  }
  if (!description) {
    throw skillError(
      "invalid_frontmatter",
      ErrorCode.VALIDATION,
      "SKILL.md frontmatter requires description",
    );
  }

  return {
    frontmatter: { name, description, resources },
    frontmatterRaw,
    body,
  };
}
