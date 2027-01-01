import { AuthFilesystemReadScope } from "@exodus/contracts/access";
import type {
  BindingId,
  BotId,
  ConversationId,
  RequestId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { SourceRevisionRef } from "@exodus/contracts/source";
import {
  MatterChangeResult,
  MatterDraft,
  MatterText,
  MatterSuggestion,
  type OwnMatterCommand,
  type OwnMatterRecord,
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
import { publishedFeedAddition } from "../../observation/subscription/newsSource.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { workbenchReferences } from "../document/workbenchDocuments.ts";
import { changeCollaborationInTx, readMatterCollaborations } from "./matterCollaboration.ts";
import { queryMatterWorkControl } from "./matterWorkControl.ts";
import {
  acknowledgeMatterResult,
  canRequestMatterWork,
  queryMatterWorkResults,
} from "./matterWork.ts";

const invalid = { _tag: "target_invalidated" } as const;
const fault = { _tag: "internal_fault" } as const;
const unavailable = { kind: "unavailable" } as const;
const decodeResult = Schema.decodeUnknownEffect(MatterChangeResult);
const encodeResult = Schema.encodeEffect(MatterChangeResult);
const encodeDraft = Schema.encodeEffect(Schema.fromJsonString(MatterDraft));
const encodeText = Schema.encodeEffect(Schema.fromJsonString(MatterText));
const encodeSources = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(SourceRevisionRef)));
const encodeIds = Schema.encodeEffect(Schema.fromJsonString(MatterDraft.fields.documentIds));
const draftFromJson = Schema.decodeUnknownEffect(Schema.fromJsonString(MatterDraft));
const textFromJson = Schema.decodeUnknownEffect(Schema.fromJsonString(MatterText));
const suggestionFromJson = Schema.decodeUnknownEffect(Schema.fromJsonString(MatterSuggestion));
const isMatterText = Schema.is(MatterText);
const idsFromJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(MatterDraft.fields.documentIds),
);
type Evidence = Extract<MatterQueryResult, { kind: "open" }>["evidence"][number];
const draftSources = Effect.fn("Matters.draftSources")(function* (
  principal: VerifiedHumanPrincipal,
  refs: readonly SourceRevisionRef[],
  includeEvidence = false,
) {
  const sources: SourceRevisionRef[] = [];
  const evidence: Evidence[] = [];
  for (const [index, ref] of refs.entries()) {
    const source = yield* lookupFormalSource(ref.sourceId);
    if (!source || source.deletedAt || source.revision !== ref.revision) {
      if (includeEvidence) evidence.push({ unavailableIndex: index });
      continue;
    }
    const kind = source.locator.kind;
    const event = kind === "environment_event" && includeEvidence;
    if (!event && kind !== "thread_message" && kind !== "room_message" && kind !== "work_artifact")
      continue;
    const readable =
      source.publicationStatus === "committed" &&
      (yield* authorizeHumanSourceRead(principal, source)).decision === "allow";
    if (event) {
      const target = readable ? yield* publishedFeedAddition(source) : undefined;
      evidence.push(target ? { source: ref, ...target } : { unavailableIndex: index });
    } else if (readable) sources.push(ref);
  }
  return { sources, evidence };
});

const canLinkEvidence = Effect.fn("Matters.canLinkEvidence")(function* (
  principal: VerifiedHumanPrincipal,
  source: SourceRevisionRef,
) {
  const [item] = (yield* draftSources(principal, [source], true)).evidence;
  return item !== undefined && "source" in item;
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
    (yield* draftSources(principal, draft.sources)).sources.length === draft.sources.length &&
    (yield* outputs(principal, baseDir, draft.documentIds)).length === draft.documentIds.length
  );
});

