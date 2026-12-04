import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  guardOutboundUrl,
  guardedOutboundFetch,
  OutboundUrlRejected,
  type OutboundLookup,
} from "../../../src/platform/http/outboundUrlGuard.ts";

const publicLookup: OutboundLookup = (hostname) =>
  hostname === "example.com"
    ? Effect.succeed(["1.1.1.1"])
    : Effect.succeed(["127.0.0.1"]);

const rejected = <A>(effect: Effect.Effect<A, OutboundUrlRejected>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

it.effect("blocks loopback, private, metadata, and obfuscated addresses", () =>
  Effect.gen(function* () {
    assert.equal(yield* rejected(guardOutboundUrl("http://127.0.0.1/x", publicLookup)), "address");
    assert.equal(yield* rejected(guardOutboundUrl("http://10.1.2.3/x", publicLookup)), "address");
    assert.equal(yield* rejected(guardOutboundUrl("http://192.168.1.9/x", publicLookup)), "address");
    assert.equal(yield* rejected(guardOutboundUrl("http://172.16.0.4/x", publicLookup)), "address");
    assert.equal(
      yield* rejected(guardOutboundUrl("http://169.254.169.254/latest", publicLookup)),
      "address",
    );
    assert.equal(yield* rejected(guardOutboundUrl("http://[::1]/x", publicLookup)), "address");
    assert.equal(yield* rejected(guardOutboundUrl("http://[fd00::1]/x", publicLookup)), "address");
    assert.equal(yield* rejected(guardOutboundUrl("http://[fe80::1]/x", publicLookup)), "address");
    assert.equal(
      yield* rejected(guardOutboundUrl("http://metadata.google.internal/", publicLookup)),
      "host",
    );
    assert.equal(yield* rejected(guardOutboundUrl("http://2130706433/", publicLookup)), "address");
    assert.equal(yield* rejected(guardOutboundUrl("http://0x7f.0.0.1/", publicLookup)), "address");
    assert.equal(yield* rejected(guardOutboundUrl("http://user:pass@example.com/", publicLookup)), "credentials");
    assert.equal(yield* rejected(guardOutboundUrl("file:///etc/passwd", publicLookup)), "scheme");
    const pinned = yield* guardOutboundUrl("http://1.2.3.4/ok", publicLookup);
    assert.deepEqual(pinned.addresses, ["1.2.3.4"]);
  }),
);

it.effect("rejects a redirect onto the metadata address and an oversized body", () =>
  Effect.gen(function* () {
    const redirect = yield* rejected(
      guardedOutboundFetch({
        url: "https://example.com/start",
        lookup: publicLookup,
        fetchImpl: () =>
          Effect.succeed({
            status: 302,
            headers: { location: "https://169.254.169.254/latest" },
            body: new Uint8Array(),
          }),
      }),
    );
    assert.equal(redirect, "address");
    const downgrade = yield* rejected(
      guardedOutboundFetch({
        url: "https://example.com/start",
        lookup: publicLookup,
        fetchImpl: (request) =>
          Effect.succeed({
            status: request.url.startsWith("https:") ? 302 : 200,
            headers: { location: "http://example.com/plain" },
            body: new Uint8Array(),
          }),
      }),
    );
    assert.equal(downgrade, "redirect");
    const oversized = yield* rejected(
      guardedOutboundFetch({
        url: "https://example.com/big",
        lookup: publicLookup,
        maxBytes: 4,
        fetchImpl: () =>
          Effect.succeed({
            status: 200,
            headers: {},
            body: new Uint8Array([1, 2, 3, 4, 5]),
          }),
      }),
    );
    assert.equal(oversized, "body");
  }),
);
