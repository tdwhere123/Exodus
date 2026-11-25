import { EventId, type ProjectId, type RunId, type TurnItemId } from "@exodus/contracts";
import {
  AnchorId,
  BindingId,
  ChapterAnchor,
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  CommandEnvelope,
  CompactionId,
  ConversationId,
  CreateChapterMarkPayload,
  DeleteChapterMarkPayload,
  EntityVersion,
  RequestId,
  RenameChapterMarkPayload,
  type DomainProjectionChange,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { CommandAdmission } from "../admission/CommandAdmission.ts";
import * as DomainEvents from "../persistence/DomainEvents.ts";
import {
  eligibleBindingKindForConversation,
  insertChapterAnchorInTx,
  readActiveCompactionHintInTx,
  readActiveDateBoundaryInTx,
  readActiveProjectSwitchInTx,
  readBindingMetaInTx,
  readChapterAnchorByIdInTx,
  readCompactionRecordByIdInTx,
  readConversationAnchors,
  readConversationMetaInTx,
  readConversationTimelineEntriesInTx,
  softDeleteChapterAnchorInTx,
  updateChapterAnchorTitleInTx,
} from "./chapterStore.ts";

export type ChapterServiceError =
  | { readonly _tag: "target_invalidated" }
  | {
      readonly _tag: "version_conflict";
      readonly expectedVersion: EntityVersion;
      readonly actualVersion: EntityVersion;
    }
  | { readonly _tag: "permission_denied" }
  | { readonly _tag: "internal_fault" };

export interface ChapterMutationResult {
  readonly created: boolean;
  readonly anchor: ChapterAnchor;
  readonly changes: ReadonlyArray<DomainProjectionChange>;
}

const COMPACTION_PREVIEW_MAX_CHARS = 160;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const decodeCreateMark = Schema.decodeUnknownEffect(CreateChapterMarkPayload);
const decodeRenameMark = Schema.decodeUnknownEffect(RenameChapterMarkPayload);
const decodeDeleteMark = Schema.decodeUnknownEffect(DeleteChapterMarkPayload);
const encodeAnchor = Schema.encodeEffect(ChapterAnchor);
const decodeIsoDateTimeOption = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString);

function summarizeCompactionPreview(summaryText: string): string {
  const collapsed = summaryText.replace(/\s+/g, " ").trim();
  if (collapsed.length <= COMPACTION_PREVIEW_MAX_CHARS) return collapsed;
  return `${collapsed.slice(0, COMPACTION_PREVIEW_MAX_CHARS - 1).trimEnd()}…`;
}

function formatProjectSwitchTitle(input: {
  readonly projectId: ProjectId | null;
  readonly projectName?: string | null;
}): string {
  if (input.projectId === null) return "Personal space";
  const label = input.projectName?.trim();
  return label !== undefined && label.length > 0 ? label : input.projectId;
}

function extractUtcDateKey(anchoredAt: string): string | null {
  const parsed = decodeIsoDateTimeOption(anchoredAt);
  if (Option.isNone(parsed)) return null;
  const dateKey = DateTime.formatIso(parsed.value).slice(0, 10);
  return DATE_KEY_PATTERN.test(dateKey) ? dateKey : null;
}

function resolveBindingCoordinate(
  entries: ReadonlyArray<{
    readonly bindingId: BindingId;
    readonly turnItemId: TurnItemId;
    readonly displayOrder: number;
    readonly createdAt: string;
  }>,
  bindingId: BindingId,
  turnItemId: TurnItemId | null,
  fallbackNow: string,
): { readonly displayOrder: number; readonly anchoredAt: string } | null {
  if (turnItemId !== null) {
    const match = entries.find(
      (entry) => entry.bindingId === bindingId && entry.turnItemId === turnItemId,
    );
    return match === undefined
      ? null
      : { displayOrder: match.displayOrder, anchoredAt: match.createdAt };
  }
  const firstBindingEntry = entries.find((entry) => entry.bindingId === bindingId);
  if (firstBindingEntry !== undefined) {
    return {
      displayOrder: firstBindingEntry.displayOrder,
      anchoredAt: firstBindingEntry.createdAt,
    };
  }
  return { displayOrder: entries.length, anchoredAt: fallbackNow };
}

