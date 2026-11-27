import {
  ScheduledTaskError,
  ScheduledTaskWebhookDeliveryId,
  type ScheduledTask,
  type ScheduledTaskGetWebhookDeliveryInput,
  type ScheduledTaskGetWebhookDeliveryResult,
  type ScheduledTaskListWebhookDeliveriesInput,
  type ScheduledTaskListWebhookDeliveriesResult,
  type ScheduledTaskRotateWebhookTokenInput,
  type ScheduledTaskWebhookDeliveryOutcome,
} from "@exodus/contracts/legacy-ade";
import { ScheduledTaskId } from "@exodus/contracts/protocol/identity";
import { splitsSurrogatePair } from "@exodus/shared/assistantCitations";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { iso, localNow } from "../schedule/scheduledTaskStore.ts";
import { dedupeError } from "./webhookDedupe.ts";
import {
  redactHeaders,
  redactQuery,
  type RenderedWebhookPrompt,
  type WebhookRequest,
} from "./webhookTemplate.ts";

export const PROMPT_TOO_LONG = "The filled-in prompt is too long.";
const WEBHOOK_DELIVERY_RETENTION = 50;
const WEBHOOK_DEDUPE_DELIVERY_RETENTION = 20;
const WEBHOOK_FILTERED_DELIVERY_RETENTION = 20;

type WebhookLogRequest = WebhookRequest & { readonly body: Uint8Array };

const logError = (
  message: string,
  input: { readonly taskId: ScheduledTaskId; readonly cause?: unknown },
) => new ScheduledTaskError({ message, ...input });

const WEBHOOK_DELIVERY_LOG_BODY_LIMIT = 64 * 1024;
const WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT = 64 * 1024;
const loggedWebhookPrompt = (prompt: string) =>
  prompt.slice(
    0,
    splitsSurrogatePair(prompt, WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT)
      ? WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT - 1
      : WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT,
  );

const LEGACY_DELIVERY_OUTCOMES: ReadonlySet<string> = new Set([
  "accepted",
  "dispatch_failed",
  "rejected_signature",
  "disabled",
  "rate_limited",
  "expired",
]);

const HeadersJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const MissingFieldsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeHeadersJson = Schema.decodeUnknownOption(HeadersJson);
const decodeMissingFieldsJson = Schema.decodeUnknownOption(MissingFieldsJson);
const encodeHeadersJson = Schema.encodeSync(HeadersJson);
const encodeMissingFieldsJson = Schema.encodeSync(MissingFieldsJson);

interface WebhookDeliveryRow {
  readonly delivery_id: string;
  readonly task_id: string;
  readonly received_at: string;
  readonly method: string;
  readonly query: string;
  readonly headers_json: string;
  readonly body: string;
  readonly body_bytes: number;
  readonly body_truncated: number;
  readonly outcome: string;
  readonly signature_verified: number;
  readonly missing_fields_json: string;
  readonly rendered_prompt: string | null;
  readonly pending_window: number;
  readonly error: string | null;
}

