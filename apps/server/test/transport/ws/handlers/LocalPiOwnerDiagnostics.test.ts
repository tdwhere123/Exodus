import {
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { ServerProcessDiagnosticsResult } from "@exodus/contracts/host";
import { AuthSessionId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { includeLocalPiOwnerDiagnostics } from "../../../../src/transport/ws/handlers/localPiOwnerDiagnostics.ts";
import type { AuthenticatedSession } from "../../../../src/protocol/auth/EnvironmentAuthTag.ts";

const encodeEffectServerProcessDiagnosticsResult = Schema.encodeEffect(
  ServerProcessDiagnosticsResult,
);
const decodeEffectServerProcessDiagnosticsResult = Schema.decodeEffect(
  ServerProcessDiagnosticsResult,
);

const desktop = { mode: "desktop", host: "127.0.0.1" } as const;
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("fixture-owner"),
  method: "bearer-access-token",
  subject: "desktop-bootstrap",
  scopes: [
    AuthDiagnosticsReadScope,
    AuthEnvironmentMaintainScope,
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
  ],
};
const baseline: ServerProcessDiagnosticsResult = {
  serverPid: 27,
  readAt: DateTime.makeUnsafe("2026-12-07T00:00:00.000Z"),
  processCount: 0,
  totalRssBytes: 0,
  totalCpuPercent: 0,
  processes: [],
  error: Option.none(),
};

describe("local desktop process attribution authorization", () => {
  it.effect("publishes only scoped root metrics to the local desktop owner", () =>
    Effect.gen(function* () {
      const roots = [{ botId: "fixture-bot", pid: 38, cpuPercent: null, rssBytes: 61_440 }];
      const result = yield* includeLocalPiOwnerDiagnostics(desktop, owner, {
        read: Effect.succeed(baseline),
        readLocalPiRoots: Effect.succeed(roots),
      });
      expect(result).toEqual({ ...baseline, localPiRoots: roots });
      const encoded = yield* encodeEffectServerProcessDiagnosticsResult(result);
      expect(yield* decodeEffectServerProcessDiagnosticsResult(encoded)).toEqual(result);
    }),
  );

  it.effect("keeps an absent measurement unknown even on authenticated loopback IPv6", () =>
    Effect.gen(function* () {
      const result = yield* includeLocalPiOwnerDiagnostics({ ...desktop, host: "::1" }, owner, {
        read: Effect.succeed(baseline),
        readLocalPiRoots: Effect.succeed([]),
      });
      expect(result).toBe(baseline);
      expect(result).not.toHaveProperty("localPiRoots");
      const encoded = yield* encodeEffectServerProcessDiagnosticsResult(result);
      expect(yield* decodeEffectServerProcessDiagnosticsResult(encoded)).toEqual(baseline);
    }),
  );

  const denied = [
    ["ordinary pairing", desktop, { ...owner, subject: "one-time-token" }],
    [
      "peer/bridge pairing",
      desktop,
      { ...owner, subject: "peer-link:read", method: "dpop-access-token" },
    ],
    ["cookie", desktop, { ...owner, method: "browser-session-cookie" }],
    ["dpop even with matching label", desktop, { ...owner, method: "dpop-access-token" }],
    ["remote bind", { ...desktop, host: "0.0.0.0" }, owner],
    ["unspecified bind", { ...desktop, host: undefined }, owner],
    ["web non-desktop", { ...desktop, mode: "web" }, owner],
    [
      "no maintenance",
      desktop,
      { ...owner, scopes: owner.scopes.filter((s) => s !== AuthEnvironmentMaintainScope) },
    ],
    [
      "no diagnostics",
      desktop,
      { ...owner, scopes: owner.scopes.filter((s) => s !== AuthDiagnosticsReadScope) },
    ],
    [
      "no human operate",
      desktop,
      { ...owner, scopes: owner.scopes.filter((s) => s !== AuthOrchestrationOperateScope) },
    ],
  ] as const satisfies readonly (readonly [
    string,
    Parameters<typeof includeLocalPiOwnerDiagnostics>[0],
    AuthenticatedSession,
  ])[];

  it.effect.each(denied.map(([label, config, session]) => ({ label, config, session })))(
    "does not expose or measure owner roots for $label",
    ({ config, session }) =>
      Effect.gen(function* () {
        const result = yield* includeLocalPiOwnerDiagnostics(config, session, {
          read: Effect.succeed(baseline),
          readLocalPiRoots: Effect.die("Unauthorized owner telemetry should not run."),
        });
        expect(result).toBe(baseline);
        expect(result).not.toHaveProperty("localPiRoots");
      }),
  );
});