const resolveAnchorTargetBindingInTx = Effect.fn(
  "ExodusChapterService.resolveAnchorTargetBindingInTx",
)(function* (sql: SqlClient.SqlClient, conversationId: ConversationId, bindingId: BindingId) {
  const timeline = yield* readConversationTimelineEntriesInTx(sql, conversationId);
  const binding = yield* readBindingMetaInTx(sql, bindingId);
  if (timeline === undefined || binding === undefined) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  const expectedKind = eligibleBindingKindForConversation(timeline.conversation.kind);
  if (binding.conversationId !== conversationId || binding.kind !== expectedKind) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  return { timeline, binding };
});

function emitChangesInTx(
  sql: SqlClient.SqlClient,
  occurredAt: string,
  requestId: RequestId | null,
  changes: ReadonlyArray<DomainProjectionChange>,
) {
  if (changes.length === 0) return Effect.void;
  return DomainEvents.append(
    sql,
    changes.map((change) => ({
      eventId: EventId.make(uuidV4Unsafe()),
      requestId,
      occurredAt,
      change,
    })),
  );
}

const createUserMarkInTx = Effect.fn("ExodusChapterService.createUserMarkInTx")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly conversationId: ConversationId;
    readonly bindingId: BindingId;
    readonly turnItemId: TurnItemId | null;
    readonly title: string;
    readonly anchoredAt?: string;
    readonly anchorId?: AnchorId;
  },
): Effect.fn.Return<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError> {
  const title = input.title.trim();
  if (title.length === 0) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  const { timeline, binding } = yield* resolveAnchorTargetBindingInTx(
    sql,
    input.conversationId,
    input.bindingId,
  );
  const now = DateTime.formatIso(yield* DateTime.now);
  const coordinate = resolveBindingCoordinate(
    timeline.entries,
    binding.bindingId,
    input.turnItemId,
    input.anchoredAt ?? now,
  );
  if (coordinate === null) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  const anchor: ChapterAnchor = {
    anchorId: input.anchorId ?? AnchorId.make(`anchor-${uuidV4Unsafe()}`),
    conversationId: input.conversationId,
    bindingId: binding.bindingId,
    threadId: binding.threadId,
    turnItemId: input.turnItemId,
    kind: "user_mark",
    title,
    projectId: binding.projectId,
    displayOrder: coordinate.displayOrder,
    anchoredAt: input.anchoredAt ?? coordinate.anchoredAt,
    metadata: {},
    deletedAt: null,
    version: EntityVersion.make(1),
    createdAt: now,
    updatedAt: now,
  };
  yield* insertChapterAnchorInTx(sql, anchor);
  return {
    created: true,
    anchor,
    changes: [{ kind: "upsert", entity: { entity: "chapter_anchor", value: anchor } }],
  };
});

const renameChapterMarkInTx = Effect.fn("ExodusChapterService.renameChapterMarkInTx")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly anchorId: AnchorId;
    readonly title: string;
    readonly expectedVersion: EntityVersion;
    readonly updatedAt?: string;
  },
): Effect.fn.Return<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError> {
  const title = input.title.trim();
  if (title.length === 0) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  const existing = yield* readChapterAnchorByIdInTx(sql, input.anchorId);
  if (existing === undefined || existing.deletedAt !== null) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  if (existing.kind === "compaction_hint") {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  if (existing.version !== input.expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: input.expectedVersion,
      actualVersion: existing.version,
    } as const);
  }
  const updated = yield* updateChapterAnchorTitleInTx(sql, {
    anchorId: input.anchorId,
    title,
    expectedVersion: input.expectedVersion,
    updatedAt: input.updatedAt ?? DateTime.formatIso(yield* DateTime.now),
  });
  if (updated === undefined) {
    const latest = yield* readChapterAnchorByIdInTx(sql, input.anchorId);
    if (latest === undefined || latest.deletedAt !== null) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: input.expectedVersion,
      actualVersion: latest.version,
    } as const);
  }
  return {
    created: false,
    anchor: updated,
    changes: [{ kind: "upsert", entity: { entity: "chapter_anchor", value: updated } }],
  };
});

