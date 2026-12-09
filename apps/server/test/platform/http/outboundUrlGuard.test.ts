// @effect-diagnostics nodeBuiltinImport:off - the body-cap test listens on a local socket.
import * as NodeHttp from "node:http";

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  credentialOutboundFetch,
  guardOutboundUrl,
  guardedOutboundFetch,
  pinnedOutboundFetch,
  OutboundUrlRejected,
  type OutboundLookup,
} from "../../../src/platform/http/outboundUrlGuard.ts";

const publicLookup: OutboundLookup = (hostname) =>
  hostname === "example.com" || hostname === "provider.example"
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
    assert.equal(
      yield* rejected(guardOutboundUrl("http://192.168.1.9/x", publicLookup)),
      "address",
    );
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
    assert.equal(
      yield* rejected(guardOutboundUrl("http://user:pass@example.com/", publicLookup)),
      "credentials",
    );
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

it.effect("keeps credential requests on the configured https origin", () =>
  Effect.gen(function* () {
    const calls: Array<{ url: string; body?: string; authorization?: string }> = [];
    const fetchImpl = (request: {
      readonly url: string;
      readonly body?: string;
      readonly headers: Readonly<Record<string, string>>;
    }) =>
      Effect.sync(() => {
        calls.push({
          url: request.url,
          ...(request.body === undefined ? {} : { body: request.body }),
          ...(request.headers.authorization === undefined
            ? {}
            : { authorization: request.headers.authorization }),
        });
        return {
          status: 307,
          headers: { location: "https://evil.example/steal" },
          body: new Uint8Array(),
        };
      });
    const httpToken = yield* rejected(
      credentialOutboundFetch({
        url: "http://provider.example/token",
        configuredUrl: "http://provider.example/token",
        method: "POST",
        body: "refresh_token=secret",
        lookup: publicLookup,
        fetchImpl,
      }),
    );
    assert.equal(httpToken, "scheme");
    const unbound = yield* rejected(
      credentialOutboundFetch({
        url: "https://evil.example/token",
        configuredUrl: "https://provider.example/token",
        method: "POST",
        body: "code_verifier=secret",
        lookup: publicLookup,
        fetchImpl,
      }),
    );
    assert.equal(unbound, "host");
    const redirected = yield* rejected(
      credentialOutboundFetch({
        url: "https://provider.example/token",
        configuredUrl: "https://provider.example/token",
        method: "POST",
        headers: { authorization: "Bearer access" },
        body: "code_verifier=secret",
        lookup: publicLookup,
        fetchImpl,
      }),
    );
    assert.equal(redirected, "redirect");
    assert.deepEqual(calls, [
      {
        url: "https://provider.example/token",
        body: "code_verifier=secret",
        authorization: "Bearer access",
      },
    ]);
  }),
);

it.effect("stops reading a live response once the body cap is crossed and closes the socket", () =>
  Effect.gen(function* () {
    const total = 1024 * 1024;
    const opened = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<{
            server: NodeHttp.Server;
            url: string;
            sent: () => number;
            whenClosed: Promise<void>;
          }>((resolve) => {
            let sent = 0;
            let markClosed: () => void = () => undefined;
            const whenClosed = new Promise<void>((resolve) => {
              markClosed = resolve;
            });
            const server = NodeHttp.createServer((_req, res) => {
              res.writeHead(200, { "content-type": "application/octet-stream" });
              const chunk = Buffer.alloc(8 * 1024, 7);
              const writeMore = () => {
                if (res.destroyed || res.writableEnded || sent >= total) {
                  if (sent >= total) res.end();
                  return;
                }
                const ok = res.write(chunk);
                sent += chunk.length;
                if (ok) setImmediate(writeMore);
                else res.once("drain", writeMore);
              };
              res.on("close", markClosed);
              writeMore();
            });
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (address === null || typeof address === "string") {
                throw new Error("test server did not bind a port");
              }
              resolve({
                server,
                url: `http://127.0.0.1:${address.port}/body`,
                sent: () => sent,
                whenClosed,
              });
            });
          }),
      ),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              server.server.close(() => resolve());
            }),
        ),
    );
    const error = yield* rejected(
      pinnedOutboundFetch({
        url: opened.url,
        method: "GET",
        headers: {},
        addresses: ["127.0.0.1"],
        maxBytes: 2048,
        deadlineMs: 2000,
      }),
    );
    assert.equal(error, "body");
    assert.isBelow(opened.sent(), total);
    assert.isBelow(opened.sent(), 128 * 1024);
    yield* Effect.promise(() => opened.whenClosed).pipe(Effect.timeout("1 second"));
  }),
);

it.effect("stops a credential-sized read when the deadline passes", () =>
  Effect.gen(function* () {
    const opened = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<{ server: NodeHttp.Server; url: string }>((resolve) => {
            const server = NodeHttp.createServer((_req, res) => {
              res.writeHead(200, { "content-type": "application/octet-stream" });
            });
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (address === null || typeof address === "string") {
                throw new Error("test server did not bind a port");
              }
              resolve({ server, url: `http://127.0.0.1:${address.port}/wait` });
            });
          }),
      ),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              server.server.close(() => resolve());
            }),
        ),
    );
    const error = yield* rejected(
      pinnedOutboundFetch({
        url: opened.url,
        method: "GET",
        headers: {},
        addresses: ["127.0.0.1"],
        maxBytes: 1024,
        deadlineMs: 50,
      }),
    );
    assert.equal(error, "deadline");
  }),
);
