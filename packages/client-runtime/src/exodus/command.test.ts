import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CommandEnvelope, RequestId } from "@t3tools/contracts/exodus";

import { makeCommandEnvelope, newRequestId } from "./index.ts";

const decodeEnvelope = Schema.decodeSync(CommandEnvelope);
const decodeRequestId = Schema.decodeSync(RequestId);

describe("command envelope", () => {
  it.effect("brands a generated request id and fills a version-free envelope", () =>
    Effect.gen(function* () {
      const requestId = yield* newRequestId();
      expect(decodeRequestId(requestId)).toBe(requestId);
      expect(requestId).not.toBe(yield* newRequestId());

      const envelope = makeCommandEnvelope({
        requestId,
        command: "bot.create",
        payload: { name: "Orchid" },
      });
      expect(envelope).toEqual({
        requestId,
        expectedVersion: null,
        command: "bot.create",
        payload: { name: "Orchid" },
      });
      expect(decodeEnvelope(envelope)).toEqual(envelope);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it("keeps an expected version precondition on the envelope", () => {
    const envelope = makeCommandEnvelope({
      requestId: "request-1",
      expectedVersion: 4,
      command: "bot.rename",
      payload: { name: "Cedar" },
    });
    expect(envelope.expectedVersion).toBe(4);
    expect(decodeEnvelope(envelope)).toEqual(envelope);
  });

  it("rejects a blank request id or command name", () => {
    expect(() =>
      makeCommandEnvelope({
        requestId: "  ",
        command: "bot.create",
        payload: {},
      }),
    ).toThrow();
    expect(() =>
      makeCommandEnvelope({
        requestId: "request-1",
        command: " ",
        payload: {},
      }),
    ).toThrow();
  });
});