const deleteUserMarkInTx = Effect.fn("ExodusChapterService.deleteUserMarkInTx")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly anchorId: AnchorId;
    readonly expectedVersion: EntityVersion;
    readonly deletedAt?: string;
  },
): Effect.fn.Return<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError> {
  const existing = yield* readChapterAnchorByIdInTx(sql, input.anchorId);
  if (existing === undefined || existing.deletedAt !== null) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  if (existing.kind !== "user_mark") {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  if (existing.version !== input.expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: input.expectedVersion,
      actualVersion: existing.version,
    } as const);
  }
  const deleted = yield* softDeleteChapterAnchorInTx(sql, {
    anchorId: input.anchorId,
    expectedVersion: input.expectedVersion,
    deletedAt: input.deletedAt ?? DateTime.formatIso(yield* DateTime.now),
  });
  if (deleted === undefined) {
    const latest = yield* readChapterAnchorByIdInTx(sql, input.anchorId);
    if (latest === undefined || latest.deletedAt !== null) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: input.expectedVersion,
      actualVersion: latest.version,
    } as const);
  }
  return {
    created: false,
    anchor: deleted,
    changes: [
      {
        kind: "remove",
        key: { entity: "chapter_anchor", anchorId: deleted.anchorId },
        version: deleted.version,
      },
    ],
  };
});

export const recordProjectSwitchAnchorInTx = Effect.fn(
  "ExodusChapterService.recordProjectSwitchInTx",
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly conversationId: ConversationId;
    readonly bindingId: BindingId;
    readonly projectId: ProjectId | null;
    readonly previousProjectId?: ProjectId | null;
    readonly projectName?: string | null;
    readonly turnItemId?: TurnItemId | null;
    readonly anchoredAt?: string;
    readonly pointerTransition?: true;
  },
): Effect.fn.Return<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError> {
  if (!input.pointerTransition) {
    const existing = yield* readActiveProjectSwitchInTx(
      sql,
      input.conversationId,
      input.bindingId,
      input.projectId,
    );
    if (existing !== undefined) return { created: false, anchor: existing, changes: [] };
  }
  const { timeline, binding } = yield* resolveAnchorTargetBindingInTx(
    sql,
    input.conversationId,
    input.bindingId,
  );
  const now = DateTime.formatIso(yield* DateTime.now);
  const targetTurnItemId = input.turnItemId ?? null;
  const coordinate =
    input.pointerTransition && targetTurnItemId === null
      ? { displayOrder: timeline.entries.length, anchoredAt: input.anchoredAt ?? now }
      : resolveBindingCoordinate(
          timeline.entries,
          binding.bindingId,
          targetTurnItemId,
          input.anchoredAt ?? now,
        );
  if (coordinate === null) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  const anchor: ChapterAnchor = {
    anchorId: AnchorId.make(`anchor-${uuidV4Unsafe()}`),
    conversationId: input.conversationId,
    bindingId: binding.bindingId,
    threadId: binding.threadId,
    turnItemId: targetTurnItemId,
    kind: "project_switch",
    title: formatProjectSwitchTitle({
      projectId: input.projectId,
      ...(input.projectName === undefined ? {} : { projectName: input.projectName }),
    }),
    projectId: input.projectId,
    displayOrder: coordinate.displayOrder,
    anchoredAt: input.anchoredAt ?? coordinate.anchoredAt,
    metadata:
      input.previousProjectId === undefined ? {} : { previousProjectId: input.previousProjectId },
    deletedAt: null,
    version: EntityVersion.make(1),
    createdAt: now,
    updatedAt: now,
  };
  yield* insertChapterAnchorInTx(sql, anchor);
  return {
    created: true,
    anchor,
    changes: [{ kind: "upsert", entity: { entity: "chapter_anchor", value: anchor } }],
  };
});