const recordReceipt = Effect.fn("Matters.recordReceipt")(function* (
  matterId: string,
  version: number,
  source: SourceRevisionRef,
  text: MatterText,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_matter_receipts(matter_id,source_id,revision,version,title,goal,next)
    VALUES (${matterId},${source.sourceId},${source.revision},${version},${text.title},
      ${version === 1 ? text.goal.slice(0, 256) : ""},${version === 1 ? text.next.slice(0, 256) : ""})`;
});

const readReceipts = Effect.fn("Matters.readReceipts")(function* (
  principal: VerifiedHumanPrincipal,
  sources: readonly SourceRevisionRef[],
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<
    SourceRevisionRef & {
      matterId: string;
      version: number;
      title: string;
      goal: string;
      next: string;
    }
  >`
    SELECT r.source_id AS sourceId,r.revision,r.matter_id AS matterId,r.version,r.title,r.goal,r.next
    FROM json_each(${yield* encodeSources(sources)}) AS requested
    JOIN exodus_matter_receipts r ON r.source_id=json_extract(requested.value,'$.sourceId')
      AND r.revision=json_extract(requested.value,'$.revision')
    JOIN exodus_matters m ON m.matter_id=r.matter_id
    WHERE EXISTS (SELECT 1 FROM json_each(m.draft_json,'$.sources') link
      WHERE json_extract(link.value,'$.sourceId')=r.source_id AND json_extract(link.value,'$.revision')=r.revision)
    ORDER BY r.rowid`;
  const items = [];
  for (const { sourceId, revision, ...item } of rows) {
    const source = { sourceId, revision };
    if ((yield* draftSources(principal, [source])).sources.length) items.push({ ...item, source });
  }
  return { kind: "receipts", items } as const;
});

const discussionLinks = Effect.fn("Matters.discussionLinks")(function* (
  sources: readonly SourceRevisionRef[],
) {
  const sql = yield* SqlClient.SqlClient;
  const links = [];
  for (const source of sources) {
    const [row] = yield* sql<{
      conversationId: ConversationId;
      messageId: string;
      bindingId: BindingId | null;
      turnItemId: TurnItemId | null;
    }>`
      SELECT COALESCE(b.conversation_id,r.conversation_id) AS conversationId, s.native_id AS messageId,
        b.binding_id AS bindingId, i.turn_item_id AS turnItemId
      FROM exodus_source_refs s
      LEFT JOIN exodus_rooms r ON s.native_kind='room_message' AND r.room_id=s.native_scope_id
      LEFT JOIN exodus_execution_bindings b ON s.native_kind='thread_message' AND b.thread_id=s.native_scope_id
        AND b.kind IN ('bot_main','bot_fork')
      LEFT JOIN exodus_timeline_items i ON i.thread_id=b.thread_id
        AND i.type IN ('user_message','assistant_message') AND json_extract(i.payload_json,'$.messageId')=s.native_id
      WHERE s.source_id=${source.sourceId} AND s.revision=${source.revision}
        AND (r.conversation_id IS NOT NULL OR i.turn_item_id IS NOT NULL)`;
    if (row)
      links.push({
        source,
        conversationId: row.conversationId,
        messageId: row.messageId,
        ...(row.bindingId && row.turnItemId
          ? { bindingId: row.bindingId, turnItemId: row.turnItemId }
          : {}),
      });
  }
  return links;
});

const changeEvidence = Effect.fn("Matters.changeEvidence")(function* (
  principal: VerifiedHumanPrincipal,
  original: MatterDraft,
  input: Extract<MatterChange, { action: "linkEvidence" | "unlinkEvidence" }>,
) {
  const index =
    "unavailableIndex" in input
      ? input.unavailableIndex
      : original.sources.findIndex(
          (ref) => ref.sourceId === input.source.sourceId && ref.revision === input.source.revision,
        );
  if (input.action === "linkEvidence") {
    if (!(yield* canLinkEvidence(principal, input.source))) return yield* Effect.fail(invalid);
    if (index !== -1) return null;
    if (original.sources.length >= 64) return yield* Effect.fail(invalid);
    return { ...original, sources: [...original.sources, input.source] };
  }
  const ref = original.sources[index];
  if (!ref) return yield* Effect.fail(invalid);
  const [item] = (yield* draftSources(principal, [ref], true)).evidence;
  // A hidden link can only be removed by its version-bound slot, never by guessing its ID.
  if (!item || "unavailableIndex" in input !== "unavailableIndex" in item)
    return yield* Effect.fail(invalid);
  return { ...original, sources: original.sources.filter((_, i) => i !== index) };
});

const shareSnapshot = Effect.fn("Matters.shareSnapshot")(function* (
  principal: VerifiedHumanPrincipal,
  baseDir: string,
  input: Extract<MatterChange, { action: "share" }>,
  draft: MatterDraft,
) {
  const sql = yield* SqlClient.SqlClient;
  const [bot] =
    yield* sql`SELECT 1 FROM exodus_bots WHERE bot_id=${input.botId} AND lifecycle='active' AND deletion_barrier_at IS NULL`;
  if (!bot) return yield* Effect.fail(invalid);
  // Sharing a decision never shares the private draft, its source pointers or future edits.
  const docIds = input.documentIds ?? [];
  if (
    docIds.some((id) => !draft.documentIds.includes(id)) ||
    (yield* outputs(principal, baseDir, docIds, input.botId)).length !== docIds.length
  )
    return yield* Effect.fail(invalid);
  yield* sql`INSERT INTO exodus_matter_shares(matter_id,bot_id,text_json,document_ids_json,snapshot_id)
    VALUES (${input.matterId},${input.botId},${yield* encodeText(input.text)},${yield* encodeIds(docIds)},${uuidV4Unsafe()})
    ON CONFLICT(matter_id,bot_id) DO UPDATE SET text_json=excluded.text_json,document_ids_json=excluded.document_ids_json,
      snapshot_id=excluded.snapshot_id,suggestion_json=NULL`;
});

const editDocuments = Effect.fn("Matters.editDocuments")(function* (
  principal: VerifiedHumanPrincipal,
  baseDir: string,
  ids: MatterDraft["documentIds"],
  input: Extract<MatterChange, { action: "editText" }>,
) {
  const { addDocumentId, removeDocumentId, removeUnavailableDocumentIndex: index } = input;
  const selected = [addDocumentId, removeDocumentId, index].filter((value) => value !== undefined);
  if (!selected.length) return ids;
  if (selected.length !== 1 || !principal.scopes.includes(AuthFilesystemReadScope))
    return yield* Effect.fail(invalid);
  const id = index === undefined ? (addDocumentId ?? removeDocumentId) : ids[index];
  if (!id) return yield* Effect.fail(invalid);
  const visible = (yield* outputs(principal, baseDir, [id])).length === 1;
  if (visible !== (index === undefined)) return yield* Effect.fail(invalid);
  if (addDocumentId !== undefined) {
    if (ids.length >= 64 || ids.includes(id)) return yield* Effect.fail(invalid);
    return [...ids, id];
  }
  const target = index ?? ids.indexOf(id);
  if (target < 0) return yield* Effect.fail(invalid);
  return ids.filter((_, i) => i !== target);
});

// All matters have one human-editable draft. Delegated maintenance does not create
// a snapshot or collaboration and can never claim an existing human-created row.
const insertMatterDraftInTx = Effect.fn("Matters.insertDraft")(function* (
  draft: MatterDraft,
  now: string,
  managerBotId: BotId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const matterId = uuidV4Unsafe();
  yield* sql`INSERT INTO exodus_matters(matter_id,version,status,draft_json,updated_at,manager_bot_id)
    VALUES(${matterId},1,'active',${yield* encodeDraft(draft)},${now},${managerBotId})`;
  return { matterId, version: 1 };
});

type OwnedMatterRow = {
  readonly matterId: string;
  readonly version: number;
  readonly status: MatterCard["status"];
  readonly draft: string;
};

const ownMatterRows = Effect.fn("Matters.ownRows")(function* (botId: BotId, matterId?: string) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<OwnedMatterRow>`
    SELECT m.matter_id AS matterId,m.version,m.status,m.draft_json AS draft
    FROM exodus_matters m JOIN exodus_bots b ON b.bot_id=m.manager_bot_id
    WHERE m.manager_bot_id=${botId} AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL
      ${matterId === undefined ? sql`` : sql`AND m.matter_id=${matterId}`}
    ORDER BY m.updated_at DESC,m.matter_id LIMIT 100`;
});

type OwnMatterList = Extract<OwnMatterCommand, { action: "list" }>;
const listOwnedMatters = Effect.fn("Matters.listOwned")(function* (
  botId: BotId,
  input: OwnMatterList,
) {
  const sql = yield* SqlClient.SqlClient;
  const filter = sql`m.manager_bot_id=${botId} AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL
    ${input.status === undefined ? sql`` : sql`AND m.status=${input.status}`}
    ${input.title === undefined ? sql`` : sql`AND instr(lower(json_extract(m.draft_json, '$.text.title')), lower(${input.title}))>0`}`;
  const rank = sql`CASE WHEN m.status IN ('active','ongoing') THEN 0 ELSE 1 END`;
  const [pivot] =
    input.afterMatterId === undefined
      ? []
      : yield* sql<{ rank: number; updatedAt: string; matterId: string }>`
      SELECT ${rank} AS rank,m.updated_at AS updatedAt,m.matter_id AS matterId
      FROM exodus_matters m JOIN exodus_bots b ON b.bot_id=m.manager_bot_id
      WHERE ${filter} AND m.matter_id=${input.afterMatterId}`;
  if (input.afterMatterId !== undefined && !pivot)
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  return yield* sql<OwnedMatterRow>`
    SELECT m.matter_id AS matterId,m.version,m.status,m.draft_json AS draft
    FROM exodus_matters m JOIN exodus_bots b ON b.bot_id=m.manager_bot_id
    WHERE ${filter} ${
      pivot === undefined
        ? sql``
        : sql`AND (
      ${rank}>${pivot.rank} OR (${rank}=${pivot.rank} AND
        (m.updated_at<${pivot.updatedAt} OR (m.updated_at=${pivot.updatedAt} AND m.matter_id>${pivot.matterId})))
    )`
    }
    ORDER BY ${rank},m.updated_at DESC,m.matter_id LIMIT 100`;
});

// The MCP boundary supplies the live Main identity check. It must be repeated
// inside admission, including receipt replays, to avoid stale execution rights.
export const manageOwnMatter = Effect.fn("Matters.manageOwn")(function* (
  botId: BotId,
  requestId: RequestId,
  input: OwnMatterCommand,
  verifyCaller: Effect.Effect<boolean, never, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;
  const denied = { _tag: "permission_denied" } as const;
  const authorize = Effect.gen(function* () {
    if (!(yield* verifyCaller)) return yield* Effect.fail(denied);
    if ("matterId" in input && !(yield* ownMatterRows(botId, input.matterId)).length)
      return yield* Effect.fail(denied);
  });

  if (input.action === "list" || input.action === "read") {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* authorize;
          const rows =
            input.action === "read"
              ? yield* ownMatterRows(botId, input.matterId)
              : yield* listOwnedMatters(botId, input);
          const items: OwnMatterRecord[] = [];
          for (const { matterId, version, status, draft } of rows) {
            const { text } = yield* draftFromJson(draft);
            items.push({
              matterId,
              version,
              status,
              title: text.title,
              text: input.action === "read" ? text : null,
            });
          }
          return items;
        }),
      )
      .pipe(Effect.catchTags({ SchemaError: () => Effect.fail(fault) }));
  }

  const admission = yield* CommandAdmission;
  const write = Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    if (input.action === "create") {
      return yield* insertMatterDraftInTx(
        { text: input.text, sources: [], documentIds: [] },
        now,
        botId,
      );
    }
    const [before] = yield* ownMatterRows(botId, input.matterId);
    if (!before) return yield* Effect.fail(denied);
    if (before.version !== input.expectedVersion)
      return yield* Effect.fail({
        _tag: "version_conflict" as const,
        expectedVersion: input.expectedVersion,
        actualVersion: before.version,
      });
    // A human pause/completion also withdraws further autonomous maintenance.
    if (before.status !== "active" && before.status !== "ongoing")
      return yield* Effect.fail(invalid);
    const original = yield* draftFromJson(before.draft);
    let replacement = original;
    if (input.action === "update") {
      const text: MatterText = {
        title: input.title ?? original.text.title,
        goal: input.goal ?? original.text.goal,
        decisions: input.decisions ?? original.text.decisions,
        progress:
          input.appendProgress === undefined
            ? original.text.progress
            : [original.text.progress, input.appendProgress].filter(Boolean).join("\n"),
        next: input.next ?? original.text.next,
        questions: input.questions ?? original.text.questions,
      };
      if (!isMatterText(text)) return yield* Effect.fail(invalid);
      replacement = { ...original, text };
    }
    const version = input.expectedVersion + 1;
    const [changed] = yield* sql`UPDATE exodus_matters
      SET version=${version},updated_at=${now},draft_json=${yield* encodeDraft(replacement)},
        status=${input.action === "setStatus" ? input.status : before.status}
      WHERE matter_id=${input.matterId} AND manager_bot_id=${botId}
        AND version=${input.expectedVersion} AND status IN ('active','ongoing')
      RETURNING matter_id`;
    if (!changed) return yield* Effect.fail(invalid);
    return { matterId: input.matterId, version };
  }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(fault) }));
  const receipt = yield* admission.admitInternal(
    {
      command: "matter.own." + input.action,
      requestId,
      payload: { botId, input },
      encodeValue: encodeResult,
    },
    write.pipe(
      Effect.map((value) => ({
        value,
        changes: [{ kind: "invalidate", scope: "matters" }] as const,
        effects: [],
      })),
    ),
    authorize,
  );
  if (receipt.outcome.kind === "error") return yield* Effect.fail(receipt.outcome.error);
  return [yield* decodeResult(receipt.outcome.value).pipe(Effect.mapError(() => fault))];
});

const organizeMatter = Effect.fn("Matters.organize")(function* (draft: MatterDraft, now: string) {
  const result = yield* insertMatterDraftInTx(draft, now, null);
  if (draft.sources[0])
    yield* recordReceipt(result.matterId, result.version, draft.sources[0], draft.text);
  return result;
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
  if (input.action === "organize") return yield* organizeMatter(input.draft, now);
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
  if (input.action === "acknowledgeResult") return yield* acknowledgeMatterResult(principal, input);
  if (input.action === "collaborate" || input.action === "revokeCollaboration")
    yield* changeCollaborationInTx(input);
  const version = expectedVersion + 1;
  if (input.action === "undo") {
    if (before.version !== 1) return yield* Effect.fail(invalid);
    const [assigned] = yield* sql`SELECT 1 FROM exodus_matter_work_requests
      WHERE matter_id=${matterId} AND work_item_id IS NOT NULL
      UNION ALL SELECT 1 FROM exodus_execution_bindings
      WHERE kind='bot_main' AND matter_id=${matterId}
      UNION ALL SELECT 1 FROM exodus_observation_rules
      WHERE status <> 'revoked' AND (
        json_extract(action_json, '$.matterId')=${matterId} OR
        json_extract(pending_proposal_json, '$.proposedAction.matterId')=${matterId}
      ) LIMIT 1`;
    if (assigned) return yield* Effect.fail(invalid);
    yield* sql`DELETE FROM exodus_matters WHERE matter_id=${matterId}`;
    return { matterId, version };
  }
  if (input.action === "share")
    yield* shareSnapshot(principal, baseDir, input, yield* draftFromJson(before.draft));
  if (input.action === "revoke")
    yield* sql`DELETE FROM exodus_matter_shares WHERE matter_id=${matterId} AND bot_id=${input.botId}`;
  let replacement: MatterDraft | null = null;
  if (input.action === "edit") {
    // Visibility can change without a matter version bump. Omission never proves removal.
    const original = yield* draftFromJson(before.draft);
    const sources = [...original.sources];
    for (const ref of input.draft.sources) {
      if (!sources.some((s) => s.sourceId === ref.sourceId && s.revision === ref.revision))
        sources.push(ref);
    }
    const documentIds = [...new Set([...original.documentIds, ...input.draft.documentIds])];
    if (sources.length > 64 || documentIds.length > 64) return yield* Effect.fail(invalid);
    replacement = { ...input.draft, sources, documentIds };
  }
  if (input.action === "linkEvidence" || input.action === "unlinkEvidence") {
    replacement = yield* changeEvidence(principal, yield* draftFromJson(before.draft), input);
    if (!replacement) return { matterId, version: expectedVersion };
  }
  if (input.action === "review") {
    const [share] = yield* sql<{
      suggestion: string;
    }>`SELECT suggestion_json AS suggestion FROM exodus_matter_shares
      WHERE matter_id=${matterId} AND bot_id=${input.botId} AND snapshot_id=${input.snapshotId} AND suggestion_json IS NOT NULL`;
    if (!share) return yield* Effect.fail(invalid);
    if (input.decision === "accept") {
      const original = yield* draftFromJson(before.draft);
      const { progress, next } = yield* suggestionFromJson(share.suggestion);
      const text = {
        ...original.text,
        progress: [original.text.progress, progress].filter(Boolean).join("\n"),
        next: next ?? original.text.next,
      };
      if (!isMatterText(text)) return yield* Effect.fail(invalid);
      replacement = { ...original, text };
    }
    // Consume the review key so a delayed tool retry cannot recreate a decided suggestion.
    yield* sql`UPDATE exodus_matter_shares SET suggestion_json=NULL,snapshot_id=${uuidV4Unsafe()} WHERE snapshot_id=${input.snapshotId}`;
  }
  if (input.action === "editText") {
    // The reader may see only some links. Omission must preserve them.
    const original = yield* draftFromJson(before.draft);
    const source = input.source;
    if (source) {
      if (
        original.sources.length >= 64 ||
        original.sources.some(
          (ref) => ref.sourceId === source.sourceId && ref.revision === source.revision,
        ) ||
        !(yield* draftSources(principal, [source])).sources.length
      )
        return yield* Effect.fail(invalid);
      yield* recordReceipt(matterId, version, source, input.text);
    }
    replacement = {
      ...original,
      text: input.text,
      documentIds: yield* editDocuments(principal, baseDir, original.documentIds, input),
      sources: source ? [...original.sources, source] : original.sources,
    };
  }
  if (input.action === "status" && (input.status === "paused" || input.status === "completed")) {
    // Reopening a matter must not revive an earlier delegation.
    yield* sql`UPDATE exodus_matter_work_requests SET invalidated=1 WHERE matter_id=${matterId}`;
  }
  yield* sql`UPDATE exodus_matters SET version=${version},updated_at=${now},
    draft_json=COALESCE(${replacement ? yield* encodeDraft(replacement) : null},draft_json),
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
      encodeValue: (value: MatterChangeResult) =>
        encodeResult(value).pipe(
          Effect.map((encoded) =>
            input.action === "acknowledgeResult"
              ? { ...encoded, reviewedAttemptId: input.attemptId, reviewedResult: input.result }
              : encoded,
          ),
        ),
    },
    write(principal, baseDir, input).pipe(
      Effect.catchTags({
        SchemaError: () => Effect.fail(fault),
        DocumentUnavailable: () => Effect.fail(fault),
      }),
      Effect.map((value) => ({
        value,
        changes:
          input.action === "linkEvidence" && value.version === input.expectedVersion
            ? []
            : ([{ kind: "invalidate", scope: "matters" }] as const),
        effects: [],
      })),
    ),
  );
  if (receipt.outcome.kind === "error") return yield* Effect.fail(receipt.outcome.error);
  return yield* decodeResult(receipt.outcome.value).pipe(Effect.mapError(() => fault));
});