export function makeWebhookDeliveryLog(sql: SqlClient.SqlClient) {
  const deliveryHeaders = (row: WebhookDeliveryRow): Readonly<Record<string, string>> =>
    Option.getOrElse(decodeHeadersJson(row.headers_json), () => ({}));
  const decodeDeliverySummary = (row: WebhookDeliveryRow) => ({
    id: ScheduledTaskWebhookDeliveryId.make(row.delivery_id),
    taskId: ScheduledTaskId.make(row.task_id),
    receivedAt: row.received_at,
    method: row.method,
    contentType: deliveryHeaders(row)["content-type"] ?? null,
    bodyBytes: row.body_bytes,
    outcome: row.outcome as ScheduledTaskWebhookDeliveryOutcome,
    signatureVerified: row.signature_verified === 1,
    pendingWindow: row.outcome === "accepted" && row.pending_window === 1,
    missingFields: Option.getOrElse(decodeMissingFieldsJson(row.missing_fields_json), () => []),
    error: row.error,
  });

  const listWebhookDeliveries: (
    input: ScheduledTaskListWebhookDeliveriesInput,
  ) => Effect.Effect<ScheduledTaskListWebhookDeliveriesResult, ScheduledTaskError> = (input) =>
    sql<WebhookDeliveryRow>`
      SELECT d.*, EXISTS (SELECT 1 FROM scheduled_task_webhook_pending p
        WHERE p.delivery_id = d.delivery_id AND p.state IN ('pending', 'dispatching')) AS pending_window
      FROM scheduled_task_webhook_deliveries d WHERE task_id = ${input.id}
      ORDER BY received_at DESC, rowid DESC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => ({
        deliveries: rows
          .filter(
            (row) => input.acceptAnyOutcome === true || LEGACY_DELIVERY_OUTCOMES.has(row.outcome),
          )
          .map(decodeDeliverySummary),
      })),
      Effect.mapError((cause) =>
        logError("Could not list webhook deliveries.", { taskId: input.id, cause }),
      ),
    );

  const getWebhookDelivery: (
    input: ScheduledTaskGetWebhookDeliveryInput,
  ) => Effect.Effect<ScheduledTaskGetWebhookDeliveryResult, ScheduledTaskError> = Effect.fn(
    "ScheduledTaskService.getWebhookDelivery",
  )(function* (input) {
    const rows = yield* sql<WebhookDeliveryRow>`
        SELECT d.*, EXISTS (SELECT 1 FROM scheduled_task_webhook_pending p
          WHERE p.delivery_id = d.delivery_id AND p.state IN ('pending', 'dispatching')) AS pending_window
        FROM scheduled_task_webhook_deliveries d WHERE task_id = ${input.id} AND delivery_id = ${input.deliveryId}
      `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        logError("Could not load webhook delivery.", { taskId: input.id, cause }),
      ),
    );
    const row = rows[0];
    if (
      row === undefined ||
      (input.acceptAnyOutcome !== true && !LEGACY_DELIVERY_OUTCOMES.has(row.outcome))
    ) {
      return yield* logError("Webhook delivery not found.", { taskId: input.id });
    }
    return {
      delivery: {
        ...decodeDeliverySummary(row),
        query: row.query,
        headers: deliveryHeaders(row),
        body: row.body,
        bodyTruncated: row.body_truncated === 1,
        renderedPrompt: row.rendered_prompt,
      },
    };
  });

  const deliveryRequestBody = (request: WebhookLogRequest) => {
    const truncated = request.body.byteLength > WEBHOOK_DELIVERY_LOG_BODY_LIMIT;
    return {
      truncated,
      // Streaming decode drops a character the byte limit split, instead of ending in U+FFFD.
      body: truncated
        ? new TextDecoder().decode(request.body.subarray(0, WEBHOOK_DELIVERY_LOG_BODY_LIMIT), {
            stream: true,
          })
        : request.bodyText,
    };
  };
  const replaceDeliveryRequest = (deliveryId: string, request: WebhookLogRequest) => {
    const logged = deliveryRequestBody(request);
    return sql`UPDATE scheduled_task_webhook_deliveries SET
      method = ${request.method}, query = ${redactQuery(request.query)},
      headers_json = ${encodeHeadersJson(redactHeaders(request.headers))}, body = ${logged.body},
      body_bytes = ${request.body.byteLength}, body_truncated = ${logged.truncated ? 1 : 0}
      WHERE delivery_id = ${deliveryId}`.pipe(Effect.asVoid, Effect.mapError(dedupeError));
  };

  // Each suppression bucket retains its own rows, never real run history.
  const deliveryBucket = (outcome: string, error: string | undefined) =>
    outcome === "filtered"
      ? "filtered"
      : outcome === "duplicate" ||
          outcome === "coalesced" ||
          outcome === "rate_limited" ||
          error === PROMPT_TOO_LONG
        ? "dedupe"
        : "main";
  const pruneDeliveries = (taskId: string, retentionBucket: ReturnType<typeof deliveryBucket>) => {
    const rowBucket = sql.literal(`CASE WHEN outcome = 'filtered' THEN 'filtered'
      WHEN outcome IN ('duplicate', 'coalesced', 'rate_limited') OR error = 'The filled-in prompt is too long.' THEN 'dedupe'
      ELSE 'main' END`);
    return sql`
      DELETE FROM scheduled_task_webhook_deliveries
      WHERE task_id = ${taskId} AND ${rowBucket} = ${retentionBucket}
        AND delivery_id NOT IN (
          SELECT delivery_id FROM scheduled_task_webhook_deliveries
          WHERE task_id = ${taskId} AND ${rowBucket} = ${retentionBucket}
          ORDER BY received_at DESC, rowid DESC
          LIMIT ${retentionBucket === "main" ? WEBHOOK_DELIVERY_RETENTION : retentionBucket === "filtered" ? WEBHOOK_FILTERED_DELIVERY_RETENTION : WEBHOOK_DEDUPE_DELIVERY_RETENTION}
        )
    `;
  };

  const recordDelivery = (input: {
    readonly id: string;
    readonly taskId: ScheduledTaskId;
    readonly receivedAt: string;
    readonly request: WebhookLogRequest;
    readonly outcome: ScheduledTaskWebhookDeliveryOutcome;
    readonly signatureVerified: boolean;
    readonly missing: ReadonlyArray<string>;
    readonly renderedPrompt: string | null;
    readonly error?: string;
  }) => {
    const { truncated, body: loggedBody } = deliveryRequestBody(input.request);
    return sql
      .withTransaction(
        Effect.gen(function* () {
          // Require the task to exist so deletes cannot leave deliveries for a recreated task.
          yield* sql`
            INSERT INTO scheduled_task_webhook_deliveries (
              delivery_id, task_id, received_at, method, query, headers_json, body,
              body_bytes, body_truncated, outcome, signature_verified,
              missing_fields_json, rendered_prompt, error
            )
            SELECT
              ${input.id}, ${input.taskId}, ${input.receivedAt}, ${input.request.method},
              ${redactQuery(input.request.query)},
              ${encodeHeadersJson(redactHeaders(input.request.headers))},
              ${loggedBody},
              ${input.request.body.byteLength}, ${truncated ? 1 : 0}, ${input.outcome},
              ${input.signatureVerified ? 1 : 0}, ${encodeMissingFieldsJson(input.missing)},
              ${input.renderedPrompt === null ? null : loggedWebhookPrompt(input.renderedPrompt)},
              ${input.error ?? null}
            WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE task_id = ${input.taskId})
            -- A held request retried after a rate limit reuses its relay
            -- delivery id; the newer attempt replaces the logged one.
            ON CONFLICT (delivery_id) DO UPDATE SET
              outcome = excluded.outcome,
              signature_verified = excluded.signature_verified,
              missing_fields_json = excluded.missing_fields_json,
              rendered_prompt = excluded.rendered_prompt,
              error = excluded.error
          `;
          yield* pruneDeliveries(input.taskId, deliveryBucket(input.outcome, input.error));
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          logError("Could not record webhook delivery.", { taskId: input.taskId, cause }),
        ),
      );
  };

  const markDeliveryFailed = (deliveryId: string, message: string) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const [updated] = yield* sql<{ task_id: string }>`
            UPDATE scheduled_task_webhook_deliveries
            SET outcome = 'dispatch_failed', error = ${message}
            WHERE delivery_id = ${deliveryId}
            RETURNING task_id
          `;
          // An oversized prompt moves the row into the suppression bucket.
          if (updated !== undefined)
            yield* pruneDeliveries(updated.task_id, deliveryBucket("dispatch_failed", message));
        }),
      )
      .pipe(Effect.ignore);

  const markDeliveryRendered = (deliveryId: string, rendered: RenderedWebhookPrompt) =>
    sql`UPDATE scheduled_task_webhook_deliveries
      SET outcome = 'accepted', error = NULL, rendered_prompt = ${loggedWebhookPrompt(rendered.prompt)},
        missing_fields_json = ${encodeMissingFieldsJson(rendered.missing)}
      WHERE delivery_id = ${deliveryId}`;

  return {
    listWebhookDeliveries,
    getWebhookDelivery,
    replaceDeliveryRequest,
    recordDelivery,
    markDeliveryFailed,
    markDeliveryRendered,
  };
}

export const makeWebhookToken = (random: SecureRandom.SecureRandom["Service"]) =>
  random.randomBytes(32).pipe(
    Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
    Effect.mapError((cause) => new ScheduledTaskError({ message: "Could not generate webhook token.", cause })),
  );

export function makeWebhookTokenRotator(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly loadTask: (id: ScheduledTaskId) => Effect.Effect<ScheduledTask, ScheduledTaskError>;
  readonly notifyChanged: Effect.Effect<void>;
}) {
  const { sql, random, loadTask, notifyChanged } = deps;
  return Effect.fn("ScheduledTaskService.rotateWebhookToken")(function* (
    input: ScheduledTaskRotateWebhookTokenInput,
  ) {
    const task = yield* loadTask(input.id);
    if (task.schedule.type !== "webhook") {
      return yield* logError("Only webhook tasks have a URL token.", { taskId: input.id });
    }
    const token = yield* makeWebhookToken(random);
    const now = yield* localNow;
    // Matching created_at keeps a rotation from landing on a task deleted
    // and recreated under the same id since it was loaded.
    const updated = yield* sql<{ task_id: string }>`
        UPDATE scheduled_tasks
        SET webhook_token = ${token}, updated_at = ${iso(now)}
        WHERE task_id = ${input.id} AND created_at = ${task.createdAt}
        RETURNING task_id
      `.pipe(
      Effect.mapError((cause) =>
        logError("Could not rotate webhook token.", { taskId: input.id, cause }),
      ),
    );
    if (updated.length === 0) {
      return yield* logError("Schedule task was deleted or replaced.", { taskId: input.id });
    }
    yield* notifyChanged;
    return { task: yield* loadTask(input.id) };
  });
}