const recordDateBoundaryMarkerIfNeededInTx = Effect.fn(
  "ExodusChapterService.recordDateBoundaryInTx",
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly conversationId: ConversationId;
    readonly bindingId: BindingId;
    readonly turnItemId: TurnItemId | null;
    readonly anchoredAt: string;
  },
): Effect.fn.Return<
  {
    readonly created: boolean;
    readonly anchor: ChapterAnchor | null;
    readonly changes: ReadonlyArray<DomainProjectionChange>;
  },
  ChapterServiceError | SqlError | Schema.SchemaError
> {
  const dateKey = extractUtcDateKey(input.anchoredAt);
  if (dateKey === null) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  const existing = yield* readActiveDateBoundaryInTx(sql, input.conversationId, dateKey);
  if (existing !== undefined) {
    return { created: false, anchor: existing, changes: [] };
  }
  const { timeline, binding } = yield* resolveAnchorTargetBindingInTx(
    sql,
    input.conversationId,
    input.bindingId,
  );
  const hasEarlierDayTurn = timeline.entries.some((entry) => {
    const entryDate = extractUtcDateKey(entry.createdAt);
    return entryDate !== null && entryDate < dateKey;
  });
  if (!hasEarlierDayTurn) {
    return { created: false, anchor: null, changes: [] };
  }
  const coordinate = resolveBindingCoordinate(
    timeline.entries,
    binding.bindingId,
    input.turnItemId,
    input.anchoredAt,
  );
  if (coordinate === null) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  const now = DateTime.formatIso(yield* DateTime.now);
  const anchor: ChapterAnchor = {
    anchorId: AnchorId.make(`anchor-${uuidV4Unsafe()}`),
    conversationId: input.conversationId,
    bindingId: binding.bindingId,
    threadId: binding.threadId,
    turnItemId: input.turnItemId,
    kind: "date_boundary",
    title: dateKey,
    projectId: binding.projectId,
    displayOrder: coordinate.displayOrder,
    anchoredAt: input.anchoredAt,
    metadata: { dateKey },
    deletedAt: null,
    version: EntityVersion.make(1),
    createdAt: now,
    updatedAt: now,
  };
  yield* insertChapterAnchorInTx(sql, anchor);
  return {
    created: true,
    anchor,
    changes: [{ kind: "upsert", entity: { entity: "chapter_anchor", value: anchor } }],
  };
});

const recordCompactionHintMarkerInTx = Effect.fn("ExodusChapterService.recordCompactionHintInTx")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversationId: ConversationId;
      readonly compactionId: CompactionId;
      readonly turnItemId?: TurnItemId | null;
      readonly anchoredAt?: string;
      readonly runId?: RunId | null;
    },
  ): Effect.fn.Return<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError> {
    const existing = yield* readActiveCompactionHintInTx(
      sql,
      input.conversationId,
      input.compactionId,
    );
    if (existing !== undefined) {
      return { created: false, anchor: existing, changes: [] };
    }
    const record = yield* readCompactionRecordByIdInTx(sql, input.compactionId);
    if (record === undefined || record.conversationId !== input.conversationId) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
    const conversation = yield* readConversationMetaInTx(sql, input.conversationId);
    const binding = yield* readBindingMetaInTx(sql, record.bindingId);
    if (conversation === undefined || binding === undefined) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
    const timeline = yield* readConversationTimelineEntriesInTx(sql, input.conversationId);
    if (timeline === undefined) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    const targetTurnItemId = input.turnItemId ?? null;
    const coordinate = resolveBindingCoordinate(
      timeline.entries,
      binding.bindingId,
      targetTurnItemId,
      input.anchoredAt ?? record.createdAt,
    );
    if (coordinate === null) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    const now = DateTime.formatIso(yield* DateTime.now);
    const anchor: ChapterAnchor = {
      anchorId: AnchorId.make(`anchor-${uuidV4Unsafe()}`),
      conversationId: input.conversationId,
      bindingId: record.bindingId,
      threadId: record.threadId,
      turnItemId: targetTurnItemId,
      kind: "compaction_hint",
      title: "Context compacted",
      projectId: binding.projectId,
      displayOrder: coordinate.displayOrder,
      anchoredAt: input.anchoredAt ?? record.createdAt,
      metadata: {
        compactionId: record.compactionId,
        piEntryId: record.piEntryId,
        beforeTokenCount: record.beforeTokenCount,
        afterTokenCount: record.afterTokenCount,
        summaryPreview: summarizeCompactionPreview(record.summaryText),
      },
      deletedAt: null,
      version: EntityVersion.make(1),
      createdAt: now,
      updatedAt: now,
    };
    yield* insertChapterAnchorInTx(sql, anchor);
    return {
      created: true,
      anchor,
      changes: [{ kind: "upsert", entity: { entity: "chapter_anchor", value: anchor } }],
    };
  },
);

