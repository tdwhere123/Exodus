/**
 * Self-justified size ceilings for local skill packages (instruction + materials).
 * Skills are not a binary/market distribution channel — keep packages small.
 *
 * - SKILL.md: 256 KiB — ample for detailed procedures; larger docs belong as linked resources.
 * - Single resource: 512 KiB — notes/snippets/checklists, not media blobs.
 * - Whole package: 2 MiB — SKILL.md + resources combined.
 * - Resource count: 64 — enough for structured packs without unbounded directory walks.
 */
export const MAX_SKILL_MD_BYTES = 256 * 1024;
export const MAX_RESOURCE_BYTES = 512 * 1024;
export const MAX_PACKAGE_BYTES = 2 * 1024 * 1024;
export const MAX_RESOURCE_COUNT = 64;

export const SKILL_ENTRY_NAME = "SKILL.md";
