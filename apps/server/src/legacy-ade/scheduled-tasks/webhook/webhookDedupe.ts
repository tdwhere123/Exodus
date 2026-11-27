// @effect-diagnostics-next-line nodeBuiltinImport:off -- Keys need a deterministic digest, not random bytes.
import * as NodeCrypto from "node:crypto";
import { ScheduledTask, ScheduledTaskError } from "@exodus/contracts/legacy-ade";
import type { ScheduledTaskId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { renderWebhookPrompt, type WebhookRequest } from "./webhookTemplate.ts";

function webhookDedupeKey(template: string | undefined, request: WebhookRequest): string {
  if (template === undefined) return "";
  const rendered = renderWebhookPrompt(template, request, "", true);
  return rendered.missing.length > 0 || rendered.prompt === ""
    ? ""
    : NodeCrypto.createHash("sha256").update(rendered.prompt).digest("hex");
}

export const releaseWebhookReplay = Effect.fn("ScheduledTaskService.releaseWebhookReplay")(
  function* (deliveryId: string) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM scheduled_task_webhook_replay_keys WHERE delivery_id = ${deliveryId}`;
  },
);

const hasReplayKey = Effect.fn(function* (taskId: string, replayKey: string, now: number) {
  const sql = yield* SqlClient.SqlClient;
  return (
    replayKey !== "" &&
    (yield* sql`SELECT 1 FROM scheduled_task_webhook_replay_keys
    WHERE task_id = ${taskId} AND replay_key = ${replayKey} AND expires_at > ${now}`).length > 0
  );
});
const claimReplayKey = Effect.fn(function* (
  taskId: string,
  replayKey: string,
  deliveryId: string,
  now: number,
) {
  if (replayKey === "") return;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM scheduled_task_webhook_replay_keys WHERE expires_at <= ${now}`;
  yield* sql`INSERT INTO scheduled_task_webhook_replay_keys (task_id, replay_key, delivery_id, expires_at)
    VALUES (${taskId}, ${replayKey}, ${deliveryId}, ${now + 7 * 24 * 60 * 60 * 1000})`;
});

export const acceptWebhookDedupe = Effect.fn("ScheduledTaskService.acceptWebhookDedupe")(function* (
  task: ScheduledTask,
  request: WebhookRequest,
  deliveryId: string,
  now: number,
  reserve: Effect.Effect<void, "first_rejected" | "rejected">,
  reserveCoalescedLog: Effect.Effect<boolean>,
  checkCapacity: Effect.Effect<void, "queue_full" | ScheduledTaskError>,
  replaceDeliveryRequest: (ownerId: string) => Effect.Effect<void, ScheduledTaskError>,
) {
  const sql = yield* SqlClient.SqlClient;
  const dedupe = task.schedule.type === "webhook" ? task.schedule.dedupe : undefined;
  if (dedupe === undefined) return "run" as const;
  const replayKey = webhookDedupeKey(dedupe.replayKey, request);
  if (yield* hasReplayKey(task.id, replayKey, now)) return "duplicate" as const;
  const coalesceKey = webhookDedupeKey(dedupe.coalesceKey, request);
  if (coalesceKey === "") return "run" as const;
  const pending = yield* sql<{
    delivery_id: string;
  }>`SELECT delivery_id FROM scheduled_task_webhook_pending
    WHERE task_id = ${task.id} AND coalesce_key = ${coalesceKey} AND state = 'pending' AND due_at > ${now}`;
  const logCoalesced = pending.length > 0 ? yield* reserveCoalescedLog : true;
  if (pending.length === 0) {
    yield* checkCapacity;
    yield* reserve;
  }
  // Coalesced requests retain their validation slot, bounding writes without dropping accepted payloads.
  yield* claimReplayKey(task.id, replayKey, pending[0]?.delivery_id ?? deliveryId, now);
  const requestJson = yield* encodePendingRequest({
    method: request.method,
    path: request.path,
    query: request.query,
    headers: request.headers,
    bodyText: request.bodyText,
  });
  if (pending.length > 0) {
    yield* sql`UPDATE scheduled_task_webhook_pending SET request_json = ${requestJson},
      delivery_ids_json = json_insert(delivery_ids_json, '$[#]', ${deliveryId}) WHERE delivery_id = ${pending[0]!.delivery_id}`;
    yield* replaceDeliveryRequest(pending[0]!.delivery_id);
    return logCoalesced ? ("coalesced" as const) : ("coalesced_unlogged" as const);
  }
  // Expired windows are immutable, even if the scheduler has not dispatched them yet.
  yield* sql`UPDATE scheduled_task_webhook_pending SET state = 'dispatching'
    WHERE task_id = ${task.id} AND coalesce_key = ${coalesceKey} AND state = 'pending' AND due_at <= ${now}`;
  yield* sql`INSERT INTO scheduled_task_webhook_pending (delivery_id, task_id, coalesce_key, due_at, task_json, request_json, delivery_ids_json)
    VALUES (${deliveryId}, ${task.id}, ${coalesceKey}, ${now + (dedupe.coalesceWindowSeconds ?? 120) * 1000}, ${yield* encodePendingTask(task)}, ${requestJson}, json_array(${deliveryId}))`;
  return "pending" as const;
});