type ChapterCommandWrite = Parameters<CommandAdmission["Service"]["admit"]>[1];

function encodeAnchorWriteValue(result: ChapterMutationResult) {
  return encodeAnchor(result.anchor).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    Effect.map((encoded) => ({
      value: encoded as CommandEnvelope["payload"],
      changes: result.changes,
      effects: [],
    })),
  );
}

const handleCreateMarkCommand = Effect.fn("ExodusChapterCommands.createMark")(function* (
  envelope: Parameters<CommandAdmission["Service"]["admit"]>[0],
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = yield* decodeCreateMark(envelope.payload).pipe(
    Effect.mapError(() => ({ _tag: "target_invalidated" }) as const),
  );
  const result = yield* createUserMarkInTx(sql, {
    conversationId: payload.conversationId,
    bindingId: payload.bindingId,
    turnItemId: payload.turnItemId,
    title: payload.title,
  }).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
  );
  return yield* encodeAnchorWriteValue(result);
});

const handleRenameMarkCommand = Effect.fn("ExodusChapterCommands.renameMark")(function* (
  envelope: Parameters<CommandAdmission["Service"]["admit"]>[0],
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = yield* decodeRenameMark(envelope.payload).pipe(
    Effect.mapError(() => ({ _tag: "target_invalidated" }) as const),
  );
  if (envelope.expectedVersion !== null && envelope.expectedVersion !== payload.expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: envelope.expectedVersion,
      actualVersion: payload.expectedVersion,
    } as const);
  }
  const result = yield* renameChapterMarkInTx(sql, {
    anchorId: payload.anchorId,
    title: payload.title,
    expectedVersion: payload.expectedVersion,
  }).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
  );
  return yield* encodeAnchorWriteValue(result);
});

const handleDeleteMarkCommand = Effect.fn("ExodusChapterCommands.deleteMark")(function* (
  envelope: Parameters<CommandAdmission["Service"]["admit"]>[0],
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = yield* decodeDeleteMark(envelope.payload).pipe(
    Effect.mapError(() => ({ _tag: "target_invalidated" }) as const),
  );
  if (envelope.expectedVersion !== null && envelope.expectedVersion !== payload.expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: envelope.expectedVersion,
      actualVersion: payload.expectedVersion,
    } as const);
  }
  const result = yield* deleteUserMarkInTx(sql, {
    anchorId: payload.anchorId,
    expectedVersion: payload.expectedVersion,
  }).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
  );
  return yield* encodeAnchorWriteValue(result);
});

export const chapterCommandHandlers: ReadonlyMap<
  string,
  (envelope: Parameters<CommandAdmission["Service"]["admit"]>[0]) => ChapterCommandWrite
> = new Map<
  string,
  (envelope: Parameters<CommandAdmission["Service"]["admit"]>[0]) => ChapterCommandWrite
>([
  [ChapterCreateMarkCommand, handleCreateMarkCommand],
  [ChapterRenameMarkCommand, handleRenameMarkCommand],
  [ChapterDeleteMarkCommand, handleDeleteMarkCommand],
]);

