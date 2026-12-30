import { ManagedSkillPackage, ManagedSkillFiles, PiPackageFiles } from "@exodus/contracts/bot";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { supportsProtectedPiHost } from "@exodus/provider-core/server/toolCeiling";
import { managedSkillDigest, reviewedPiPackage } from "@exodus/shared/exodusSkills";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { parseDocument } from "yaml";

const decodePackage = Schema.decodeUnknownEffect(ManagedSkillPackage);
const nativeSchema = Schema.fromJsonString(PiPackageFiles);
export const encodeNativeFiles = Schema.encodeEffect(nativeSchema);
const decodeNative = Schema.decodeUnknownEffect(nativeSchema);
export const readNativePackage = Effect.fn("ManagedSkills.readNativePackage")(function* (
  json: string,
  digest: string,
) {
  const files = yield* decodeNative(json).pipe(Effect.mapError(() => invalid));
  const pkg = yield* Effect.try({ try: () => reviewedPiPackage(files), catch: () => invalid });
  if (pkg.digest !== digest) return yield* Effect.fail(invalid);
  return { ...pkg, files };
});

export const managedSkillsSupported = Effect.gen(function* () {
  return supportsProtectedPiHost(yield* HostProcess.Platform, yield* HostProcess.Architecture);
});

export const managedPiPackagesSupported = Effect.gen(function* () {
  // Executable native Pi packages remain restricted to Linux x64 protected execution.
  return (
    (yield* managedSkillsSupported) &&
    (yield* HostProcess.Platform) === "linux" &&
    (yield* HostProcess.Architecture) === "x64"
  );
});

type MetadataRow = Pick<
  ManagedSkillPackage,
  "name" | "description" | "release" | "digest" | "version" | "updatedAt"
> & {
  readonly skillId: string;
  readonly enabled: number;
  readonly resourceCount: number | null;
  readonly nativeJson: string | null;
};

export const hasManagedSkillFiles = Effect.fn("ManagedSkills.hasFiles")(function* (
  sql: SqlClient.SqlClient,
  botId: BotId,
) {
  if (!(yield* managedSkillsSupported)) return false;
  const nativeSupported = yield* managedPiPackagesSupported;
  const [row] = yield* sql`SELECT 1 FROM exodus_bot_skill_configs c
    JOIN exodus_managed_skills p ON p.skill_id = c.skill_id
    WHERE c.bot_id = ${botId} AND c.enabled = 1 AND p.enabled = 1
      AND ((p.native_package IS NULL AND p.files_json IS NOT NULL) ${nativeSupported ? sql`OR p.native_package IS NOT NULL` : sql``})
    LIMIT 1`;
  return row !== undefined;
});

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
    SELECT skill_id AS skillId, name, description, release, digest, enabled, version, updated_at AS updatedAt,
           json_array_length(files_json) AS resourceCount,native_package AS nativeJson
    FROM exodus_managed_skills
    WHERE skill_id > ${options.after ?? ""}
    ${options.skillId === undefined ? sql`` : sql`AND skill_id = ${options.skillId}`}
    ORDER BY skill_id LIMIT ${options.limit ?? 64}
  `;
  const textSupported = yield* managedSkillsSupported;
  const nativeSupported = yield* managedPiPackagesSupported;
  return yield* Effect.forEach(rows, ({ resourceCount, nativeJson, ...row }) =>
    Effect.gen(function* () {
      const native =
        nativeJson === null ? undefined : yield* readNativePackage(nativeJson, row.digest);
      return yield* decodePackage({
        ...row,
        supported: native ? nativeSupported : textSupported,
        enabled: row.enabled === 1,
        ...(native
          ? { source: "pi_package", components: native.components, fileCount: native.files.length }
          : resourceCount === null
            ? { source: "local_markdown" }
            : { source: "local_directory", fileCount: resourceCount + 1 }),
      });
    }).pipe(Effect.orDie),
  );
});

const headerSchema = Schema.Struct({
  // Agent Skills license metadata is retained in the source, never injected into Pi.
  license: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), Schema.isMaxLength(64)),
  description: Schema.String.check(Schema.isPattern(/^[^\r\n]+$/u), Schema.isMaxLength(512)),
  version: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/)),
  ),
});
const quote = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const decodeHeader = Schema.decodeUnknownSync(headerSchema, { onExcessProperty: "error" });
const invalid = { _tag: "configuration_unavailable" } as const;

export const skillFilesJson = Schema.fromJsonString(ManagedSkillFiles);

// A bounded Agent Skills subset. Resources are inert UTF-8 data, never install hooks.
export const parseSkillDocument = (source: string, files?: ManagedSkillFiles) =>
  Effect.try({
    try: () => {
      const digest = managedSkillDigest(source, files);
      const text = source.replace(/^\uFEFF/u, "").replaceAll("\r\n", "\n");
      const end = text.indexOf("\n---\n", 4);
      if (!text.startsWith("---\n") || end < 4 || end > 4096) throw new Error();
      const meta = parseDocument(text.slice(4, end), { schema: "failsafe" });
      if (meta.errors.length || meta.warnings.length || !meta.contents) throw new Error();
      const { name, description, version } = decodeHeader(meta.toJS({ maxAliasCount: 0 }));
      const body = text.slice(end + 5);
      if (!body.trim() || !description.trim() || description.trim() !== description)
        throw new Error();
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
