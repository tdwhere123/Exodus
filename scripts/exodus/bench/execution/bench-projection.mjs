// thread-reconnect. Server reconnect handler up through its synchronization marker; not network/paint time.
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import * as NodePerfHooks from "node:perf_hooks";

const root = NodePath.resolve(
  process.env.EXODUS_BENCH_ROOT ?? NodeURL.fileURLToPath(new URL("../../../../", import.meta.url)),
);
const from = NodeModule.createRequire(NodePath.join(root, "apps/server/package.json"));
const mod = (id) => import(NodeURL.pathToFileURL(from.resolve(id)).href);
const hostProcess = await import(
  NodeURL.pathToFileURL(NodePath.join(root, "packages/shared/src/host/process/HostProcess.ts")).href
);
const src = (name) =>
  import(NodeURL.pathToFileURL(NodePath.join(root, "apps/server/src", name)).href);
const [Effect, Layer, Stream, Platform, Sqlite, Events, Projection, Management, Ws] =
  await Promise.all([
    mod("effect/Effect"),
    mod("effect/Layer"),
    mod("effect/Stream"),
    mod("@effect/platform-node/NodeServices"),
    src("platform/sqlite/Sqlite.ts"),
    src("platform/sqlite/OrchestrationEventStore.ts"),
    src("execution/engine/projection/ProjectionStore.ts"),
    src("execution/engine/threads/ThreadManagementService.ts"),
    src("transport/ws/streams/threadStreams.ts"),
  ]);
await src("composition/startup/migrations/Migrations.ts");
const args = process.argv.slice(2);
function numberArg(key, fallback, min, max) {
  const options = args.filter((x) => x.startsWith("--" + key + "="));
  NodeAssert.ok(options.length <= 1, "duplicate option: " + key);
  const n = options.length ? Number(options[0].split("=")[1]) : fallback;
  NodeAssert.ok(
    Number.isSafeInteger(n) && n >= min && n <= max,
    key + " outside " + min + ".." + max,
  );
  return n;
}
NodeAssert.ok(
  args.every((x) => /^--(messages|samples|warmup)=\d+$/.test(x)),
  "unexpected bench flag",
);
const count = numberArg("messages", 1000, 32, 100000);
const samples = numberArg("samples", 30, 5, 200);
const warmup = numberArg("warmup", 6, 1, 40);
const thread = "launch-check-thread";
const tail = 16; // Eight complete message/item pairs, under the real replay budget.
const fixture = NodePath.join(root, "scripts/fixtures/desktop-launch/statev2.sqlite");
const seedSha = NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(fixture)).digest("hex");
const storage = NodeFS.statfsSync(NodeOS.tmpdir(), { bigint: true });
// Based on the real 1k/10k row growth (~3,104B/msg), use 3,500B/msg, budget space for
// a second copy of the *whole* DB/WAL, and reserve an independent 64 MiB of disk headroom.
const required =
  2n * (BigInt(NodeFS.statSync(fixture).size) + BigInt(count) * 3500n) + 64n * 1024n * 1024n;
const available = storage.bavail * storage.bsize;
if (available < required)
  throw Error(
    "thread-reconnect NOT_VERIFIED: corpus + journal + reserve need " +
      required +
      " free bytes, have " +
      available +
      "; choose a larger temporary volume",
  );
const source = Object.fromEntries(
  [
    "pins.json",
    "apps/server/src/transport/ws/streams/threadStreams.ts",
    "apps/server/src/execution/engine/projection/ProjectionStore.ts",
    "packages/client-runtime/src/execution/engine/projection/threadStream.ts",
  ].map((f) => [
    f,
    NodeCrypto.createHash("sha256")
      .update(NodeFS.readFileSync(NodePath.join(root, f)))
      .digest("hex"),
  ]),
);
const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-b4-"));
const file = NodePath.join(dir, "history.sqlite");
const ms = (start) => NodePerfHooks.performance.now() - start;
const quantile = (raw, p) => raw.toSorted((a, b) => a - b)[Math.ceil(raw.length * p) - 1];