export class ChapterService extends Context.Service<
  ChapterService,
  {
    readonly listConversationAnchors: (
      conversationId: ConversationId,
    ) => Effect.Effect<ReadonlyArray<ChapterAnchor>, SqlError | Schema.SchemaError>;
    readonly createUserMark: (input: {
      readonly conversationId: ConversationId;
      readonly bindingId: BindingId;
      readonly turnItemId: TurnItemId | null;
      readonly title: string;
      readonly anchoredAt?: string;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError>;
    readonly renameMark: (input: {
      readonly anchorId: AnchorId;
      readonly title: string;
      readonly expectedVersion: EntityVersion;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError>;
    readonly deleteUserMark: (input: {
      readonly anchorId: AnchorId;
      readonly expectedVersion: EntityVersion;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError>;
    readonly recordProjectSwitch: (input: {
      readonly conversationId: ConversationId;
      readonly bindingId: BindingId;
      readonly projectId: ProjectId | null;
      readonly previousProjectId?: ProjectId | null;
      readonly projectName?: string | null;
      readonly turnItemId?: TurnItemId | null;
      readonly anchoredAt?: string;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError>;
    readonly recordDateBoundaryIfNeeded: (input: {
      readonly conversationId: ConversationId;
      readonly bindingId: BindingId;
      readonly turnItemId: TurnItemId | null;
      readonly anchoredAt: string;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<
      {
        readonly created: boolean;
        readonly anchor: ChapterAnchor | null;
        readonly changes: ReadonlyArray<DomainProjectionChange>;
      },
      ChapterServiceError | SqlError | Schema.SchemaError
    >;
    readonly recordCompactionHint: (input: {
      readonly conversationId: ConversationId;
      readonly compactionId: CompactionId;
      readonly turnItemId?: TurnItemId | null;
      readonly anchoredAt?: string;
      readonly requestId?: RequestId | null;
    }) => Effect.Effect<ChapterMutationResult, ChapterServiceError | SqlError | Schema.SchemaError>;
  }
>()("@exodus/server/exodus/chapters/chapterService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const withDomainEvents = <
    A extends { readonly changes: ReadonlyArray<DomainProjectionChange> },
    E,
  >(
    requestId: RequestId | null | undefined,
    program: Effect.Effect<A, E>,
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const result = yield* program;
        const occurredAt = DateTime.formatIso(yield* DateTime.now);
        yield* emitChangesInTx(sql, occurredAt, requestId ?? null, result.changes);
        return result;
      }),
    );

  return ChapterService.of({
    listConversationAnchors: Effect.fn("ChapterService.listConversationAnchors")(
      function* (conversationId) {
        return yield* readConversationAnchors(sql, conversationId);
      },
    ),
    createUserMark: Effect.fn("ChapterService.createUserMark")(function* (input) {
      return yield* withDomainEvents(input.requestId, createUserMarkInTx(sql, input));
    }),
    renameMark: Effect.fn("ChapterService.renameMark")(function* (input) {
      return yield* withDomainEvents(input.requestId, renameChapterMarkInTx(sql, input));
    }),
    deleteUserMark: Effect.fn("ChapterService.deleteUserMark")(function* (input) {
      return yield* withDomainEvents(input.requestId, deleteUserMarkInTx(sql, input));
    }),
    recordProjectSwitch: Effect.fn("ChapterService.recordProjectSwitch")(function* (input) {
      return yield* withDomainEvents(input.requestId, recordProjectSwitchAnchorInTx(sql, input));
    }),
    recordDateBoundaryIfNeeded: Effect.fn("ChapterService.recordDateBoundaryIfNeeded")(
      function* (input) {
        return yield* withDomainEvents(
          input.requestId,
          recordDateBoundaryMarkerIfNeededInTx(sql, input),
        );
      },
    ),
    recordCompactionHint: Effect.fn("ChapterService.recordCompactionHint")(function* (input) {
      return yield* withDomainEvents(input.requestId, recordCompactionHintMarkerInTx(sql, input));
    }),
  });
});

export const layer = Layer.effect(ChapterService, make);
