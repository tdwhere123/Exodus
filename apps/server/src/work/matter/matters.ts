import { AuthFilesystemReadScope } from "@exodus/contracts/access";
import type { BotId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import {
  MatterChangeResult,
  MatterDraft,
  MatterText,
  type MatterChange,
  type MatterQuery,
  type MatterCard,
  type MatterQueryResult,
} from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { authorizeHumanSourceRead } from "../../access/disclosure/SourceAuthorization.ts";
import {
  isVerifiedHumanOperatePrincipal,
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { workbenchReferences } from "../../workspace/files/workbenchDocuments.ts";

const invalid = { _tag: "target_invalidated" } as const;
const fault = { _tag: "internal_fault" } as const;
const unavailable = { kind: "unavailable" } as const;
const decodeResult = Schema.decodeUnknownEffect(MatterChangeResult);
const encodeResult = Schema.encodeEffect(MatterChangeResult);
const encodeDraft = Schema.encodeEffect(Schema.fromJsonString(MatterDraft));
const encodeText = Schema.encodeEffect(Schema.fromJsonString(MatterText));
const encodeIds = Schema.encodeEffect(Schema.fromJsonString(MatterDraft.fields.documentIds));
const draftFromJson = Schema.decodeUnknownEffect(Schema.fromJsonString(MatterDraft));
const textFromJson = Schema.decodeUnknownEffect(Schema.fromJsonString(MatterText));
const idsFromJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(MatterDraft.fields.documentIds),
);
const usableSources = Effect.fn("Matters.usableSources")(function* (
  principal: VerifiedHumanPrincipal,
  refs: readonly SourceRevisionRef[],
) {
  const current: SourceRevisionRef[] = [];
  for (const ref of refs) {
    const source = yield* lookupFormalSource(ref.sourceId);
    if (
      source &&
      source.revision === ref.revision &&
      !source.deletedAt &&
      source.publicationStatus === "committed" &&
      (source.locator.kind === "thread_message" ||
        source.locator.kind === "room_message" ||
        source.locator.kind === "work_artifact") &&
      (yield* authorizeHumanSourceRead(principal, source)).decision === "allow"
    )
      current.push(ref);
  }
  return current;
});
const outputs = Effect.fn("Matters.outputs")(function* (
  principal: VerifiedHumanPrincipal,
  baseDir: string,
  ids: readonly string[],
  viewer?: BotId,
) {
  return principal.scopes.includes(AuthFilesystemReadScope)
    ? yield* workbenchReferences(baseDir, ids, viewer)
    : [];
});
const validDraft = Effect.fn("Matters.validDraft")(function* (
  principal: VerifiedHumanPrincipal,
  baseDir: string,
  draft: MatterDraft,
) {
  return (
    (yield* usableSources(principal, draft.sources)).length === draft.sources.length &&
    (yield* outputs(principal, baseDir, draft.documentIds)).length === draft.documentIds.length
  );
});

const write = Effect.fn("Matters.write")(function* (
  principal: VerifiedHumanPrincipal,
  baseDir: string,
  input: MatterChange,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  if ("draft" in input && !(yield* validDraft(principal, baseDir, input.draft)))
    return yield* Effect.fail(invalid);
  if (input.action === "organize") {
    const matterId = uuidV4Unsafe();
    yield* sql`INSERT INTO exodus_matters(matter_id,version,status,draft_json,updated_at) VALUES(${matterId},1,'active',${yield* encodeDraft(input.draft)},${now})`;
    return { matterId, version: 1 };
  }
  const { matterId, expectedVersion } = input;
  const [before] = yield* sql<{
    version: number;
    draft: string;
  }>`SELECT version,draft_json AS draft FROM exodus_matters WHERE matter_id=${matterId}`;
  if (!before) return yield* Effect.fail(invalid);
  if (before.version !== expectedVersion)
    return yield* Effect.fail({
      _tag: "version_conflict" as const,
      expectedVersion,
      actualVersion: before.version,
    });
  const version = expectedVersion + 1;
  if (input.action === "undo") {
    if (before.version !== 1) return yield* Effect.fail(invalid);
    yield* sql`DELETE FROM exodus_matters WHERE matter_id=${matterId}`;
    return { matterId, version };
  }
  if (input.action === "share") {
    const [bot] =
      yield* sql`SELECT 1 FROM exodus_bots WHERE bot_id=${input.botId} AND lifecycle='active' AND deletion_barrier_at IS NULL`;
    if (!bot) return yield* Effect.fail(invalid);
    // Sharing a decision never shares the private draft, its source pointers or future edits.
    const docIds = input.documentIds ?? [];
    const draft = yield* draftFromJson(before.draft);
    if (
      docIds.some((id) => !draft.documentIds.includes(id)) ||
      (yield* outputs(principal, baseDir, docIds, input.botId)).length !== docIds.length
    )
      return yield* Effect.fail(invalid);
    yield* sql`INSERT INTO exodus_matter_shares(matter_id,bot_id,text_json,document_ids_json)
      VALUES (${matterId},${input.botId},${yield* encodeText(input.text)},${yield* encodeIds(docIds)})
      ON CONFLICT(matter_id,bot_id) DO UPDATE SET text_json=excluded.text_json,document_ids_json=excluded.document_ids_json`;
  }
  if (input.action === "revoke")
    yield* sql`DELETE FROM exodus_matter_shares WHERE matter_id=${matterId} AND bot_id=${input.botId}`;
  yield* sql`UPDATE exodus_matters SET version=${version},updated_at=${now},
    draft_json=COALESCE(${input.action === "edit" ? yield* encodeDraft(input.draft) : null},draft_json),
    status=COALESCE(${input.action === "status" ? input.status : null},status) WHERE matter_id=${matterId}`;
  return { matterId, version };
});

export const changeMatter = Effect.fn("Matters.change")(function* (
  principal: VerifiedHumanPrincipal,
  input: MatterChange,
) {
  if (!isVerifiedHumanOperatePrincipal(principal))
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  const { baseDir } = yield* ServerConfig;
  const admission = yield* CommandAdmission;
  const receipt = yield* admission.admitInternal(
    {
      command: "matter." + input.action,
      requestId: input.requestId,
      payload: input,
      encodeValue: encodeResult,
    },
    write(principal, baseDir, input).pipe(
      Effect.catchTags({
        SchemaError: () => Effect.fail(fault),
        DocumentUnavailable: () => Effect.fail(fault),
      }),
      Effect.map((value) => ({ value, changes: [], effects: [] })),
    ),
  );
  if (receipt.outcome.kind === "error") return yield* Effect.fail(receipt.outcome.error);
  return yield* decodeResult(receipt.outcome.value).pipe(Effect.mapError(() => fault));
});

const read = Effect.fn("Matters.read")(function* (
  principal: VerifiedHumanPrincipal,
  input: MatterQuery,
) {
  const { baseDir } = yield* ServerConfig;
  if (!isVerifiedHumanPrincipal(principal)) return unavailable;
  if (input.action === "preview")
    return (yield* validDraft(principal, baseDir, input.draft))
      ? ({ kind: "preview", draft: input.draft } as const)
      : unavailable;
  const sql = yield* SqlClient.SqlClient;
  const viewer = input.botId;
  const rows = yield* sql<{
    matterId: string;
    version: number;
    status: MatterCard["status"];
    updatedAt: string;
    draft: string;
    share: string | null;
    docIds: string | null;
  }>`
    SELECT m.matter_id AS matterId,m.version,m.status,m.updated_at AS updatedAt,m.draft_json AS draft,s.text_json AS share,s.document_ids_json AS docIds
    FROM exodus_matters m LEFT JOIN exodus_matter_shares s ON m.matter_id=s.matter_id AND s.bot_id=${viewer ?? null}
    WHERE ${input.action === "open" ? sql`m.matter_id=${input.matterId}` : input.history ? sql`m.status='completed'` : sql`m.status<>'completed'`}
    ${viewer ? sql`AND EXISTS(SELECT 1 FROM exodus_bots WHERE bot_id=s.bot_id AND lifecycle='active' AND deletion_barrier_at IS NULL)` : sql``}
    ORDER BY m.updated_at DESC,m.matter_id`;
  const items: MatterCard[] = [];
  for (const row of rows) {
    const draft = yield* draftFromJson(row.draft);
    const text = viewer ? yield* textFromJson(row.share) : draft.text;
    const links = viewer
      ? (yield* idsFromJson(row.docIds)).filter((id) => draft.documentIds.includes(id))
      : draft.documentIds;
    const { matterId, version, status, updatedAt } = row;
    const card = {
      matterId,
      version,
      status,
      updatedAt,
      title: text.title,
      questions: text.questions,
      outputs: yield* outputs(principal, baseDir, links, viewer),
    };
    if (input.action === "open") {
      const shares = viewer
        ? []
        : yield* sql<{
            botId: BotId;
          }>`SELECT bot_id AS botId FROM exodus_matter_shares WHERE matter_id=${matterId} ORDER BY bot_id`;
      return {
        kind: "open",
        card,
        text,
        sources: viewer ? [] : yield* usableSources(principal, draft.sources),
        sharedWith: shares.map((s) => s.botId),
      } as const;
    }
    items.push(card);
  }
  return input.action === "open" ? unavailable : ({ kind: "list", items } as const);
});

export const queryMatters = Effect.fn("Matters.query")(function* (
  principal: VerifiedHumanPrincipal,
  input: MatterQuery,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(read(principal, input)).pipe(
    Effect.mapError(() => fault),
    Effect.map((result): MatterQueryResult => result),
  );
});