function seed(first, last) {
  if (first === 3) NodeFS.copyFileSync(fixture, file);
  const db = new NodeSqlite.DatabaseSync(file);
  try {
    // Seed bulk history outside timing, cloning real message/item/journal shapes. All original
    // indexes and row-maintenance/FTS triggers run; never substitute a bare messages table.
    NodeAssert.strictEqual(db.prepare("PRAGMA application_id").get().application_id, 0x45583031);
    const mt = "orchestration_v2_projection_messages",
      it = "orchestration_v2_projection_turn_items",
      et = "orchestration_events";
    const insert = (table, row) => {
      const keys = Object.keys(row);
      const stmt = db.prepare(
        "INSERT INTO " +
          table +
          " (" +
          keys.join(",") +
          ") VALUES (" +
          keys.map(() => "?").join(",") +
          ")",
      );
      return (r) => stmt.run(...keys.map((k) => r[k]));
    };
    const templates = ["user", "assistant"].map((role) => {
      const m = db
        .prepare("SELECT * FROM " + mt + " WHERE thread_id=? AND role=?")
        .get(thread, role);
      const i = db
        .prepare("SELECT * FROM " + it + " WHERE thread_id=? AND type=?")
        .get(thread, role + "_message");
      const e = db
        .prepare(
          "SELECT * FROM " +
            et +
            " WHERE stream_id=? AND event_type='message.updated' ORDER BY sequence LIMIT 1",
        )
        .get(thread);
      NodeAssert.ok(
        m && i && e,
        "release seed must retain a user and an assistant row in this thread",
      );
      return { m, i, e, im: insert(mt, m), ii: insert(it, i), ie: insert(et, e) };
    });
    const latest = db.prepare("SELECT max(sequence) AS hi FROM " + et).get().hi;
    let vers = db
      .prepare("SELECT max(stream_version) AS hi FROM " + et + " WHERE stream_id=?")
      .get(thread).hi;
    let seq = latest;
    db.exec("BEGIN");
    for (let n = first; n <= last; n++) {
      const { m, i, e, im, ii, ie } = templates[(n - 1) % 2];
      const msg = "b4-msg-" + n,
        item = "b4-item-" + n,
        t = "Stable message " + n + " " + m.role;
      const body = JSON.stringify({ ...JSON.parse(m.payload_json), id: msg, text: t });
      const view = JSON.stringify({
        ...JSON.parse(i.payload_json),
        id: item,
        messageId: msg,
        ordinal: n,
        text: t,
      });
      im({ ...m, message_id: msg, payload_json: body, search_text: t });
      ii({ ...i, turn_item_id: item, ordinal: n, payload_json: view });
      for (const [type, payload] of [
        ["message.updated", body],
        ["turn-item.updated", view],
      ]) {
        seq++;
        ie({
          ...e,
          sequence: seq,
          event_id: "b4-event-" + seq,
          stream_version: ++vers,
          event_type: type,
          payload_json: payload,
        });
      }
    }
    db.prepare(
      "UPDATE orchestration_v2_projection_metadata SET last_sequence=? WHERE projection_name='thread-projections'",
    ).run(seq);
    db.exec("COMMIT");
    NodeAssert.strictEqual(
      db.prepare("SELECT count(*) AS n FROM " + mt + " WHERE thread_id=?").get(thread).n,
      last,
    );
    NodeAssert.strictEqual(
      db.prepare("SELECT count(*) AS n FROM " + it + " WHERE thread_id=?").get(thread).n,
      last,
    );
    NodeAssert.strictEqual(
      db.prepare("SELECT count(*) AS n FROM " + et + " WHERE stream_id=?").get(thread).n,
      2 * last + 1,
    );
    return seq;
  } finally {
    db.close();
  }
}

