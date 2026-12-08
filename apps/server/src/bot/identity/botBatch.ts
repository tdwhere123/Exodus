// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical item digest uses synchronous SHA-256.
import * as NodeCrypto from "node:crypto";
import {
  BotBatchCreateItem,
  BotBatchCreateItemError,
  BotBatchCreateResultCard,
  type BotBatchCreateItemErrorCode,
  type BotBatchCreateResultItem,
} from "@exodus/contracts/bot";
import type { BotId, RequestId, SourceId } from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { ServerProvider } from "@exodus/contracts/host";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import type { PersonaDocuments } from "../persona/storage/PersonaDocuments.ts";
import { authorizeBatchCreateCaller, readEligibleBotBatchResultsInTx } from "./botBatchAuth.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { resolveBotBatchConfiguration } from "./botBatchConfiguration.ts";
import { createBotInTx, readBotById } from "./botStore.ts";

interface StoredBatchRow {
  readonly batchRequestId: string;
  readonly initiatorKind: "user" | "bot";
  readonly initiatorBotId: string | null;
  readonly initiatorBindingId: string | null;
  readonly sourceRef: string | null;
}

interface StoredBatchItemRow {
  readonly itemKey: string;
  readonly itemIndex: number;
  readonly itemDigest: string;
  readonly itemPayloadJson: string;
  readonly status: "succeeded" | "failed";
  readonly botId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

type BatchInitiator =
  | { readonly kind: "user" }
  | { readonly kind: "bot"; readonly caller: ExecutionCallerContext; readonly sourceRef: SourceId };

const decodeBatchItem = Schema.decodeUnknownEffect(BotBatchCreateItem);
const encodeBatchItem = Schema.encodeEffect(Schema.fromJsonString(BotBatchCreateItem));
const decodeStoredBatchItem = Schema.decodeUnknownEffect(Schema.fromJsonString(BotBatchCreateItem));
const decodeBatchCard = Schema.decodeUnknownEffect(BotBatchCreateResultCard);
const decodeItemError = Schema.decodeUnknownSync(BotBatchCreateItemError);

const unavailable = { _tag: "configuration_unavailable" as const };
const fault = { _tag: "internal_fault" as const };

function itemDigestOf(item: BotBatchCreateItem): string {
  const canonical = JSON.stringify({
    name: item.name.trim(),
    avatar: item.avatar ?? null,
    identityColor: item.identityColor.trim(),
    defaultModel: item.defaultModel ?? null,
  });
  return NodeCrypto.createHash("sha256").update(canonical).digest("hex");
}

function mapItemFailure(error: unknown): {
  readonly code: BotBatchCreateItemErrorCode;
  readonly message: string;
} {
  if (typeof error === "object" && error !== null && "_tag" in error) {
    const tag = (error as { readonly _tag: unknown })._tag;
    if (tag === "PersonaIntegrityError") {
      return {
        code: "persona_integrity_error",
        message: "Persona storage failed integrity check.",
      };
    }
    if (tag === "invalid_input") {
      const msg = (error as { readonly message?: unknown }).message;
      return {
        code: "invalid_input",
        message: typeof msg === "string" && msg.trim().length > 0 ? msg : "Invalid Bot fields.",
      };
    }
  }
  return { code: "internal_error", message: "Failed to create Bot." };
}

const readBatchItems = Effect.fn("ExodusBotBatch.readItems")(function* (batchRequestId: RequestId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<StoredBatchItemRow>`
    SELECT item_key AS itemKey, item_index AS itemIndex, item_digest AS itemDigest,
           item_payload_json AS itemPayloadJson, status, bot_id AS botId,
           error_code AS errorCode, error_message AS errorMessage
    FROM exodus_bot_batch_items
    WHERE batch_request_id = ${batchRequestId}
    ORDER BY item_index, item_key
  `;
});

const ensureBatchHeader = Effect.fn("ExodusBotBatch.ensureHeader")(function* (
  batchRequestId: RequestId,
  initiator: BatchInitiator,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [existing] = yield* sql<StoredBatchRow>`
    SELECT batch_request_id AS batchRequestId, initiator_kind AS initiatorKind,
           initiator_bot_id AS initiatorBotId, initiator_binding_id AS initiatorBindingId,
           source_ref AS sourceRef
    FROM exodus_bot_batches
    WHERE batch_request_id = ${batchRequestId}
  `;
  if (existing === undefined) {
    yield* sql`
      INSERT INTO exodus_bot_batches (
        batch_request_id, initiator_kind, initiator_bot_id, initiator_binding_id,
        source_ref, created_at, updated_at
      ) VALUES (
        ${batchRequestId},
        ${initiator.kind},
        ${initiator.kind === "bot" ? initiator.caller.botId : null},
        ${initiator.kind === "bot" ? initiator.caller.bindingId : null},
        ${initiator.kind === "bot" ? initiator.sourceRef : null},
        ${now},
        ${now}
      )
    `;
    return;
  }
  if (
    initiator.kind === "bot" &&
    (existing.initiatorKind !== "bot" ||
      existing.initiatorBotId !== initiator.caller.botId ||
      existing.sourceRef !== initiator.sourceRef)
  ) {
    return yield* Effect.fail({ _tag: "request_conflict", requestId: batchRequestId } as const);
  }
  if (initiator.kind === "bot") {
    const { caller, sourceRef } = initiator;
    const [eligible] = yield* readEligibleBotBatchResultsInTx({ batchRequestId });
    if (
      eligible === undefined ||
      existing.initiatorBindingId !== caller.bindingId ||
      eligible.bindingId !== caller.bindingId ||
      eligible.generation !== caller.generation ||
      eligible.conversationId !== caller.conversationId ||
      eligible.threadId !== caller.threadId ||
      eligible.projectId !== caller.projectId ||
      eligible.botId !== caller.botId ||
      eligible.sourceId !== sourceRef
    ) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
  }
  yield* sql`
    UPDATE exodus_bot_batches SET updated_at = ${now} WHERE batch_request_id = ${batchRequestId}
  `;
});

const upsertBatchItemRow = Effect.fn("ExodusBotBatch.upsertItem")(function* (input: {
  readonly batchRequestId: RequestId;
  readonly itemKey: string;
  readonly itemIndex: number;
  readonly itemDigest: string;
  readonly itemPayloadJson: string;
  readonly status: "succeeded" | "failed";
  readonly botId: BotId | null;
  readonly errorCode: BotBatchCreateItemErrorCode | null;
  readonly errorMessage: string | null;
  readonly now: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bot_batch_items (
      batch_request_id, item_key, item_index, item_digest, item_payload_json,
      status, bot_id, error_code, error_message, created_at, updated_at
    ) VALUES (
      ${input.batchRequestId}, ${input.itemKey}, ${input.itemIndex}, ${input.itemDigest},
      ${input.itemPayloadJson}, ${input.status}, ${input.botId}, ${input.errorCode},
      ${input.errorMessage}, ${input.now}, ${input.now}
    )
    ON CONFLICT (batch_request_id, item_key) DO UPDATE
      SET item_digest = excluded.item_digest,
          item_payload_json = excluded.item_payload_json,
          status = excluded.status,
          bot_id = excluded.bot_id,
          error_code = excluded.error_code,
          error_message = excluded.error_message,
          updated_at = excluded.updated_at
  `;
});

const runBatchItemCreation = Effect.fn("ExodusBotBatch.runItem")(function* (
  item: BotBatchCreateItem,
  documents: PersonaDocuments["Service"] | undefined,
  providers: ReadonlyArray<ServerProvider>,
  portraitIndex: number,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* Effect.result(
    sql.withTransaction(
      Effect.gen(function* () {
        const trimmedName = item.name.trim();
        const trimmedColor = item.identityColor.trim();
        if (trimmedName.length === 0) {
          return yield* Effect.fail({
            _tag: "invalid_input" as const,
            message: "Bot name must not be empty.",
          });
        }
        if (trimmedColor.length === 0) {
          return yield* Effect.fail({
            _tag: "invalid_input" as const,
            message: "Bot identity color must not be empty.",
          });
        }
        const configuration = yield* resolveBotBatchConfiguration(item, providers, portraitIndex);
        return yield* createBotInTx(
          { ...configuration, name: trimmedName, identityColor: trimmedColor },
          documents,
          item.itemKey,
        );
      }),
    ),
  );
});

const processBatchItem = Effect.fn("ExodusBotBatch.processItem")(function* (input: {
  readonly batchRequestId: RequestId;
  readonly rawItem: BotBatchCreateItem;
  readonly prior: StoredBatchItemRow | undefined;
  readonly itemIndex: number;
  readonly retryFailedOnly: boolean;
  readonly now: string;
  readonly documents: PersonaDocuments["Service"] | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly portraitIndex: number;
}) {
  const item = yield* decodeBatchItem(input.rawItem).pipe(Effect.mapError(() => unavailable));
  const itemDigest = itemDigestOf(item);
  if (input.prior?.status === "succeeded") {
    if (!input.retryFailedOnly && input.prior.itemDigest !== itemDigest) {
      return yield* Effect.fail({
        _tag: "request_conflict",
        requestId: input.batchRequestId,
      } as const);
    }
    return { reused: true, changes: [] as ReadonlyArray<DomainProjectionChange> };
  }
  const itemPayloadJson = yield* encodeBatchItem(item).pipe(Effect.mapError(() => unavailable));
  const outcome = yield* runBatchItemCreation(
    item,
    input.documents,
    input.providers,
    input.portraitIndex,
  );
  if (Result.isSuccess(outcome)) {
    yield* upsertBatchItemRow({
      batchRequestId: input.batchRequestId,
      itemKey: item.itemKey,
      itemIndex: input.itemIndex,
      itemDigest,
      itemPayloadJson,
      status: "succeeded",
      botId: outcome.success.result.bot.botId,
      errorCode: null,
      errorMessage: null,
      now: input.now,
    });
    return { reused: false, changes: outcome.success.changes };
  }
  if (
    typeof outcome.failure === "object" &&
    outcome.failure !== null &&
    "_tag" in outcome.failure &&
    outcome.failure._tag === "SqlError"
  ) {
    return yield* Effect.fail(fault);
  }
  const mapped = mapItemFailure(outcome.failure);
  yield* upsertBatchItemRow({
    batchRequestId: input.batchRequestId,
    itemKey: item.itemKey,
    itemIndex: input.itemIndex,
    itemDigest,
    itemPayloadJson,
    status: "failed",
    botId: null,
    errorCode: mapped.code,
    errorMessage: mapped.message,
    now: input.now,
  });
  return { reused: false, changes: [] as ReadonlyArray<DomainProjectionChange> };
});

const buildBatchResultCard = Effect.fn("ExodusBotBatch.buildCard")(function* (
  batchRequestId: RequestId,
  reusedKeys: ReadonlySet<string>,
) {
  const rows = yield* readBatchItems(batchRequestId);
  const items: Array<BotBatchCreateResultItem> = [];
  let succeededCount = 0;
  let failedCount = 0;

  for (const row of rows) {
    if (row.status === "succeeded" && row.botId !== null) {
      const bot = yield* readBotById(row.botId as BotId);
      if (bot === undefined) return yield* Effect.fail(fault);
      succeededCount++;
      items.push({
        itemKey: row.itemKey,
        name: bot.name,
        status: "succeeded",
        botId: bot.botId,
        bot,
        reusedExisting: reusedKeys.has(row.itemKey),
      });
    } else {
      const parsed = yield* decodeStoredBatchItem(row.itemPayloadJson).pipe(
        Effect.orElseSucceed(() => ({
          itemKey: row.itemKey,
          name: row.itemKey,
          identityColor: "",
        })),
      );
      failedCount++;
      items.push({
        itemKey: row.itemKey,
        name: parsed.name,
        status: "failed",
        error: decodeItemError({
          code: row.errorCode ?? "internal_error",
          message: row.errorMessage ?? "Failed to create Bot.",
        }),
      });
    }
  }

  const status =
    failedCount === 0 ? "succeeded" : succeededCount === 0 ? "failed" : "partial_failure";
  return yield* decodeBatchCard({
    kind: "bot_batch_create_result",
    batchRequestId,
    status,
    canRetryFailed: failedCount > 0,
    succeededCount,
    failedCount,
    items,
  }).pipe(Effect.orDie);
});

function validateUniqueItemKeys(items: ReadonlyArray<BotBatchCreateItem>) {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.itemKey)) return false;
    seen.add(item.itemKey);
  }
  return true;
}

export const executeBatchCreateInTx = Effect.fn("ExodusBotBatch.execute")(function* (
  input: {
    readonly batchRequestId: RequestId;
    readonly initiator: BatchInitiator;
    readonly items: ReadonlyArray<BotBatchCreateItem>;
    readonly retryFailedOnly?: boolean;
  },
  documents: PersonaDocuments["Service"] | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
  registryOverride?: ProviderRegistry["Service"],
) {
  if (input.items.length === 0 || !validateUniqueItemKeys(input.items)) {
    return yield* Effect.fail(unavailable);
  }
  if (input.initiator.kind === "bot") {
    yield* authorizeBatchCreateCaller(
      input.initiator.caller,
      input.initiator.sourceRef,
      authorization,
    );
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* ensureBatchHeader(input.batchRequestId, input.initiator, now);

  const priorRows = yield* readBatchItems(input.batchRequestId);
  const priorByKey = new Map(priorRows.map((row) => [row.itemKey, row]));
  if (
    input.retryFailedOnly === true &&
    input.items.some(({ itemKey }) => !priorByKey.has(itemKey))
  ) {
    return yield* Effect.fail({
      _tag: "request_conflict",
      requestId: input.batchRequestId,
    } as const);
  }
  let nextIndex = priorRows.reduce((max, row) => Math.max(max, row.itemIndex + 1), 0);
  const reusedKeys = new Set(
    priorRows.filter((row) => row.status === "succeeded").map((row) => row.itemKey),
  );
  const changes: Array<DomainProjectionChange> = [];
  const registry =
    registryOverride ?? Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry));
  // Registry getProviders is a cached Ref read, not a provider call in the writer.
  const providers =
    input.items.some(({ defaultModel }) => defaultModel != null) && registry
      ? yield* registry.getProviders
      : [];
  const portraitOffset = NodeCrypto.createHash("sha256").update(input.batchRequestId).digest()[0]!;

  for (const rawItem of input.items) {
    const prior = priorByKey.get(rawItem.itemKey);
    const itemIndex = prior?.itemIndex ?? nextIndex++;
    const result = yield* processBatchItem({
      batchRequestId: input.batchRequestId,
      rawItem,
      prior,
      itemIndex,
      retryFailedOnly: input.retryFailedOnly === true,
      now,
      documents,
      providers,
      portraitIndex: portraitOffset + itemIndex,
    });
    if (result.reused) reusedKeys.add(rawItem.itemKey);
    changes.push(...result.changes);
  }

  const card = yield* buildBatchResultCard(input.batchRequestId, reusedKeys);
  return { card, changes: changes as ReadonlyArray<DomainProjectionChange> };
});

export const readRetryItems = Effect.fn("ExodusBotBatch.readRetryItems")(function* (input: {
  readonly batchRequestId: RequestId;
  readonly items?: ReadonlyArray<BotBatchCreateItem>;
}) {
  const priorRows = yield* readBatchItems(input.batchRequestId);
  const overrides = new Map((input.items ?? []).map((item) => [item.itemKey, item]));
  const failedItems: Array<BotBatchCreateItem> = [];
  for (const row of priorRows) {
    if (row.status !== "failed") continue;
    const override = overrides.get(row.itemKey);
    failedItems.push(
      override ??
        (yield* decodeStoredBatchItem(row.itemPayloadJson).pipe(
          Effect.mapError(() => unavailable),
        )),
    );
  }
  return { priorRows, failedItems };
});

export const retryFailedBatchInTx = Effect.fn("ExodusBotBatch.retryFailed")(function* (
  input: {
    readonly batchRequestId: RequestId;
    readonly items?: ReadonlyArray<BotBatchCreateItem>;
  },
  documents: PersonaDocuments["Service"] | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
  registryOverride?: ProviderRegistry["Service"],
) {
  const sql = yield* SqlClient.SqlClient;
  const [existingBatch] = yield* sql<{ readonly batchRequestId: string }>`
    SELECT batch_request_id AS batchRequestId
    FROM exodus_bot_batches WHERE batch_request_id = ${input.batchRequestId}
  `;
  if (existingBatch === undefined)
    return yield* Effect.fail({ _tag: "target_invalidated" as const });
  if (input.items !== undefined && !validateUniqueItemKeys(input.items)) {
    return yield* Effect.fail(unavailable);
  }

  const { priorRows, failedItems } = yield* readRetryItems(input);
  if (failedItems.length === 0) {
    const reusedKeys = new Set(
      priorRows.filter((row) => row.status === "succeeded").map((row) => row.itemKey),
    );
    return {
      card: yield* buildBatchResultCard(input.batchRequestId, reusedKeys),
      changes: [] as ReadonlyArray<DomainProjectionChange>,
    };
  }
  return yield* executeBatchCreateInTx(
    {
      batchRequestId: input.batchRequestId,
      initiator: { kind: "user" },
      items: failedItems,
      retryFailedOnly: true,
    },
    documents,
    authorization,
    registryOverride,
  );
});
