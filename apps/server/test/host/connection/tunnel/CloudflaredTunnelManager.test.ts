import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { describe } from "vite-plus/test";

import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerEnvironment from "../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as CloudflaredTunnelManager from "../../../../src/host/connection/tunnel/CloudflaredTunnelManager.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import {
  OutboundUrlRejected,
  type OutboundLookup,
} from "../../../../src/platform/http/outboundUrlGuard.ts";

interface FakeProcess {
  readonly args: readonly string[];
  readonly environment: Readonly<Record<string, string>> | undefined;
  killed: boolean;
  emitOutput: (chunk: string) => void;
  emitExit: (code: number | null) => void;
}

const flushMicrotasks = Effect.promise(async () => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
});

function makeTestLayers() {
  const testCrypto = SecureRandom.make((size) => {
    const buf = new Uint8Array(size);
    globalThis.crypto.getRandomValues(buf);
    return buf;
  });
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "exodus-cf-tunnel-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(SecureRandom.SecureRandom, testCrypto)),
  );
  const secretLayer = ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
  const envLayer = ServerEnvironment.layer.pipe(Layer.provideMerge(secretLayer));
  return envLayer;
}

function makeFakeRuntime(opts: {
  readonly installed: boolean;
  readonly lookup?: OutboundLookup;
  readonly probeRef: {
    result: { readonly ok: true } | { readonly ok: false; readonly reason: string };
  };
  readonly spawned: FakeProcess[];
}) {
  const runtime: CloudflaredTunnelManager.CloudflaredRuntime = {
    lookup: opts.lookup ?? (() => Effect.succeed(["203.0.113.10"])),
    isBinaryAvailable: async () => opts.installed,
    spawn: (args, environment) => {
      const outputCbs: Array<(chunk: string) => void> = [];
      const exitCbs: Array<(code: number | null, signal: string | null) => void> = [];
      const fake: FakeProcess = {
        args,
        environment,
        killed: false,
        emitOutput: (chunk) => {
          for (const cb of outputCbs) cb(chunk);
        },
        emitExit: (code) => {
          for (const cb of exitCbs) cb(code, null);
        },
      };
      opts.spawned.push(fake);
      return {
        kill: () => {
          fake.killed = true;
          queueMicrotask(() => fake.emitExit(null));
        },
        onOutput: (cb) => {
          outputCbs.push(cb);
        },
        onExit: (cb) => {
          exitCbs.push(cb);
        },
      };
    },
    probeEnvironment: async () => opts.probeRef.result,
    nowIso: () => "2026-12-31T07:30:00.000Z",
    healthIntervalMs: 60_000,
    backoffStepsMs: [0],
  };
  return runtime;
}