try {
  const prior = seed(3, count - tail / 2);
  const client = await import(
    NodeURL.pathToFileURL(
      NodePath.join(
        root,
        "packages/client-runtime/src/execution/engine/projection/threadStream.ts",
      ),
    ).href
  );
  const measured = Effect.gen(function* () {
    const view = yield* Projection.ProjectionStoreV2;
    yield* Events.OrchestrationEventStore;
    const base = {
      threadId: thread,
      requestCompletionMarker: true,
      acceptBoundedSnapshot: true,
      acceptDeferredWork: true,
      acceptCompactTurnItems: true,
      acceptDedupedBodies: true,
      acceptCompactIds: true,
    };
    // The WS handler owns resume negotiation, real SQLite reader window, wire projection and
    // stored-event replay. Stop at synchronized; a subsequently polled live tail is out of scope.
    const owner = {
      getThreadSnapshotWindow: view.getThreadSnapshotWindow,
      getThreadSnapshot: view.getThreadSnapshot,
      getThreadShell: view.getThreadShell,
      streamStoredEventsFrom: () =>
        Stream.die(new Error("thread-reconnect unexpectedly consumed the live tail")),
    };
    const read = (request) =>
      Ws.subscribeOrchestrationV2Thread(request).pipe(
        Effect.provideService(Management.ThreadManagementService, owner),
        Effect.flatMap((s) =>
          s.pipe(
            Stream.takeUntil((x) => x.kind === "synchronized"),
            Stream.runCollect,
          ),
        ),
        Effect.map(Array.from),
      );
    const previous = yield* read(base);
    const priorClient = previous.reduce(
      client.applyThreadStreamItem,
      client.initialThreadStreamState,
    );
    NodeAssert.strictEqual(priorClient.sequence, prior);
    const high = seed(count - tail / 2 + 1, count);
    NodeAssert.strictEqual(high - prior, tail);
    const result = { snapshot: [], incremental: [], clientSnapshot: [], clientIncremental: [] },
      size = {},
      hashes = {};
    for (let n = -warmup; n < samples; n++)
      for (const kind of n % 2 === 0 ? ["snapshot", "incremental"] : ["incremental", "snapshot"]) {
        const start = NodePerfHooks.performance.now();
        const arr = yield* read({
          ...base,
          ...(kind === "incremental" ? { afterSequence: prior } : {}),
        });
        const encoded = JSON.stringify(arr);
        const elapsed = ms(start);
        const clientStart = NodePerfHooks.performance.now();
        const projected = arr.reduce(
          client.applyThreadStreamItem,
          kind === "incremental" ? priorClient : client.initialThreadStreamState,
        );
        const clientMs = ms(clientStart);
        NodeAssert.strictEqual(projected.sequence, high);
        NodeAssert.ok(
          projected.projection.messages.some(
            (x) => x.id === "b4-msg-" + count && x.text.startsWith("Stable message " + count),
          ),
        );
        if (n >= 0)
          result[kind === "snapshot" ? "clientSnapshot" : "clientIncremental"].push(clientMs);
        NodeAssert.strictEqual(arr.at(-1)?.kind, "synchronized");
        if (kind === "incremental")
          NodeAssert.deepStrictEqual(
            arr.slice(0, -1).map((x) => [x.kind, x.sequence]),
            Array.from({ length: tail }, (_, i) => ["event", high - tail + 1 + i]),
          );
        else {
          NodeAssert.strictEqual(arr.length, 2);
          NodeAssert.strictEqual(arr[0].kind, "snapshot");
          NodeAssert.strictEqual(arr[0].snapshotSequence, high);
          NodeAssert.ok(
            encoded.includes("b4-item-" + count) || encoded.includes("Stable message " + count),
            "snapshot missing last item",
          );
        }
        const hash = NodeCrypto.createHash("sha256").update(encoded).digest("hex");
        NodeAssert.ok(!hashes[kind] || hashes[kind] === hash, "nondeterministic replay");
        hashes[kind] = hash;
        size[kind] = Buffer.byteLength(encoded);
        if (n >= 0) result[kind].push(elapsed);
      }
    return {
      responseJsonBytes: size,
      resultHash: hashes,
      measurements: Object.fromEntries(
        Object.entries(result).map(([k, v]) => [
          k,
          { p50Ms: quantile(v, 0.5), p95Ms: quantile(v, 0.95), rawMs: v },
        ]),
      ),
    };
  }).pipe(
    Effect.provide(Layer.merge(Projection.layer, Events.layer)),
    Effect.provide(Sqlite.layerFromPath(file)),
    Effect.provide(Platform.layer),
  );
  const data = await Effect.runPromise(measured);
  console.log(
    JSON.stringify({
      id: "thread-reconnect",
      scope:
        "server WS subscribe handler to synchronized + response JSON; separate production client reducer after actual prior snapshot; excludes socket/transit/DOM",
      fixture: NodePath.basename(fixture),
      fixtureSha256: seedSha,
      messages: count,
      replayEvents: tail,
      samples,
      warmup,
      fixtureBytes: NodeFS.statSync(file).size,
      entrySourceSha256: source,
      runtime: {
        node: process.version,
        sqlite: process.versions.sqlite,
        platform: hostProcess.Platform.defaultValue(),
        arch: hostProcess.Architecture.defaultValue(),
      },
      requiredFreeBytes: Number(required),
      ...data,
    }),
  );
} finally {
  NodeFS.rmSync(dir, { recursive: true, force: true });
}