export const claimRelayDeliveryInTx = Effect.fn("ScheduledTaskService.claimRelayDelivery")(
  function* (input: {
    readonly relayDeliveryId: string | undefined;
    readonly taskId: ScheduledTask["id"];
    readonly nowIso: string;
    readonly cutoffIso: string;
  }) {
    if (input.relayDeliveryId === undefined) return "claimed" as const;
    const sql = yield* SqlClient.SqlClient;
    const claimed = yield* sql<{ relay_delivery_id: string }>`
      INSERT INTO scheduled_task_webhook_relay_deliveries (relay_delivery_id, task_id, seen_at)
      VALUES (${input.relayDeliveryId}, ${input.taskId}, ${input.nowIso})
      ON CONFLICT (relay_delivery_id) DO NOTHING
      RETURNING relay_delivery_id
    `.pipe(
      Effect.mapError(
        (cause) =>
          new ScheduledTaskError({
            taskId: input.taskId,
            message: "Could not record webhook delivery.",
            cause,
          }),
      ),
    );
    if (claimed.length === 0) return "duplicate" as const;
    yield* sql`
      DELETE FROM scheduled_task_webhook_relay_deliveries WHERE seen_at < ${input.cutoffIso}
    `.pipe(Effect.ignore);
    return "claimed" as const;
  },
);

export const releaseRelayDeliveryInTx = Effect.fn("ScheduledTaskService.releaseRelayDelivery")(
  function* (relayDeliveryId: string | undefined) {
    if (relayDeliveryId === undefined) return;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      DELETE FROM scheduled_task_webhook_relay_deliveries
      WHERE relay_delivery_id = ${relayDeliveryId}
    `;
  },
);

const IMMEDIATE_WEBHOOK_COALESCE_PREFIX = "immediate:";

export interface ImmediateWebhookQueueState {
  readonly counts: ReadonlyMap<string, number>;
  readonly active: ReadonlySet<string>;
}

export const emptyImmediateWebhookQueueState: ImmediateWebhookQueueState = {
  counts: new Map(),
  active: new Set(),
};

export function addImmediateWebhookQueueEntry(
  state: ImmediateWebhookQueueState,
  queueKey: string,
  deliveryId: string,
): ImmediateWebhookQueueState {
  return {
    counts: new Map(state.counts).set(queueKey, (state.counts.get(queueKey) ?? 0) + 1),
    active: new Set(state.active).add(deliveryId),
  };
}

export function removeImmediateWebhookQueueEntry(
  state: ImmediateWebhookQueueState,
  queueKey: string,
  deliveryId: string,
): ImmediateWebhookQueueState {
  const counts = new Map(state.counts);
  const count = (counts.get(queueKey) ?? 1) - 1;
  if (count <= 0) counts.delete(queueKey);
  else counts.set(queueKey, count);
  const active = new Set(state.active);
  active.delete(deliveryId);
  return { counts, active };
}

export const deleteImmediatePendingInTx = Effect.fn("ScheduledTaskService.deleteImmediatePending")(
  function* (deliveryId: string) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM scheduled_task_webhook_pending
    WHERE delivery_id = ${deliveryId} AND coalesce_key LIKE 'immediate:%'`;
  },
);

export const releaseFailedWebhookDeliveryInTx = Effect.fn(
  "ScheduledTaskService.releaseFailedDelivery",
)(function* (deliveryId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* releaseWebhookReplay(deliveryId);
  yield* sql`DELETE FROM scheduled_task_webhook_relay_deliveries WHERE relay_delivery_id IN (
    SELECT substr(value, ${"delivery:relay:".length + 1}) FROM scheduled_task_webhook_pending, json_each(delivery_ids_json)
    WHERE delivery_id = ${deliveryId} AND value LIKE 'delivery:relay:%'
  )`;
  if (deliveryId.startsWith("delivery:relay:"))
    yield* sql`DELETE FROM scheduled_task_webhook_relay_deliveries WHERE relay_delivery_id = ${deliveryId.slice("delivery:relay:".length)}`;
  yield* deleteImmediatePendingInTx(deliveryId);
});