describe("CloudflaredTunnelManager", () => {
  it("extracts trycloudflare.com URLs and detects QUIC failure logs", () => {
    assert.equal(
      CloudflaredTunnelManager.extractTryCloudflareUrl(
        "INF |  https://gentle-grove-42.trycloudflare.com  |",
      ),
      "https://gentle-grove-42.trycloudflare.com",
    );
    assert.isTrue(
      CloudflaredTunnelManager.isQuicFailureLog("ERR failed to dial to edge with quic: timeout"),
    );
    assert.equal(
      CloudflaredTunnelManager.normalizeNamedHostname("exodus.example.com/path"),
      "https://exodus.example.com",
    );
    assert.equal(CloudflaredTunnelManager.normalizeNamedHostname("http://localhost:3773"), null);
    assert.equal(
      CloudflaredTunnelManager.normalizeNamedHostname("https://user:pass@example.com"),
      null,
    );
  });

  it.effect("reports honest error with install hint when cloudflared is not installed", () => {
    const layers = makeTestLayers();
    const spawned: FakeProcess[] = [];
    const runtime = makeFakeRuntime({
      installed: false,
      probeRef: { result: { ok: true } },
      spawned,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const mgr = yield* CloudflaredTunnelManager.makeWithRuntime(runtime);
        const status = yield* mgr.configure({ mode: "quick" });
        assert.equal(status.state, "error");
        assert.equal(status.cloudflaredInstalled, false);
        assert.isNull(status.publicUrl);
        assert.isTrue((status.installHint ?? "").includes("cloudflared"));
        assert.equal(spawned.length, 0);
      }),
    ).pipe(Effect.provide(layers));
  });

  it.effect(
    "starts Quick Tunnel, stays starting until HTTPS probe passes, and self-heals QUIC to HTTP/2",
    () => {
      const layers = makeTestLayers();
      const spawned: FakeProcess[] = [];
      const probeRef: {
        result: { readonly ok: true } | { readonly ok: false; readonly reason: string };
      } = {
        result: { ok: false, reason: "still warming up" },
      };
      const runtime = makeFakeRuntime({ installed: true, probeRef, spawned });

      return Effect.scoped(
        Effect.gen(function* () {
          const mgr = yield* CloudflaredTunnelManager.makeWithRuntime(runtime);
          const starting = yield* mgr.configure({ mode: "quick" });
          assert.equal(starting.state, "starting");
          assert.isNull(starting.publicUrl);
          assert.equal(spawned.length, 1);
          assert.isTrue(spawned[0]!.args.includes("quic"));

          // Emit Quick Tunnel URL while HTTPS probe still fails -> MUST NOT enter connected!
          spawned[0]!.emitOutput("INF | https://warm-grove-1.trycloudflare.com |");
          yield* flushMicrotasks;
          const beforeOk = yield* mgr.getStatus;
          assert.notEqual(beforeOk.state, "connected");
          assert.isNull(beforeOk.publicUrl);

          // Now HTTPS probe succeeds -> enters connected with verified publicUrl
          probeRef.result = { ok: true };
          const connected = yield* mgr.runHealthCheckNow;
          assert.equal(connected.state, "connected");
          assert.equal(connected.publicUrl, "https://warm-grove-1.trycloudflare.com");
          assert.equal(yield* mgr.getVerifiedPublicUrl, "https://warm-grove-1.trycloudflare.com");

          // Simulate QUIC failure log -> kills QUIC process and respawns with --protocol http2
          spawned[0]!.emitOutput("ERR failed to dial to edge with quic: timeout");
          yield* flushMicrotasks;
          assert.isTrue(spawned[0]!.killed);
          assert.equal(spawned.length, 2);
          assert.isTrue(spawned[1]!.args.includes("http2"));

          // New HTTP/2 process announces URL and passes probe -> connected on http2
          spawned[1]!.emitOutput("INF | https://healed-grove-2.trycloudflare.com |");
          yield* flushMicrotasks;
          const healed = yield* mgr.getStatus;
          assert.equal(healed.state, "connected");
          assert.equal(healed.protocol, "http2");
          assert.equal(healed.publicUrl, "https://healed-grove-2.trycloudflare.com");
        }),
      ).pipe(Effect.provide(layers));
    },
  );

  it.effect(
    "persists Named Tunnel token in ServerSecretStore without leaking plaintext in status",
    () => {
      const layers = makeTestLayers();
      const spawned: FakeProcess[] = [];
      const probeRef = { result: { ok: true as const } };
      const runtime = makeFakeRuntime({ installed: true, probeRef, spawned });
      const secretToken = "eyJhIjoiY2YtbmFtZWQtdG9rZW4tc2VjcmV0In0=";

      return Effect.scoped(
        Effect.gen(function* () {
          const mgr = yield* CloudflaredTunnelManager.makeWithRuntime(runtime);
          yield* mgr.configure({
            mode: "named",
            namedHostname: "https://exodus.my-domain.com/",
            namedToken: secretToken,
          });
          yield* flushMicrotasks;

          const status = yield* mgr.getStatus;
          assert.equal(status.state, "connected");
          assert.equal(status.mode, "named");
          assert.equal(status.publicUrl, "https://exodus.my-domain.com");
          assert.equal(status.hasNamedToken, true);
          // Never leak token plaintext anywhere in RemoteAccessStatus
          assert.isFalse(JSON.stringify(status).includes(secretToken));
          assert.equal(spawned.length, 1);
          assert.isFalse(spawned[0]!.args.includes("--token"));
          assert.isFalse(spawned[0]!.args.includes(secretToken));
          assert.deepEqual(spawned[0]!.environment, { TUNNEL_TOKEN: secretToken });
        }),
      ).pipe(Effect.provide(layers));
    },
  );
  it.effect(
    "rejects nonpublic named destinations before changing an existing tunnel or secret",
    () => {
      const spawned: FakeProcess[] = [];
      let addresses = ["203.0.113.10"];
      const runtime = makeFakeRuntime({
        installed: true,
        lookup: () => Effect.succeed(addresses),
        probeRef: { result: { ok: true } },
        spawned,
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const mgr = yield* CloudflaredTunnelManager.makeWithRuntime(runtime);
          yield* mgr.configure({
            mode: "named",
            namedHostname: "https://fixture.example",
            namedToken: "fixture-token-original",
          });
          yield* flushMicrotasks;
          const before = yield* mgr.getStatus;
          assert.equal(before.state, "connected");
          const secrets = yield* ServerSecretStore.ServerSecretStore;
          const originalConfig = yield* secrets.get("cloudflare-tunnel-config");
          const originalToken = yield* secrets.get("cloudflare-named-tunnel-token");
          assert.isTrue(Option.isSome(originalConfig));
          assert.isTrue(Option.isSome(originalToken));

          // Static loopback and a domain resolving to a private address are
          // refused with only synthetic lookup results; no exchange is made.
          addresses = ["192.168.1.10"];
          for (const namedHostname of ["https://[::1]", "https://private.fixture.example"]) {
            const rejected = yield* Effect.flip(
              mgr.configure({
                mode: "named",
                namedHostname,
                namedToken: "fixture-token-rejected",
              }),
            );
            assert.equal(rejected._tag, "RemoteAccessError");
            assert.deepEqual(yield* mgr.getStatus, before);
            assert.deepEqual(yield* secrets.get("cloudflare-tunnel-config"), originalConfig);
            assert.deepEqual(yield* secrets.get("cloudflare-named-tunnel-token"), originalToken);
            assert.equal(spawned.length, 1);
            assert.isFalse(spawned[0]!.killed);
          }

          addresses = ["203.0.113.10"];
          yield* mgr.configure({ mode: "named", namedHostname: "https://other.fixture.example" });
          assert.equal(spawned.length, 2);
          assert.deepEqual(spawned[1]!.environment, { TUNNEL_TOKEN: "fixture-token-original" });
        }),
      ).pipe(Effect.provide(makeTestLayers()));
    },
  );

  it.effect("keeps syntactically public named configuration pending when DNS is offline", () => {
    const spawned: FakeProcess[] = [];
    let lookup: OutboundLookup = () => Effect.fail(new OutboundUrlRejected({ reason: "dns" }));
    const runtime = makeFakeRuntime({
      installed: true,
      lookup: (hostname) => lookup(hostname),
      probeRef: { result: { ok: false, reason: "DNS unavailable" } },
      spawned,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const mgr = yield* CloudflaredTunnelManager.makeWithRuntime(runtime);
        const status = yield* mgr.configure({
          mode: "named",
          namedHostname: "https://offline.fixture.example",
          namedToken: "fixture-token",
        });
        assert.equal(status.state, "starting");
        assert.equal(spawned.length, 1);
        assert.isNull(yield* mgr.getVerifiedPublicUrl);
        assert.isNull((yield* mgr.getStatus).publicUrl);
        const disabled = yield* mgr.configure({ mode: "disabled" });
        assert.equal(disabled.state, "disabled");
        assert.isTrue(spawned[0]!.killed);

        // An unresolved lookup cannot block settings forever or establish access.
        lookup = () => Effect.never;
        const configuring = yield* mgr.configure({ mode: "named" }).pipe(Effect.forkChild);
        yield* TestClock.adjust("7999 millis");
        assert.equal(spawned.length, 1);
        yield* TestClock.adjust("1 millis");
        const pending = yield* Fiber.join(configuring);
        assert.equal(pending.state, "starting");
        assert.equal(spawned.length, 2);
        assert.isNull(yield* mgr.getVerifiedPublicUrl);
      }),
    ).pipe(Effect.provide(makeTestLayers()));
  });

  it.effect("ignores duplicate old exits and cancels a queued recovery on shutdown", () => {
    const spawned: FakeProcess[] = [];
    const runtime = makeFakeRuntime({
      installed: true,
      probeRef: { result: { ok: true } },
      spawned,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const mgr = yield* CloudflaredTunnelManager.makeWithRuntime(runtime);
        yield* mgr.configure({ mode: "quick" });
        const old = spawned[0]!;
        old.emitExit(1);
        old.emitExit(1);
        yield* flushMicrotasks;
        assert.equal(spawned.length, 2);
        old.emitOutput("ERR failed to dial to edge with quic: timeout");
        old.emitExit(1);
        yield* flushMicrotasks;
        assert.equal(spawned.length, 2);
        spawned[1]!.emitExit(1);
        yield* mgr.shutdown;
        yield* flushMicrotasks;
        assert.equal(spawned.length, 2);
      }),
    ).pipe(Effect.provide(makeTestLayers()));
  });

  it("probes only guarded public HTTPS endpoints and matches the expected host identity", async () => {
    let exchanges = 0;
    let address = "203.0.113.10";
    let status = 200;
    let body = JSON.stringify({ environmentId: "fixture-environment" });
    const runtime = CloudflaredTunnelManager.makeNodeCloudflaredRuntime({
      lookup: () => Effect.succeed([address]),
      fetchImpl: (request) =>
        Effect.sync(() => {
          exchanges += 1;
          assert.deepEqual(request.addresses, [address]);
          assert.equal(request.deadlineMs, 8_000);
          assert.equal(request.maxBytes, 65_536);
          return {
            status,
            headers: { location: "https://other.example" },
            body: new TextEncoder().encode(body),
          };
        }),
    });
    const probe = () => runtime.probeEnvironment("https://tunnel.example", "fixture-environment");
    assert.isTrue((await probe()).ok);
    body = JSON.stringify({ environmentId: "other-environment" });
    assert.isFalse((await probe()).ok);
    status = 302;
    assert.isFalse((await probe()).ok);
    assert.equal(exchanges, 3);
    status = 200;
    body = " ".repeat(65_537);
    assert.isFalse((await probe()).ok);
    address = "127.0.0.1";
    assert.isFalse((await probe()).ok);
    assert.equal(exchanges, 4);
    assert.isFalse(
      (await runtime.probeEnvironment("http://tunnel.example", "fixture-environment")).ok,
    );
    assert.equal(exchanges, 4);
  });
});
