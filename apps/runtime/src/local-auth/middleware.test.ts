import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import {
  authorizeLocalRequest,
  checkHostHeader,
  checkOriginHeader,
  extractBearerToken,
} from "./middleware.js";

function fakeReq(headers: Record<string, string | undefined>): IncomingMessage {
  return { headers } as IncomingMessage;
}

test("Host must be loopback; non-loopback rejected", () => {
  assert.equal(checkHostHeader(fakeReq({ host: "127.0.0.1:7788" })).ok, true);
  assert.equal(checkHostHeader(fakeReq({ host: "localhost:7788" })).ok, true);
  const bad = checkHostHeader(fakeReq({ host: "evil.example:7788" }));
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.status, 403);
});

test("Origin empty allowed; foreign Origin rejected", () => {
  assert.equal(checkOriginHeader(fakeReq({})).ok, true);
  assert.equal(checkOriginHeader(fakeReq({ origin: "http://127.0.0.1:5173" })).ok, true);
  const bad = checkOriginHeader(fakeReq({ origin: "https://evil.example" }));
  assert.equal(bad.ok, false);
});

test("Bearer required when requireBearer; wrong token unauthorized", () => {
  const token = "a".repeat(40);
  const missing = authorizeLocalRequest(fakeReq({ host: "127.0.0.1:1" }), token);
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.status, 401);

  const ok = authorizeLocalRequest(
    fakeReq({ host: "127.0.0.1:1", authorization: `Bearer ${token}` }),
    token,
  );
  assert.equal(ok.ok, true);

  const wrong = authorizeLocalRequest(
    fakeReq({ host: "127.0.0.1:1", authorization: `Bearer ${"b".repeat(40)}` }),
    token,
  );
  assert.equal(wrong.ok, false);

  const health = authorizeLocalRequest(fakeReq({ host: "127.0.0.1:1" }), token, {
    requireBearer: false,
  });
  assert.equal(health.ok, true);
  assert.equal(extractBearerToken(fakeReq({ authorization: `Bearer ${token}` })), token);
});
