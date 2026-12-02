import { assert, it } from "@effect/vitest";
import { SetBotSkillsConfigCommand } from "@exodus/contracts/bot";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import { IsoDateTime, ReceiptId, RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { encodeReceiptOutcome } from "../../../src/protocol/command/CommandReceipts.ts";

it.effect.each([{ secret: "x" }, 123] as const)(
  "encodeOutcome keeps SchemaError for untyped attempt IDs in the result payload (%j)",
  (attemptId) =>
    Effect.gen(function* () {
      const error = yield* encodeReceiptOutcome({
        requestId: RequestId.make("request:encode-outcome"),
        receiptId: ReceiptId.make("receipt:encode-outcome"),
        command: SetBotSkillsConfigCommand,
        createdAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
        outcome: { kind: "success", value: { attemptId } },
      } as unknown as CommandReceipt).pipe(Effect.flip);
      assert.isTrue(Schema.isSchemaError(error));
    }),
);
