// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fingerprint the selected UTF-8 source, not its filename.
import * as NodeCrypto from "node:crypto";
import { ManagedSkillPackage } from "@exodus/contracts/bot";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { parseDocument } from "yaml";

const decodePackage = Schema.decodeUnknownEffect(ManagedSkillPackage);

export const managedSkillsSupported = Effect.gen(function* () {
  // The protected Pi bridge on native Windows and macOS deliberately has no file skills.
  return (yield* HostProcess.Platform) === "linux" && (yield* HostProcess.Architecture) === "x64";
});

type MetadataRow = Pick<
  ManagedSkillPackage,
  "name" | "description" | "release" | "digest" | "version" | "updatedAt"
> & {
  readonly skillId: string;
  readonly enabled: number;
};

// Do not project the source document. The Host consumes it only after checking the exact grant.
export const readManagedSkillPackages = Effect.fn("ManagedSkills.list")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly after?: string | undefined;
    readonly limit?: number;
    readonly skillId?: string;
  } = {},
) {
  const rows = yield* sql<MetadataRow>`
    SELECT skill_id AS skillId, name, description, release, digest, enabled, version, updated_at AS updatedAt
    FROM exodus_managed_skills
    WHERE skill_id > ${options.after ?? ""}
    ${options.skillId === undefined ? sql`` : sql`AND skill_id = ${options.skillId}`}
    ORDER BY skill_id LIMIT ${options.limit ?? 64}
  `;
  const supported = yield* managedSkillsSupported;
  return yield* Effect.forEach(rows, (row) =>
    decodePackage({ ...row, supported, enabled: row.enabled === 1, source: "local_markdown" }).pipe(
      Effect.orDie,
    ),
  );
});

const headerSchema = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), Schema.isMaxLength(64)),
  description: Schema.String.check(Schema.isPattern(/^[^\r\n]+$/u), Schema.isMaxLength(512)),
  version: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/)),
  ),
});
const quote = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const decodeHeader = Schema.decodeUnknownSync(headerSchema, { onExcessProperty: "error" });
const invalid = { _tag: "configuration_unavailable" } as const;

// A bounded Agent Skills subset: one local Markdown document, no package hooks or extra files.
export const parseSkillDocument = (source: string) =>
  Effect.try({
    try: () => {
      if (new TextEncoder().encode(source).length > 32768 || source.includes("\0"))
        throw new Error();
      const text = source.replace(/^\uFEFF/u, "").replaceAll("\r\n", "\n");
      const end = text.indexOf("\n---\n", 4);
      if (!text.startsWith("---\n") || end < 4 || end > 4096) throw new Error();
      const meta = parseDocument(text.slice(4, end), { schema: "failsafe" });
      if (meta.errors.length || meta.warnings.length || !meta.contents) throw new Error();
      const { name, description, version } = decodeHeader(meta.toJS({ maxAliasCount: 0 }));
      const body = text.slice(end + 5);
      if (!body.trim() || !description.trim() || description.trim() !== description)
        throw new Error();
      const digest = NodeCrypto.createHash("sha256").update(source).digest("hex");
      return {
        name,
        description,
        digest,
        release: version ?? digest.slice(0, 12),
        // Serialize only the validated frontmatter needed by Pi. The rest remains opaque Markdown.
        markdown: `---\nname: ${quote(name)}\ndescription: ${quote(description)}\n---\n${body}`,
      };
    },
    catch: () => invalid,
  });
