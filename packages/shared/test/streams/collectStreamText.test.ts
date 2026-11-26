import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { collectUint8StreamText, decodeUtf8 } from "../../src/streams/collectStreamText.ts";

const encoder = new TextEncoder();

describe("collectUint8StreamText", () => {
  it.effect("truncates by bytes and appends an optional marker once", () =>
    Effect.gen(function* () {
      const result = yield* collectUint8StreamText({
        stream: Stream.make(encoder.encode("abcdef"), encoder.encode("ghij")),
        maxBytes: 5,
        truncatedMarker: "[truncated]",
      });

      assert.deepStrictEqual(result, {
        text: "abcde[truncated]",
        bytes: 5,
        truncated: true,
        invalidUtf8: false,
      });
    }),
  );

  it.effect("reports invalid UTF-8 separately from a literal replacement character", () =>
    Effect.gen(function* () {
      const invalid = yield* collectUint8StreamText({
        stream: Stream.make(new Uint8Array([0x66, 0x80, 0x6f])),
      });
      const literal = yield* collectUint8StreamText({
        stream: Stream.make(encoder.encode("before\uFFFDafter")),
      });

      assert.strictEqual(invalid.invalidUtf8, true);
      assert.strictEqual(invalid.text, "f\uFFFDo");
      assert.strictEqual(literal.invalidUtf8, false);
      assert.strictEqual(literal.text, "before\uFFFDafter");
    }),
  );

  it.effect("preserves a leading UTF-8 BOM and handles empty streams", () =>
    Effect.gen(function* () {
      const bom = yield* collectUint8StreamText({
        stream: Stream.make(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69])),
      });
      const empty = yield* collectUint8StreamText({
        stream: Stream.empty,
      });

      assert.deepStrictEqual(bom, {
        text: "\uFEFFhi",
        bytes: 5,
        truncated: false,
        invalidUtf8: false,
      });
      assert.deepStrictEqual(empty, {
        text: "",
        bytes: 0,
        truncated: false,
        invalidUtf8: false,
      });
    }),
  );

  it("decodes multi-byte invalid sequences identically to UTF-8 replacement", () => {
    const decoded = decodeUtf8(new Uint8Array([0xf0, 0x90, 0x80]));
    assert.deepStrictEqual(decoded, {
      text: "\uFFFD",
      invalidUtf8: true,
    });
  });
});
