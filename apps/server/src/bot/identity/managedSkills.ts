import { ManageSkillPackagePayload, type ManageSkillPackageCommand } from "@exodus/contracts/bot";
import { SkillId } from "@exodus/contracts/execution";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { BotId, EntityVersion } from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import {
  parseSkillDocument,
  encodeNativeFiles,
  readNativePackage,
  skillFilesJson,
  readManagedSkillPackages,
  managedPiPackagesSupported,
  managedSkillsSupported,
} from "../../host/settings/managedSkillPackages.ts";
import { requireExpectedVersion } from "../../protocol/command/CommandPreconditions.ts";

const decodePayload = Schema.decodeUnknownEffect(ManageSkillPackagePayload);
const invalid = { _tag: "configuration_unavailable" } as const;
const missing = { _tag: "target_invalidated" } as const;

const retireSkill = Effect.fn("ManagedSkills.retire")(function* (
  sql: SqlClient.SqlClient,
  skillId: SkillId,
  version: number,
) {
  const configs = yield* sql<{ readonly botId: string; readonly version: number }>`
    DELETE FROM exodus_bot_skill_configs WHERE skill_id = ${skillId}
    RETURNING bot_id AS botId, version
  `;
  yield* sql`DELETE FROM exodus_managed_skills WHERE skill_id = ${skillId}`;
  const changes: DomainProjectionChange[] = [
    { kind: "remove", key: { entity: "managed_skill", skillId }, version: version + 1 },
  ];
  for (const row of configs)
    changes.push({
      kind: "remove",
      key: { entity: "skill_config", botId: BotId.make(row.botId), skillId },
      version: row.version + 1,
    });
  return changes;
});

export const manageSkillPackageInTx = Effect.fn("ManagedSkills.manage")(function* (
  envelope: CommandEnvelope<typeof ManageSkillPackageCommand>,
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = yield* decodePayload(envelope.payload).pipe(Effect.mapError(() => invalid));
  const now = DateTime.formatIso(yield* DateTime.now);
  const changes: DomainProjectionChange[] = [];
  const previous =
    payload.operation === "install"
      ? undefined
      : (yield* readManagedSkillPackages(sql, { skillId: payload.skillId }))[0];
  if (payload.operation === "install") {
    if (envelope.expectedVersion !== null) return yield* Effect.fail(invalid);
  } else {
    if (!previous || envelope.expectedVersion === null) return yield* Effect.fail(missing);
    yield* requireExpectedVersion(envelope.expectedVersion, previous.version);
  }
  if (payload.operation === "remove" && previous) {
    const removals = yield* retireSkill(sql, previous.skillId, previous.version);
    return { value: null, changes: removals, effects: [] as const };
  }
  let id: SkillId;
  if (payload.operation === "install" || payload.operation === "upgrade") {
    const supported = payload.piPackage ? managedPiPackagesSupported : managedSkillsSupported;
    if (!(yield* supported)) return yield* Effect.fail(invalid);
    const nativeJson = payload.piPackage
      ? yield* encodeNativeFiles(payload.piPackage.files).pipe(Effect.mapError(() => invalid))
      : null;
    const native =
      payload.piPackage && nativeJson
        ? yield* readNativePackage(nativeJson, payload.piPackage.digest)
        : undefined;
    if (native && (payload.directory || payload.document !== native.document))
      return yield* Effect.fail(invalid);
    const parsed = yield* parseSkillDocument(payload.document, payload.directory?.files);
    const doc = native ? { ...parsed, digest: native.digest, release: native.release } : parsed;
    const installed = yield* readManagedSkillPackages(sql);
    const names = native?.components.skills ?? [doc.name];
    if (
      installed.some(
        (item) =>
          item.skillId !== previous?.skillId &&
          (item.components?.skills ?? [item.name]).some((name) => names.includes(name)),
      )
    )
      return yield* Effect.fail(invalid);
    if (payload.directory && doc.digest !== payload.directory.digest)
      return yield* Effect.fail(invalid);
    const files = payload.directory
      ? yield* Schema.encodeEffect(skillFilesJson)(payload.directory.files).pipe(
          Effect.mapError(() => invalid),
        )
      : null;
    if (previous) {
      // A replacement never silently adopts per-Bot grants made to different source bytes.
      if (
        previous.name !== doc.name ||
        previous.release === doc.release ||
        previous.digest === doc.digest
      )
        return yield* Effect.fail(invalid);
      changes.push(...(yield* retireSkill(sql, previous.skillId, previous.version)));
    } else if (installed.length >= 64) return yield* Effect.fail(invalid);
    id = SkillId.make(`managed:${uuidV4Unsafe()}`);
    yield* sql`
      INSERT INTO exodus_managed_skills(skill_id, name, description, release, digest, document, files_json,native_package, enabled, version, updated_at)
      VALUES(${id}, ${doc.name}, ${doc.description}, ${doc.release}, ${doc.digest}, ${payload.document}, ${files},${nativeJson}, 0, 1, ${now})
    `;
  } else {
    if (!previous) return yield* Effect.fail(missing);
    id = previous.skillId;
    const enabled = payload.operation === "enable";
    if (enabled && !previous.supported) return yield* Effect.fail(invalid);
    if (enabled === previous.enabled) return { value: previous, changes, effects: [] as const };
    yield* sql`UPDATE exodus_managed_skills SET enabled = ${enabled ? 1 : 0}, version = version + 1, updated_at = ${now}
      WHERE skill_id = ${id}`;
    if (!enabled) {
      const revoked = yield* sql<{
        readonly botId: string;
        readonly version: number;
        readonly delegatedWorkers: number;
      }>`
        UPDATE exodus_bot_skill_configs SET enabled = 0, automation = 0, version = version + 1, updated_at = ${now}
        WHERE skill_id = ${id} AND enabled = 1 RETURNING bot_id AS botId, version, delegated_workers AS delegatedWorkers
      `;
      for (const row of revoked)
        changes.push({
          kind: "upsert",
          entity: {
            entity: "skill_config",
            value: {
              botId: BotId.make(row.botId),
              skillId: id,
              enabled: false,
              delegatedWorkers: row.delegatedWorkers === 1,
              automation: false,
              version: EntityVersion.make(row.version),
              updatedAt: now,
            },
          },
        });
    }
  }
  const [value] = yield* readManagedSkillPackages(sql, { skillId: id });
  if (!value) return yield* Effect.fail(missing);
  changes.push({ kind: "upsert", entity: { entity: "managed_skill", value } });
  return { value, changes, effects: [] as const };
});
