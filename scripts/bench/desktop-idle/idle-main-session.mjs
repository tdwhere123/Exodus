// Workload for ONE already running packaged desktop, invoked after its cold sample.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { ownedWorkloadFailure } from "../desktop-startup/bench-startup-options.mjs";
import { labels, seedFour } from "./idle-workload.mjs";

const instanceId = "pi-idle-fixture",
  provider = "idle-fixture",
  model = "baseline";
const modelDescriptor = { instanceId, model: provider + "/" + model, effort: "off" };

// Compute this from the *shipped* package with the packaged Electron node-mode loader.
// import-only rpc-entry resolves from the server entry, not from this benchmark's checkout.
export const checkShippedPi = `
import {createHash} from "node:crypto";
import {readFileSync,realpathSync} from "node:fs";
import * as p from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
const [entry, appRoot, version, json] = process.argv.slice(1);
const a=JSON.parse(json), pkg=p.resolve(fileURLToPath(import.meta.resolve(a.package+"/rpc-entry",pathToFileURL(entry).href)),"../../..");
const within=(parent,child)=>{const rel=p.relative(parent,child);return rel && !rel.startsWith(".."+p.sep) && rel!==".." && !p.isAbsolute(rel);};
if(!within(p.dirname(realpathSync(appRoot)),realpathSync(pkg))) process.exit(2);
const manifest=JSON.parse(readFileSync(p.join(pkg,"package.json"),"utf8"));
if(manifest.name!==a.package || manifest.version!==version) process.exit(3);
const cli=p.join(pkg,a.executableSubpath);
for(const [name, expected] of Object.entries({[p.basename(cli)]:a.sha256,...a.executionGuardInputs})){
  const file=realpathSync(p.join(p.dirname(cli),name));
  if(!within(realpathSync(pkg),file) || createHash("sha256").update(readFileSync(file)).digest("hex")!==expected) process.exit(4);
}`;

export function checkedOrigin(raw) {
  const u = new URL(raw);
  if (
    u.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(u.hostname) ||
    !u.port ||
    u.username ||
    u.password ||
    u.pathname !== "/" ||
    u.search ||
    u.hash
  )
    throw Error("Unverified desktop origin");
  return u.origin;
}
export function committedSnapshot(snapshot, threadId, messageId) {
  if (snapshot?.kind !== "snapshot" || snapshot.projection.thread.id !== threadId) return null;
  const run = snapshot.projection.runs.find((r) => r.userMessageId === messageId);
  return committedRun(run, snapshot.snapshotSequence);
}
function committedRun(run, sequence) {
  if (!run) return null;
  if (["failed", "interrupted", "cancelled", "rolled_back"].includes(run.status))
    throw Error("Main run did not complete");
  if (run.status !== "completed") return null;
  NodeAssert.ok(Number.isSafeInteger(sequence) && sequence > 0, "invalid durable sequence");
  return { sequence };
}
export function committedBarrier({ Effect: E, Stream, Option, client }, threadId, messageId) {
  return E.runPromise(
    E.gen(function* () {
      // A send receipt precedes native thread materialization. Wait for this exact shell,
      // not an arbitrary retry of a failed write. Errors (including authorization) propagate.
      const visible = yield* client["execution.subscribeShell"]({}).pipe(
        Stream.filter(
          (f) =>
            (f.kind === "snapshot" && f.snapshot.threads.some((t) => t.id === threadId)) ||
            (f.kind === "thread.updated" && f.thread.id === threadId),
        ),
        Stream.runHead,
      );
      Option.getOrThrow(visible);
      while (true) {
        const done = yield* client["execution.subscribeThread"]({
          threadId,
        }).pipe(
          Stream.map((frame) => {
            if (frame.kind === "snapshot") return committedSnapshot(frame, threadId, messageId);
            if (
              frame.kind !== "event" ||
              !["run.created", "run.updated"].includes(frame.event.type)
            )
              return null;
            const run = frame.event.payload;
            return run.threadId === threadId && run.userMessageId === messageId
              ? committedRun(run, frame.sequence)
              : null;
          }),
          Stream.filter((result) => result !== null),
          Stream.runHead,
        );
        if (Option.isSome(done)) return done.value;
        // Reconnect only after a clean end without a terminal run. RPC failures propagate.
        yield* E.sleep("160 millis");
      }
    }).pipe(E.timeout("40 seconds")),
  );
}