export const countQueuedPendingWebhooks = Effect.fn("ScheduledTaskService.countQueuedPending")(
  function* (taskId: ScheduledTask["id"], activeImmediate: ReadonlySet<string>) {
    const sql = yield* SqlClient.SqlClient;
    const active = [...activeImmediate];
    const [row] = yield* sql<{ count: number }>`
    SELECT COUNT(*) AS count FROM scheduled_task_webhook_pending
    WHERE task_id = ${taskId} AND state IN ('pending', 'dispatching', 'running')
      ${active.length === 0 ? sql`` : sql`AND delivery_id NOT IN ${sql.in(active)}`}
  `;
    return row?.count ?? 0;
  },
);

export const enqueueImmediateWebhookPending = Effect.fn(
  "ScheduledTaskService.enqueueImmediateWebhookPending",
)(function* (task: ScheduledTask, request: WebhookRequest, deliveryId: string, now: number) {
  const sql = yield* SqlClient.SqlClient;
  const requestJson = yield* encodePendingRequest({
    method: request.method,
    path: request.path,
    query: request.query,
    headers: request.headers,
    bodyText: request.bodyText,
  });
  yield* sql`INSERT INTO scheduled_task_webhook_pending (
    delivery_id, task_id, coalesce_key, due_at, task_json, request_json, delivery_ids_json
  ) VALUES (
    ${deliveryId}, ${task.id}, ${`${IMMEDIATE_WEBHOOK_COALESCE_PREFIX}${deliveryId}`}, ${now},
    ${yield* encodePendingTask(task)}, ${requestJson}, json_array(${deliveryId})
  )`;
});

export const acceptImmediateWebhookDedupe = Effect.fn(
  "ScheduledTaskService.acceptImmediateWebhookDedupe",
)(function* (
  task: ScheduledTask,
  request: WebhookRequest,
  deliveryId: string,
  now: number,
  reserve: Effect.Effect<void, "first_rejected" | "rejected" | "queue_full" | ScheduledTaskError>,
) {
  const replayKey = webhookDedupeKey(
    task.schedule.type === "webhook" ? task.schedule.dedupe?.replayKey : undefined,
    request,
  );
  if (yield* hasReplayKey(task.id, replayKey, now)) return "duplicate" as const;
  yield* reserve;
  yield* claimReplayKey(task.id, replayKey, deliveryId, now);
  return "run" as const;
});

const PendingTaskJson = Schema.fromJsonString(ScheduledTask);
const encodePendingTask = Schema.encodeEffect(PendingTaskJson);
const decodePendingTask = Schema.decodeUnknownEffect(PendingTaskJson);
const PendingRequestJson = Schema.fromJsonString(
  Schema.Struct({
    method: Schema.String,
    path: Schema.String,
    query: Schema.String,
    headers: Schema.Record(Schema.String, Schema.String),
    bodyText: Schema.String,
  }),
);
const encodePendingRequest = Schema.encodeEffect(PendingRequestJson);
const decodePendingRequest = Schema.decodeUnknownEffect(PendingRequestJson);
export const preparePendingWebhookEntry = Effect.fn(
  "ScheduledTaskService.preparePendingWebhookEntry",
)(function* <E>(input: {
  readonly taskId: ScheduledTaskId;
  readonly entry: {
    readonly delivery_id: string;
    readonly coalesce_key: string;
    readonly task_json: string;
    readonly request_json: string;
    readonly state: string;
  };
  readonly findTask: (taskId: ScheduledTaskId) => Effect.Effect<ScheduledTask | null, E>;
  readonly randomFrameId: Effect.Effect<string, E>;
}) {
  const sql = yield* SqlClient.SqlClient;
  const snapshot = yield* decodePendingTask(input.entry.task_json);
  if (input.entry.coalesce_key.startsWith(IMMEDIATE_WEBHOOK_COALESCE_PREFIX)) {
    const [logged] = yield* sql<{ readonly rendered_prompt: string | null }>`
      SELECT rendered_prompt FROM scheduled_task_webhook_deliveries
      WHERE delivery_id = ${input.entry.delivery_id}
    `.pipe(NodeSqliteClient.readOnly);
    if (logged?.rendered_prompt != null) {
      return {
        task: snapshot,
        taskJson: null,
        rendered: { prompt: logged.rendered_prompt, missing: [] as string[] },
        alreadyRendered: true,
      };
    }
  }
  // A running row was already sent, so recovery keeps the prompt it was sent with.
  const current = input.entry.state === "dispatching" ? yield* input.findTask(input.taskId) : null;
  // The snapshot keeps the identity runTask checks; the prompt is the one saved now.
  const task =
    current?.createdAt === snapshot.createdAt && current.prompt !== snapshot.prompt
      ? { ...snapshot, prompt: current.prompt }
      : snapshot;
  const request = yield* decodePendingRequest(input.entry.request_json);
  const frameId = yield* input.randomFrameId;
  return {
    task,
    taskJson: task === snapshot ? null : yield* encodePendingTask(task),
    rendered: renderWebhookPrompt(task.prompt, request, frameId),
    alreadyRendered: false,
  };
});