const readFrozenShares = Effect.fn("Matters.readFrozenShares")(function* (matterId: string) {
  const sql = yield* SqlClient.SqlClient;
  const snapshots = yield* sql<{
    botId: BotId;
    snapshotId: string;
    text: string;
    suggestion: string | null;
  }>`SELECT bot_id AS botId,snapshot_id AS snapshotId,text_json AS text,suggestion_json AS suggestion
    FROM exodus_matter_shares WHERE matter_id=${matterId} ORDER BY bot_id`;
  const shares = [];
  for (const snapshot of snapshots)
    shares.push({
      botId: snapshot.botId,
      snapshotId: snapshot.snapshotId,
      text: yield* textFromJson(snapshot.text),
      suggestion: snapshot.suggestion ? yield* suggestionFromJson(snapshot.suggestion) : null,
    });
  return shares;
});

const read = Effect.fn("Matters.read")(function* (
  principal: VerifiedHumanPrincipal,
  input: MatterQuery,
) {
  const { baseDir } = yield* ServerConfig;
  if (!isVerifiedHumanPrincipal(principal)) return unavailable;
  if (input.action === "receipts") return yield* readReceipts(principal, input.sources);
  if (input.action === "preview")
    return (yield* validDraft(principal, baseDir, input.draft))
      ? ({ kind: "preview", draft: input.draft } as const)
      : unavailable;
  if (input.action === "readWorkResult" || input.action === "workResults")
    return yield* queryMatterWorkResults(principal, input);
  const sql = yield* SqlClient.SqlClient;
  if (input.action === "evidenceMatters") {
    if (!(yield* canLinkEvidence(principal, input.source))) return unavailable;
    const items = yield* sql<{ matterId: string; title: string; version: number }>`
      SELECT matter_id AS matterId, json_extract(draft_json,'$.text.title') AS title, version
      FROM exodus_matters
      WHERE EXISTS (SELECT 1 FROM json_each(draft_json,'$.sources') link
        WHERE json_extract(link.value,'$.sourceId')=${input.source.sourceId}
          AND json_extract(link.value,'$.revision')=${input.source.revision})
      ORDER BY updated_at DESC, matter_id`;
    return { kind: "evidenceMatters", items } as const;
  }
  const viewer = input.botId;
  const rows = yield* sql<{
    matterId: string;
    version: number;
    status: MatterCard["status"];
    updatedAt: string;
    draft: string;
    share: string | null;
    docIds: string | null;
    pending: number;
  }>`
    SELECT m.matter_id AS matterId,m.version,m.status,m.updated_at AS updatedAt,m.draft_json AS draft,s.text_json AS share,s.document_ids_json AS docIds,
      (SELECT COUNT(*) FROM exodus_matter_shares p WHERE p.matter_id=m.matter_id AND p.suggestion_json IS NOT NULL) AS pending
    FROM exodus_matters m LEFT JOIN exodus_matter_shares s ON m.matter_id=s.matter_id AND s.bot_id=${viewer ?? null}
    WHERE ${input.action === "open" ? sql`m.matter_id=${input.matterId}` : input.history ? sql`m.status='completed'` : sql`m.status<>'completed'`}
    ${viewer ? sql`AND EXISTS(SELECT 1 FROM exodus_bots WHERE bot_id=s.bot_id AND lifecycle='active' AND deletion_barrier_at IS NULL)` : sql``}
    ORDER BY m.updated_at DESC,m.matter_id`;
  const hydrated = yield* Effect.forEach(rows, (row) =>
    Effect.gen(function* () {
      const draft = yield* draftFromJson(row.draft);
      const text = viewer ? yield* textFromJson(row.share) : draft.text;
      const links = viewer
        ? (yield* idsFromJson(row.docIds)).filter((id) => draft.documentIds.includes(id))
        : draft.documentIds;
      return { row, draft, text, links };
    }),
  );
  // Authorize and stat each distinct output once for this principal/viewer, not
  // once per matter. The preexisting update order stays the same on every card.
  const linkedIds = [...new Set(hydrated.flatMap(({ links }) => links))];
  const references = yield* outputs(principal, baseDir, linkedIds, viewer);
  const positions = new Map(references.map((ref, index) => [ref.documentId, index]));
  const items: MatterCard[] = [];
  for (const { row, draft, text, links } of hydrated) {
    const { matterId, version, status, updatedAt } = row;
    const card = {
      matterId,
      version,
      status,
      updatedAt,
      title: text.title,
      ...(!viewer && row.pending ? { pendingSuggestions: row.pending } : {}),
      questions: text.questions,
      outputs: [...new Set(links)]
        .flatMap((id) => {
          const index = positions.get(id);
          return index === undefined ? [] : [index];
        })
        .sort((a, b) => a - b)
        .map((index) => references[index]!),
    };
    if (input.action === "open") {
      const unavailableDocumentIndices =
        !viewer &&
        isVerifiedHumanOperatePrincipal(principal) &&
        principal.scopes.includes(AuthFilesystemReadScope)
          ? links.flatMap((id, index) => (positions.has(id) ? [] : [index]))
          : [];
      const { sources, evidence } = viewer
        ? { sources: [], evidence: [] }
        : yield* draftSources(principal, draft.sources, true);
      return {
        kind: "open",
        card,
        ...(unavailableDocumentIndices.length ? { unavailableDocumentIndices } : {}),
        ...(!viewer && isVerifiedHumanOperatePrincipal(principal)
          ? {
              canRequestWork:
                canRequestMatterWork(status) && links.every((id) => positions.has(id)),
            }
          : {}),
        text,
        sources,
        evidence,
        discussions: yield* discussionLinks(sources),
        shares: viewer ? [] : yield* readFrozenShares(matterId),
        ...(!viewer ? yield* readMatterCollaborations(matterId) : {}),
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
  const query = read(principal, input);
  // The results list resolves adopted file references without holding the database transaction.
  const result: MatterQueryResult = yield* (
    input.action === "workResults" ? query : sql.withTransaction(query)
  ).pipe(Effect.mapError(() => fault));
  if (
    result.kind !== "open" ||
    input.action !== "open" ||
    input.botId ||
    !isVerifiedHumanOperatePrincipal(principal)
  )
    return result;
  // Work controls are advisory. Preparing adopted files must be outside the draft transaction.
  const workControl = yield* queryMatterWorkControl(principal, input.matterId).pipe(
    Effect.mapError(() => fault),
  );
  return workControl.kind === "unavailable" ? unavailable : { ...result, workControl };
});
