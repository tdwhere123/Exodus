import { EvidenceQueryRequest } from "@t3tools/contracts/exodus";
import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../persistence/Migrations.ts";
import * as Evidence from "./EvidenceQuery.ts";

const decodeQuery = Schema.decodeSync(EvidenceQueryRequest);

const timestamp = "2025-03-04T00:00:00.000Z";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const PROMPT = "SECRET_PROMPT_TEXT";
const SYSTEM_PROMPT = "SYSTEM_PROMPT_SECRET";
const HEADER = "Bearer SECRET_HEADER_TOKEN";
const EVENT_PROMPT = "RAW_EVENT_PROMPT";
const SYSTEM_MESSAGE = "HIDDEN_SYSTEM_MESSAGE";
const EFFECT_PROMPT = "EFFECT_PROMPT_SECRET";

const secrets = [PROMPT, SYSTEM_PROMPT, HEADER, EVENT_PROMPT, SYSTEM_MESSAGE, EFFECT_PROMPT];

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  const evidence = yield* Evidence.EvidenceQuery;
  return { sql, evidence };
});

const seedLinkedEvidence = Effect.fn("EvidenceQueryTest.seedLinkedEvidence")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES ('bot-1', 'Orchid', 'blue', 'active', 1, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
    VALUES ('main-1', 'main', 'bot-1', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (
      'binding-1', 'main-1', 'bot-1', 'bot_main', 1, NULL,
      '/scratch', 'thread-1', 'valid', 1, ${timestamp}, ${timestamp}
    )
  `;
  const outcome = JSON.stringify({
    kind: "success",
    value: {
      attemptId: "attempt-1",
      prompt: PROMPT,
      systemPrompt: SYSTEM_PROMPT,
      headers: { Authorization: HEADER },
    },
  });
  yield* sql`
    INSERT INTO exodus_command_receipts
      (request_id, receipt_id, command, request_digest, payload_hash, outcome_json, created_at)
    VALUES (
      'request-1', 'receipt-1', 'work.dispatch', 'request-digest', 'payload-hash', ${outcome}, ${timestamp}
    )
  `;
  yield* sql`
    INSERT INTO orchestration_events (
      event_id, aggregate_kind, stream_id, stream_version, event_type,
      occurred_at, command_id, correlation_id, actor_kind, payload_json, metadata_json,
      application_event_version
    ) VALUES (
      'event-1', 'exodus', 'thread-1', 1, 'work.dispatched',
      ${timestamp}, 'native-command-1', 'request-1', 'server',
      ${JSON.stringify({
        requestId: "request-1",
        threadId: "thread-1",
        runId: "run-1",
        prompt: EVENT_PROMPT,
        messages: [{ role: "system", content: SYSTEM_MESSAGE }],
      })},
      ${JSON.stringify({ runId: "run-1", Authorization: HEADER })},
      2
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_effect_outbox (
      effect_id, command_id, thread_id, effect_type, payload_json, status,
      available_at, created_at, updated_at, last_error
    ) VALUES (
      'effect-1', 'native-command-1', 'thread-1', 'thread.launch',
      ${JSON.stringify({ requestId: "request-1", prompt: EFFECT_PROMPT })},
      'succeeded', ${timestamp}, ${timestamp}, ${timestamp}, ${PROMPT}
    )
  `;
});

const withEvidence = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient | Evidence.EvidenceQuery>,
) => effect.pipe(Effect.provide(Layer.provideMerge(Evidence.layer, sqlite)));

const expectRedacted = (response: unknown) => {
  const encoded = JSON.stringify(response);
  for (const secret of secrets) {
    expect(encoded).not.toContain(secret);
  }
};

describe("restricted evidence query", () => {
  it.effect("looks up a request, receipt, and attempt and redacts prompts", () =>
    withEvidence(
      Effect.gen(function* () {
        const { evidence } = yield* setup;
        yield* seedLinkedEvidence();
        const found = {
          kind: "found",
          requestId: "request-1",
          receiptId: "receipt-1",
          attemptId: "attempt-1",
          receiptOutcome: "success",
          effects: [{ effectId: "effect-1", status: "succeeded" }],
          native: [{ commandId: "native-command-1", threadId: "thread-1", runId: "run-1" }],
        };
        const byRequest = yield* evidence.query(
          decodeQuery({ kind: "request", requestId: "request-1" }),
          { kind: "authenticated" },
        );
        const byReceipt = yield* evidence.query(
          decodeQuery({ kind: "receipt", receiptId: "receipt-1" }),
          { kind: "authenticated" },
        );
        const byAttempt = yield* evidence.query(
          decodeQuery({ kind: "attempt", attemptId: "attempt-1" }),
          { kind: "authenticated" },
        );
        expect(byRequest).toEqual(found);
        expect(byReceipt).toEqual(found);
        expect(byAttempt).toEqual(found);
        expectRedacted(byRequest);
        expectRedacted(byReceipt);
        expectRedacted(byAttempt);
      }),
    ),
  );

  it.effect("rejects an unauthenticated caller without returning stored rows", () =>
    withEvidence(
      Effect.gen(function* () {
        const { evidence } = yield* setup;
        yield* seedLinkedEvidence();
        const response = yield* evidence.query(
          decodeQuery({ kind: "request", requestId: "request-1" }),
          { kind: "unauthenticated" },
        );
        expect(response).toEqual({ kind: "unauthorized" });
        expectRedacted(response);
      }),
    ),
  );

  it.effect("resolves admitted receipt outbox rows and native dispatch events", () =>
    withEvidence(
      Effect.gen(function* () {
        const { sql, evidence } = yield* setup;
        yield* sql`
          INSERT INTO exodus_command_receipts
            (request_id, receipt_id, command, request_digest, payload_hash, outcome_json, created_at)
          VALUES (
            'request-admitted', 'receipt-admitted', 'main.send', 'digest-admitted', 'hash-admitted',
            ${JSON.stringify({ kind: "success", value: { ok: true, prompt: PROMPT } })}, ${timestamp}
          )
        `;
        yield* sql`
          INSERT INTO orchestration_v2_effect_outbox (
            effect_id, command_id, thread_id, effect_type, payload_json, status,
            available_at, created_at, updated_at
          ) VALUES (
            'receipt-admitted:0', 'server:exodus:receipt:receipt-admitted', 'thread-admitted',
            'exodus.native.dispatch', ${JSON.stringify({ type: "exodus.native.dispatch" })},
            'succeeded', ${timestamp}, ${timestamp}, ${timestamp}
          )
        `;
        yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, command_id, correlation_id, actor_kind, payload_json, metadata_json,
            application_event_version
          ) VALUES (
            'native-event-admitted', 'thread', 'thread-admitted', 1, 'run.started',
            ${timestamp}, 'server:exodus:dispatch:receipt-admitted:0', NULL, 'server',
            ${JSON.stringify({ runId: "run-admitted", prompt: EVENT_PROMPT })}, '{}', 2
          )
        `;
        const response = yield* evidence.query(
          decodeQuery({ kind: "receipt", receiptId: "receipt-admitted" }),
          { kind: "authenticated" },
        );
        expect(response).toEqual({
          kind: "found",
          requestId: "request-admitted",
          receiptId: "receipt-admitted",
          attemptId: null,
          receiptOutcome: "success",
          effects: [{ effectId: "receipt-admitted:0", status: "succeeded" }],
          native: [
            {
              commandId: "server:exodus:dispatch:receipt-admitted:0",
              threadId: "thread-admitted",
              runId: "run-admitted",
            },
            {
              commandId: "server:exodus:receipt:receipt-admitted",
              threadId: "thread-admitted",
              runId: null,
            },
          ],
        });
        expectRedacted(response);
      }),
    ),
  );

  it.effect("returns not_found for an unknown id", () =>
    withEvidence(
      Effect.gen(function* () {
        const { evidence } = yield* setup;
        const response = yield* evidence.query(
          decodeQuery({ kind: "receipt", receiptId: "missing-receipt" }),
          { kind: "authenticated" },
        );
        expect(response).toEqual({ kind: "not_found" });
      }),
    ),
  );
});