// This catalog is the same read-only local provider projection the installed UI consumes.
export function waitForConfiguredModel(
  { Effect: E, Stream, Option, client },
  evaluateReadiness,
  selection,
  timeout = "15 seconds",
) {
  return client.subscribeServerConfig({}).pipe(
    Stream.filter((frame) => {
      if (frame.version !== 1) return false;
      const providers =
        frame.type === "snapshot"
          ? frame.config.providers
          : frame.type === "providerStatuses"
            ? frame.payload.providers
            : null;
      if (providers === null) return false;
      const { status, model } = evaluateReadiness(
        { botId: "ephemeral-idle-preflight", defaultModel: selection },
        providers,
        { cwd: null },
      );
      return (
        status === "ready" &&
        model?.instanceId === selection.instanceId &&
        model.model === selection.model &&
        model.effort === selection.effort
      );
    }),
    Stream.runHead,
    E.map(Option.getOrThrow),
    E.asVoid,
    E.timeout(timeout),
  );
}

async function libraries(repo) {
  const req = NodeModule.createRequire(NodePath.join(repo, "apps/server/package.json"));
  const src = (path) => NodeURL.pathToFileURL(NodePath.join(repo, path)).href;
  const deps = await Promise.all(
    [
      "effect/Effect",
      "effect/Layer",
      "effect/rpc/RpcClient",
      "effect/rpc/RpcSerialization",
      "effect/socket/Socket",
      "@effect/platform-node/NodeWS",
      "effect/Stream",
      "effect/Option",
    ].map((id) => import(NodeURL.pathToFileURL(req.resolve(id)).href)),
  );
  const extras = await Promise.all(
    [
      "packages/contracts/src/protocol/rpc/index.ts",
      "packages/contracts/src/host/index.ts",
      "apps/server/test/testkit/model/localModelEndpoint.ts",
      "packages/shared/src/bot/botModelReadiness.ts",
      "packages/shared/src/execution/executionBoundedSnapshot.ts",
    ].map((path) => import(src(path))),
  );
  return [...deps, ...extras];
}
export async function withMainHistories(context, use) {
  let stage = "b8-owner";
  let endpoint;
  try {
    const { app, env, repo, host } = context;
    const check = async () =>
      NodeAssert.deepStrictEqual(await context.verifyOwnedHost(), host, "host changed");
    await check();
    if (app.process().pid !== context.pid || env.EXODUS_TEST_PI_EXECUTABLE || env.NODE_OPTIONS)
      throw Error("Unexpected desktop environment");
    const origin = checkedOrigin(context.origin);
    const profile = await NodeFSP.realpath(context.profile);
    if (
      (await NodeFSP.realpath(env.HOME)) !== NodePath.join(profile, "home") ||
      (await NodeFSP.realpath(env.EXODUS_HOME)) !== NodePath.join(profile, "home", ".exodus")
    )
      throw Error("Not a fixture profile");
    const { exe, appPath, packaged } = await app.evaluate(({ app: running }) => ({
      exe: running.getPath("exe"),
      appPath: running.getAppPath(),
      packaged: running.isPackaged,
    }));
    if (!packaged || !NodePath.isAbsolute(exe) || !NodePath.isAbsolute(appPath))
      throw Error("Not packaged");
    const entry = NodePath.join(appPath, "apps/server/dist/bin.mjs");
    const run = (args) =>
      NodeChildProcess.spawnSync(exe, args, {
        cwd: profile,
        env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 18000,
        maxBuffer: 16384,
        encoding: "utf8",
      });
    stage = "b8-shipped-pi";
    const pins = JSON.parse(await NodeFSP.readFile(NodePath.join(repo, "pins.json"), "utf8")).pi;
    const pi = run([
      "--experimental-import-meta-resolve",
      "--input-type=module",
      "-e",
      checkShippedPi,
      entry,
      appPath,
      pins.version,
      JSON.stringify(pins.artifacts["linux-x64"]),
    ]);
    if (pi.status !== 0) {
      if (pi.status === 2) stage = "b8-shipped-pi-placement";
      if (pi.status === 3) stage = "b8-shipped-pi-version";
      if (pi.status === 4) stage = "b8-shipped-pi-digest";
      throw Error("Pi identity unavailable");
    }
    stage = "b8-session-issue";
    await check();
    const scopes = [
      "orchestration:read",
      "orchestration:operate",
      "terminal:read",
      "providers:manage",
    ];
    const issued = run([
      entry,
      "auth",
      "session",
      "issue",
      "--token-only",
      "--ttl",
      "5m",
      "--label",
      "idle-synthetic",
      "--base-dir",
      env.EXODUS_HOME,
      ...scopes.flatMap((s) => ["--scope", s]),
    ]);
    if (issued.status !== 0 || !issued.stdout.trim()) throw Error("No session");
    stage = "b8-ticket";
    await check();
    const res = await fetch(origin + "/api/auth/websocket-ticket", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { authorization: "Bearer " + issued.stdout.trim() },
    });
    if (!res.ok) throw Error("Ticket denied");
    const { ticket } = await res.json();
    if (typeof ticket !== "string" || !ticket.length) throw Error("Empty ticket");
    stage = "b8-rpc-dependencies";
    const [E, L, R, Serializer, S, WS, Stream, Option, G, H, Endpoint, Readiness, Snapshot] =
      await libraries(repo);
    const url = new URL("/ws", origin);
    url.protocol = "ws:";
    url.searchParams.set("orchestrationProtocol", H.ORCHESTRATION_PROTOCOL_VERSION);
    if (H.ORCHESTRATION_SCHEMA_FINGERPRINT)
      url.searchParams.set("schemaFingerprint", H.ORCHESTRATION_SCHEMA_FINGERPRINT);
    url.searchParams.set("wsTicket", ticket);
    const layer = L.build(
      R.layerProtocolSocket().pipe(
        L.provide(S.layerWebSocket(url.href)),
        L.provide(Serializer.layerJson),
        L.provide(WS.layerWebSocketConstructor),
      ),
    );
    stage = "b8-local-endpoint";
    endpoint = await Endpoint.startLocalModelEndpoint(
      ...labels.map((x) => ({ chunks: [{ text: x.answer }] })),
    );
    try {
      stage = "b8-local-provider-file";
      const agent = await NodeFSP.mkdtemp(NodePath.join(profile, "pi-workload-"));
      const sessions = NodePath.join(agent, "sessions");
      await NodeFSP.mkdir(sessions, { mode: 0o700 });
      const loop = new URL(endpoint.baseUrl);
      if (loop.protocol !== "http:" || loop.hostname !== "127.0.0.1")
        throw Error("Not a loopback fixture");
      await NodeFSP.writeFile(
        NodePath.join(agent, "models.json"),
        JSON.stringify({
          providers: {
            [provider]: {
              baseUrl: endpoint.baseUrl,
              api: "openai-completions",
              apiKey: "fixture-only",
              models: [{ id: model, contextWindow: 32768 }],
            },
          },
        }),
        { flag: "wx", mode: 0o600 },
      );
      return await E.runPromise(
        E.scoped(
          E.gen(function* () {
            stage = "b8-rpc-connect";
            const scope = yield* layer;
            const client = yield* R.make(G.WsRpcGroup).pipe(E.provideContext(scope));
            yield* E.promise(check);
            stage = "b8-provider-update";
            yield* client["server.updateSettings"]({
              patch: {},
              providerInstanceMutation: {
                operation: "create",
                instanceId,
                instance: {
                  driver: "pi",
                  enabled: true,
                  config: {
                    launchArgs:
                      "--offline --no-context-files --no-extensions --no-skills --no-prompt-templates --no-themes --provider " +
                      provider +
                      " --model " +
                      model,
                  },
                  environment: [
                    { name: "PI_CODING_AGENT_DIR", value: agent, sensitive: false },
                    { name: "PI_CODING_AGENT_SESSION_DIR", value: sessions, sensitive: false },
                  ],
                },
              },
            });
            const api = { Effect: E, Stream, Option, client };
            stage = "b8-provider-readiness";
            yield* E.promise(check);
            yield* waitForConfiguredModel(
              api,
              Readiness.evaluateBotModelReadiness,
              modelDescriptor,
            );
            const checkedClient = {
              "exodus.command.dispatch": (payload) =>
                E.promise(check).pipe(E.andThen(() => client["exodus.command.dispatch"](payload))),
              "execution.subscribeThread": (payload) =>
                client["execution.subscribeThread"](payload),
            };
            const { rows } = yield* seedFour(
              E,
              Stream,
              Option,
              checkedClient,
              modelDescriptor,
              (thread, message) => committedBarrier(api, thread, message),
              (next) => {
                stage = next;
              },
              Snapshot.boundedSnapshotProjection,
            );
            stage = "b8-request-count";
            NodeAssert.strictEqual(endpoint.requestCount, 4);
            yield* E.promise(check);
            stage = "b8-native-workload";
            return yield* E.promise(() =>
              use({ histories: rows, client, host, Effect: E, Stream }),
            );
          }),
        ),
      );
    } finally {
      try {
        await endpoint[Symbol.asyncDispose]();
      } catch (error) {
        stage = "b8-endpoint-cleanup";
        throw error;
      }
    }
  } catch (error) {
    // Only a fixed stage and this owned synthetic endpoint's count leave the failing workload.
    throw ownedWorkloadFailure(stage, endpoint?.requestCount ?? 0, error);
  }
}
