// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the exact synchronous SHA-256 digest against known JSON bytes.
import * as NodeCrypto from "node:crypto";
import { assert, it } from "@effect/vitest";
import { SetBotSkillsConfigCommand } from "@exodus/contracts/bot";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import { IsoDateTime, ReceiptId, RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";

import {
  canonicalJsonDigest,
  encodeReceiptOutcome,
} from "../../../src/protocol/command/CommandReceipts.ts";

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

it("preserves command receipt byte order and normalizes undefined in rich action digests", () => {
  const samples: ReadonlyArray<readonly [Schema.Json, string]> = [
    [null, "null"],
    [true, "true"],
    [-0, "0"],
    [["\n", false, 42, null], '["\\n",false,42,null]'],
    [{ z: { b: 2, a: 1 }, a: [], b: {} }, '{"a":[],"b":{},"z":{"a":1,"b":2}}'],
    [{ 2: "two", 10: "ten", ["__proto__"]: null }, '{"10":"ten","2":"two","__proto__":null}'],
  ];
  for (const [value, canonical] of samples) {
    const digest = NodeCrypto.createHash("sha256").update(canonical).digest("hex");
    expect(canonicalJsonDigest(value)).toBe(digest);
  }
  expect(
    canonicalJsonDigest({ list: [undefined, { omitted: undefined }], omitted: undefined }),
  ).toBe(canonicalJsonDigest({ list: [null, {}] }));
});
