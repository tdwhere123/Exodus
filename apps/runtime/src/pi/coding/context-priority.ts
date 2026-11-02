/**
 * Project-level context loading priority for CodingProfile.
 *
 * Determined rules (tested):
 * 1. Filename priority within a directory (first existing wins):
 *    AGENTS.override.md > AGENTS.md > AGENTS.MD
 * 2. Directory walk: from workspaceRoot down to cwd (root → leaf). All
 *    discovered files are concatenated in that order (closer files last).
 * 3. Skills: only packages already loaded via EX-027 loadSkillFromDirectory
 *    into an allowedRoots registry AND present in enabledSkillIds.
 *    Skill bodies are advertisements (name/description/path) until explicitly
 *    expanded; skills never expand Policy grants.
 * 4. Prompt templates: only `.md` files under allowed `promptRoots` (direct
 *    children). Outside roots → rejected.
 * 5. System section order for CodingProfile:
 *    identity → project_agents → skill_ads → prompt_templates (names only)
 *
 * Malicious / escaped paths cannot break out of allowedRoots / visibleRoot.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { assertPathInsideAllowedRoots } from "../../skills/path-guard.js";
import type { LoadedSkill } from "../../skills/types.js";

export const AGENTS_FILENAME_PRIORITY = [
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.MD",
] as const;

export type ContextFile = {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly content: string;
};

export type PromptTemplateFile = {
  readonly name: string;
  readonly absolutePath: string;
  readonly description: string;
  readonly body: string;
};

export type LoadProjectAgentsOptions = {
  readonly workspaceRoot: string;
  readonly cwd: string;
  readonly allowedRoots: readonly string[];
  /** Max bytes per agents file (default 256 KiB). */
  readonly maxBytes?: number;
};

export type SkillAd = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly directory: string;
};

const DEFAULT_MAX_BYTES = 256 * 1024;

function loadAgentsFromDir(dir: string, maxBytes: number): ContextFile | null {
  for (const filename of AGENTS_FILENAME_PRIORITY) {
    const filePath = path.join(dir, filename);
    try {
      const st = statSync(filePath);
      if (!st.isFile()) continue;
      if (st.size > maxBytes) {
        throw new Error(`agents file exceeds size limit: ${filePath}`);
      }
      const content = readFileSync(filePath, "utf8");
      return {
        absolutePath: filePath,
        relativePath: filename,
        content,
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") continue;
      throw err;
    }
  }
  return null;
}

/**
 * Load AGENTS* files from workspaceRoot → cwd inclusive.
 * Each directory must stay inside allowedRoots.
 */
export function loadProjectAgentsFiles(opts: LoadProjectAgentsOptions): ContextFile[] {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const rootReal = assertPathInsideAllowedRoots(opts.workspaceRoot, opts.allowedRoots);
  const cwdReal = assertPathInsideAllowedRoots(opts.cwd, opts.allowedRoots);

  const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
  if (cwdReal !== rootReal && !cwdReal.startsWith(rootPrefix)) {
    throw new Error("cwd must be inside workspaceRoot");
  }

  const chain: string[] = [];
  let cur = cwdReal;
  for (;;) {
    chain.push(cur);
    if (cur === rootReal) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  chain.reverse(); // root → cwd

  const out: ContextFile[] = [];
  for (const dir of chain) {
    assertPathInsideAllowedRoots(dir, opts.allowedRoots);
    const loaded = loadAgentsFromDir(dir, maxBytes);
    if (loaded) {
      out.push({
        ...loaded,
        relativePath: path.relative(rootReal, loaded.absolutePath) || loaded.relativePath,
      });
    }
  }
  return out;
}

export function skillAdsFromEnabled(
  enabled: readonly LoadedSkill[],
): SkillAd[] {
  return enabled.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    directory: s.directory,
  }));
}

export type LoadPromptTemplatesOptions = {
  readonly promptRoots: readonly string[];
  readonly allowedRoots: readonly string[];
  readonly maxBytes?: number;
};

/**
 * Load direct `.md` children from each prompt root (must be inside allowedRoots).
 */
export function loadPromptTemplates(
  opts: LoadPromptTemplatesOptions,
): PromptTemplateFile[] {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const out: PromptTemplateFile[] = [];
  for (const root of opts.promptRoots) {
    const rootReal = assertPathInsideAllowedRoots(root, opts.allowedRoots);
    let names: string[];
    try {
      names = readdirSync(rootReal);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".md")) continue;
      const abs = assertPathInsideAllowedRoots(path.join(rootReal, name), opts.allowedRoots);
      const st = statSync(abs);
      if (!st.isFile() || st.size > maxBytes) continue;
      const raw = readFileSync(abs, "utf8");
      const { description, body } = parsePromptFrontmatter(raw);
      out.push({
        name: name.replace(/\.md$/i, ""),
        absolutePath: abs,
        description,
        body,
      });
    }
  }
  return out;
}

function parsePromptFrontmatter(raw: string): { description: string; body: string } {
  if (!raw.startsWith("---")) {
    const first = raw.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
    return { description: first.slice(0, 120), body: raw };
  }
  const end = raw.indexOf("\n---", 3);
  if (end === -1) {
    return { description: "", body: raw };
  }
  const fm = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\r?\n/, "");
  let description = "";
  for (const line of fm.split(/\r?\n/)) {
    const m = /^description:\s*(.*)$/.exec(line);
    if (m) description = m[1]!.trim();
  }
  return { description, body };
}

export type CodingContextBundle = {
  readonly agentsFiles: readonly ContextFile[];
  readonly skillAds: readonly SkillAd[];
  readonly promptTemplates: readonly PromptTemplateFile[];
};

export function renderProjectAgentsSection(files: readonly ContextFile[]): string {
  if (files.length === 0) return "";
  return files
    .map((f) => `## ${f.relativePath}\n\n${f.content.trim()}`)
    .join("\n\n");
}

export function renderSkillAdsSection(ads: readonly SkillAd[]): string {
  if (ads.length === 0) return "";
  const lines = ads.map(
    (a) => `- ${a.name}: ${a.description} (path: ${a.directory})`,
  );
  return [
    "Available skills (instructions/materials only; do not expand privileges):",
    ...lines,
  ].join("\n");
}

export function renderPromptTemplateSection(
  templates: readonly PromptTemplateFile[],
): string {
  if (templates.length === 0) return "";
  const lines = templates.map(
    (t) => `- /${t.name}: ${t.description || "(no description)"}`,
  );
  return ["Available prompt templates:", ...lines].join("\n");
}

/** Section order for CodingProfile system prompt composition. */
export const CODING_SECTION_ORDER = [
  "exodus_identity",
  "project_agents",
  "skill_ads",
  "prompt_templates",
] as const;
