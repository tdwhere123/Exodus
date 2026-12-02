import { expect, it } from "@effect/vitest";

import {
  classifyRelayClientOutput,
  isRejectedRelayClientTunnelOutput,
} from "../../../../src/host/connection/relay/relayClientOutput.ts";

it("classifies Cloudflare connection and warning output", () => {
  expect(
    classifyRelayClientOutput(
      "2026-06-17T02:00:00Z INF Registered tunnel connection connIndex=0",
    ),
  ).toBe("connected");
  expect(
    classifyRelayClientOutput("2026-06-17T02:00:00Z ERR Failed to serve tunnel connection"),
  ).toBe("warning");
  expect(classifyRelayClientOutput("2026-06-17T02:00:00Z INF Starting metrics server")).toBe(
    "debug",
  );
  expect(
    classifyRelayClientOutput(
      "2026-06-17T02:00:00Z FTL Cannot determine default origin certificate path",
    ),
  ).toBe("warning");
  expect(classifyRelayClientOutput("2026-06-17T02:00:00Z PNC runtime panic")).toBe("warning");
  for (const prefix of ["", "Request failed "]) {
    expect(
      classifyRelayClientOutput(
        `2026-06-17T02:00:00Z ERR ${prefix}error="Incoming request ended abruptly: context canceled" connIndex=0`,
      ),
    ).toBe("debug");
  }
  for (const line of [
    '2026-06-17T02:00:00Z ERR error="Incoming request ended abruptly: context deadline exceeded" connIndex=0',
    '2026-06-17T02:00:00Z ERR Failed to serve tunnel connection error="context canceled"',
    '2026-06-17T02:00:00Z FTL error="Incoming request ended abruptly: context canceled"',
    '2026-06-17T02:00:00Z PNC error="Incoming request ended abruptly: context canceled"',
  ]) {
    expect(classifyRelayClientOutput(line)).toBe("warning");
  }
});

it("classifies connection unregistration apart from registration and routine output", () => {
  expect(
    classifyRelayClientOutput(
      "2026-10-06T00:00:00Z INF Unregistered tunnel connection connIndex=0 event=0 ip=198.41.200.23",
    ),
  ).toBe("unregistered");
  for (const level of ["ERR", "WRN", "FTL", "PNC"]) {
    expect(
      classifyRelayClientOutput(
        `2026-10-06T00:00:00Z ${level} Unregistered tunnel connection connIndex=0`,
      ),
    ).toBe("warning");
  }
  for (const line of [
    "2026-10-06T00:00:00Z INF Initiating graceful shutdown due to signal terminated ...",
    "2026-10-06T00:00:00Z INF Starting metrics server on 127.0.0.1:20241/metrics",
    "2026-10-06T00:00:00Z DBG Unregistered tunnel connection connIndex=0",
    // Case-different INF is not an unregistration. The /u pattern must not grow /i.
    "2026-10-06T00:00:00Z inf Unregistered tunnel connection connIndex=0",
    "2026-10-06T00:00:00Z INF unregistered tunnel connection connIndex=0",
  ]) {
    expect(classifyRelayClientOutput(line)).toBe("debug");
  }
});

it("recognizes tunnel authorization failures without matching ordinary transport errors", () => {
  expect(
    isRejectedRelayClientTunnelOutput(
      '2026-09-15T06:30:43Z ERR Register tunnel error from server side error="Failed to get tunnel" connIndex=0 event=0 ip=198.41.200.23',
    ),
  ).toBe(true);
  expect(
    isRejectedRelayClientTunnelOutput(
      '2026-06-17T02:00:00Z ERR Register tunnel error from server side error="Unauthorized: Record for tunnel not found" connIndex=0',
    ),
  ).toBe(true);
  expect(
    isRejectedRelayClientTunnelOutput(
      '2026-06-17T02:00:00Z ERR Register tunnel error from server side error="Unauthorized: Invalid tunnel secret" connIndex=0',
    ),
  ).toBe(true);
  expect(
    isRejectedRelayClientTunnelOutput(
      '2026-10-06T12:00:00Z ERR Register tunnel error from server side error="Unauthorized: Tunnel not found" connIndex=0 event=0 ip=198.41.200.23',
    ),
  ).toBe(true);
  expect(
    isRejectedRelayClientTunnelOutput(
      '2026-10-06T12:00:00Z ERR Register tunnel error from server side error="Tunnel not found" connIndex=0',
    ),
  ).toBe(true);
  expect(
    isRejectedRelayClientTunnelOutput(
      '2026-06-17T02:00:00Z ERR Register tunnel error from server side error="connection timed out" connIndex=0',
    ),
  ).toBe(false);
  expect(
    isRejectedRelayClientTunnelOutput(
      '2026-06-17T02:00:00Z ERR Failed to serve tunnel connection error="Unauthorized: Tunnel not found" connIndex=0',
    ),
  ).toBe(false);
});