export const dedupeError = (cause: unknown) =>
  new ScheduledTaskError({ message: "Could not persist webhook dedupe state.", cause });

export const WEBHOOK_RATE_LIMIT_PER_MINUTE = 60;
const WEBHOOK_DEDUPE_LOG_PER_MINUTE = 10;
const WEBHOOK_FILTERED_LOG_PER_MINUTE = 10;

interface RateWindow {
  readonly accepted: ReadonlyArray<{ readonly at: number }>;
  readonly rejectedLogged: boolean;
}

export const makeWebhookRateState = Effect.gen(function* () {
  const webhookPermits = yield* Ref.make<ReadonlyMap<ScheduledTaskId, Semaphore.Semaphore>>(
    new Map(),
  );
  const webhookRateWindows = yield* Ref.make<ReadonlyMap<string, RateWindow>>(new Map());
  const webhookRejectedRateWindows = yield* Ref.make<ReadonlyMap<string, RateWindow>>(new Map());
  const webhookDedupeLogWindows = yield* Ref.make<ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>>(
    new Map(),
  );
  const webhookFilteredLogWindows = yield* Ref.make<
    ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>
  >(new Map());

  const takeRateSlot = (
    id: string,
    nowMs: number,
    rateWindows = webhookRateWindows,
    reservation = { at: nowMs },
  ) =>
    Ref.modify(
      rateWindows,
      (
        windows,
      ): readonly [
        "allowed" | "first_rejected" | "rejected",
        ReadonlyMap<string, RateWindow>,
      ] => {
        const current = windows.get(id);
        const recent = (current?.accepted ?? []).filter((entry) => nowMs - entry.at < 60_000);
        if (recent.length >= WEBHOOK_RATE_LIMIT_PER_MINUTE) {
          const first = current?.rejectedLogged !== true;
          return [
            first ? "first_rejected" : "rejected",
            new Map(windows).set(id, { accepted: recent, rejectedLogged: true }),
          ];
        }
        return [
          "allowed",
          new Map(windows).set(id, { accepted: [...recent, reservation], rejectedLogged: false }),
        ];
      },
    );

  const refundRejectedRateSlot = (id: string, reservation: { readonly at: number }) =>
    Ref.update(webhookRejectedRateWindows, (windows) => {
      const current = windows.get(id);
      if (current === undefined) return windows;
      return new Map(windows).set(id, {
        ...current,
        accepted: current.accepted.filter((entry) => entry !== reservation),
      });
    });

  const takeDedupeLogSlot = (id: ScheduledTaskId, nowMs: number) =>
    Ref.modify(webhookDedupeLogWindows, (windows) => {
      const recent = (windows.get(id) ?? []).filter((at) => nowMs - at < 60_000);
      return recent.length >= WEBHOOK_DEDUPE_LOG_PER_MINUTE
        ? ([false, windows] as const)
        : ([true, new Map(windows).set(id, [...recent, nowMs])] as const);
    });

  const takeFilteredLogSlot = (id: ScheduledTaskId, nowMs: number) =>
    Ref.modify(
      webhookFilteredLogWindows,
      (windows): readonly [boolean, ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>] => {
        const recent = (windows.get(id) ?? []).filter((at) => nowMs - at < 60_000);
        return recent.length >= WEBHOOK_FILTERED_LOG_PER_MINUTE
          ? [false, windows]
          : [true, new Map(windows).set(id, [...recent, nowMs])];
      },
    );

  const webhookPermit = Effect.fn("ScheduledTaskService.webhookPermit")(function* (
    id: ScheduledTaskId,
  ) {
    const existing = (yield* Ref.get(webhookPermits)).get(id);
    if (existing !== undefined) return existing;
    const created = yield* Semaphore.make(1);
    return yield* Ref.modify(webhookPermits, (permits) => {
      const raced = permits.get(id);
      return raced === undefined
        ? [created, new Map(permits).set(id, created)]
        : [raced, permits];
    });
  });

  const forgetWebhookTask = (id: ScheduledTaskId) =>
    Effect.forEach(
      [
        webhookRateWindows,
        webhookRejectedRateWindows,
        webhookDedupeLogWindows,
        webhookFilteredLogWindows,
        webhookPermits,
      ],
      (ref) =>
        Ref.update(ref as Ref.Ref<ReadonlyMap<string, unknown>>, (entries) => {
          const next = new Map(entries);
          next.delete(id);
          return next;
        }),
      { discard: true },
    );

  return {
    webhookRateWindows,
    webhookRejectedRateWindows,
    takeRateSlot,
    refundRejectedRateSlot,
    takeDedupeLogSlot,
    takeFilteredLogSlot,
    webhookPermit,
    forgetWebhookTask,
  };
});
