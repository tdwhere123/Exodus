/**
 * Local skill package types.
 * A skill is instruction + materials — never a permission source.
 */

export type SkillFrontmatter = {
  readonly name: string;
  readonly description: string;
  /** Relative paths listed in frontmatter; each must exist under the skill dir. */
  readonly resources: readonly string[];
};

export type SkillResource = {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly bytes: Buffer;
  readonly byteLength: number;
};

export type LoadedSkill = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly directory: string;
  readonly entryPath: string;
  readonly body: string;
  readonly frontmatterRaw: string;
  readonly resources: readonly SkillResource[];
  /** sha256 over entry + resources (relative path + bytes). */
  readonly contentHash: string;
  readonly totalBytes: number;
};

export type AttemptSkillPin = {
  readonly attemptId: string;
  readonly skillId: string;
  readonly contentHash: string;
  /** Frozen snapshot at pin time — hot disk updates must not replace this. */
  readonly snapshot: LoadedSkill;
  readonly pinnedAt: string;
};
