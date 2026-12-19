// @effect-diagnostics nodeBuiltinImport:off - suite registration checks the pinned Pi executable.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../../testkit/pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live(
  "preserves pending Main sends after receipt failure and appends one dispatch for concurrent retries",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness();
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const bots = yield* BotService;
        const main = yield* MainService;
        const sql = yield* SqlClient.SqlClient;
        const { bot } = yield* bots.createBot({
          name: "Queue admission",
          identityColor: "sage",
          defaultModel: {
            instanceId: pi.instanceId,
            model: "local-contract/baseline",
            effort: "off",
          },
        });
        const send = (text: string) =>
          main.send({ botId: bot.botId, requestId: RequestId.make(`queue-${text}`), text });

        // Leave the worker stopped so the pending dispatch order is observable across rollback.
        const first = yield* send("first");
        const second = yield* send("second");
        expect(second.result.bindingId).toBe(first.result.bindingId);
        const dispatches = sql`
          SELECT json_extract(payload_json, '$.message.messageId') AS messageId,
                 json_extract(payload_json, '$.snapshotId') AS snapshotId, status
          FROM exodus_effect_outbox
          WHERE thread_id = ${first.result.threadId} AND effect_type = 'exodus.native.dispatch'
          ORDER BY rowid
        `;
        const snapshots = sql`
          SELECT snapshot_id AS snapshotId FROM exodus_execution_snapshots
          WHERE binding_id = ${first.result.bindingId} ORDER BY rowid
        `;
        const receipts = sql`
          SELECT receipt_id AS receiptId FROM exodus_command_receipts
          WHERE request_id = 'queue-third'
        `;
        const pending = ({ result }: typeof first) => ({
          messageId: result.messageId,
          snapshotId: result.snapshotId,
          status: "pending",
        });
        const backlog = [pending(first), pending(second)];
        expect(yield* dispatches).toEqual(backlog);

        yield* sql`
          CREATE TEMP TRIGGER reject_main_receipt BEFORE INSERT ON exodus_command_receipts
          WHEN NEW.request_id = 'queue-third'
          BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END
        `;
        const failure = yield* send("third").pipe(Effect.flip);
        expect(failure.reason).toBe("internal_fault");
        expect(yield* receipts).toEqual([]);
        expect(yield* dispatches).toEqual(backlog);
        expect(yield* snapshots).toEqual(backlog.map(({ snapshotId }) => ({ snapshotId })));

        yield* sql`DROP TRIGGER reject_main_receipt`;
        const [third, replay] = yield* Effect.all([send("third"), send("third")], {
          concurrency: 2,
        });
        expect(replay.result).toEqual(third.result);
        expect(replay.receipt.receiptId).toBe(third.receipt.receiptId);
        expect(third.result.bindingId).toBe(first.result.bindingId);
        expect(yield* receipts).toEqual([{ receiptId: third.receipt.receiptId }]);
        const admitted = [...backlog, pending(third)];
        expect(yield* dispatches).toEqual(admitted);
        expect(yield* snapshots).toEqual(admitted.map(({ snapshotId }) => ({ snapshotId })));
        expect(pi.endpoint.requests).toHaveLength(0);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
