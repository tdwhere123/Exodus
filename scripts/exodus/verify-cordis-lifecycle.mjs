//   dir=$(mktemp -d)
//   cp scripts/exodus/verify-cordis-lifecycle.mjs "$dir/"
//   HOME="$dir" npm install --prefix "$dir" --ignore-scripts --no-audit --no-fund --save-exact cordis@4.0.0-rc.15 effect@4.1.5
//   HOME="$dir" node --test "$dir/verify-cordis-lifecycle.mjs"
import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeTest from "node:test";
import * as NodeWorkerThreads from "node:worker_threads";
import { Context, FiberState } from "cordis";
import { Effect } from "effect";

// Effect owns the host port and the root. Cordis owns the registrations on it.
// Keep a witness across host scopes to detect overlooked or overlapping releases.
function makeHost() {
  const active = new Set();
  const releases = [];
  const open = Effect.gen(function* () {
    const { port1, port2 } = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeWorkerThreads.MessageChannel()),
      (channel) =>
        Effect.promise(async () => {
          const listeners = channel.port1.listenerCount("message");
          const closed = Promise.all([
            NodeEvents.once(channel.port1, "close"),
            NodeEvents.once(channel.port2, "close"),
          ]);
          channel.port1.close();
          channel.port2.close();
          await closed;
          NodeAssert.equal(listeners, 0);
          releases.push("host");
        }),
    );
    const root = yield* Effect.acquireRelease(
      Effect.sync(() => new Context()),
      (ctx) => Effect.promise(() => ctx.fiber.dispose()),
    );
    const consumer = root.inject(["sample"], (ctx) => {
      const revision = ctx.sample.revision;
      ctx.effect(() => {
        const respond = () => port1.postMessage(revision);
        NodeAssert.equal(active.size, 0);
        active.add(respond);
        port1.on("message", respond);
        return async () => {
          await Promise.resolve();
          port1.off("message", respond);
          active.delete(respond);
          releases.push(revision);
        };
      });
    });
    const read = async () => {
      NodeAssert.equal(active.size, 1);
      NodeAssert.equal(port1.listenerCount("message"), 1);
      const response = NodeEvents.once(port2, "message", { signal: AbortSignal.timeout(2000) });
      port2.postMessage("read");
      return (await response)[0];
    };
    return { root, consumer, read };
  });
  const exercise = (check) =>
    Effect.flatMap(open, (instance) => Effect.promise(() => check(instance)));
  return { exercise, active, releases };
}

function provideSample(ctx, config) {
  ctx.provide("sample", { revision: config.revision });
}

NodeTest.test("consumer waits, reloads with configuration and detaches on disable", async () => {
  const host = makeHost();
  await Effect.runPromise(
    Effect.scoped(
      host.exercise(async ({ root, consumer, read }) => {
        await consumer;
        NodeAssert.equal(consumer.state, FiberState.PENDING);
        NodeAssert.equal(host.active.size, 0);
        const provider = root.use(provideSample, { revision: 1 });
        await provider;
        await consumer;
        NodeAssert.equal(await read(), 1);
        await provider.update({ revision: 2 });
        // update acknowledges configuration. Await the fibers for readiness.
        await provider;
        await consumer;
        NodeAssert.deepEqual(host.releases, [1]);
        NodeAssert.equal(await read(), 2);
        await provider.dispose();
        await consumer;
        NodeAssert.equal(consumer.state, FiberState.PENDING);
        NodeAssert.equal(host.active.size, 0);
        NodeAssert.equal(root.get("sample"), undefined);
        NodeAssert.deepEqual(host.releases, [1, 2]);
      }),
    ),
  );
  NodeAssert.deepEqual(host.releases, [1, 2, "host"]);
});

NodeTest.test(
  "failed activation rolls back, leaves a sibling usable and recovers on update",
  async () => {
    const host = makeHost();
    await Effect.runPromise(
      Effect.scoped(
        host.exercise(async ({ root, consumer, read }) => {
          await root.use(provideSample, { revision: 1 });
          await consumer;
          const released = [];
          const sibling = root.use(
            (ctx, config) => {
              ctx.effect(() => () => {
                released.push(config.revision);
              });
              ctx.provide("sibling", config.revision);
              if (config.broken) throw new Error("fixture activation failed");
            },
            { revision: 0, broken: false },
          );
          await sibling;
          NodeAssert.equal(root.get("sibling"), 0);
          await sibling.update({ revision: 1, broken: true });
          await NodeAssert.rejects(Promise.resolve(sibling), /fixture activation failed/);
          NodeAssert.equal(sibling.state, FiberState.FAILED);
          NodeAssert.equal(root.get("sibling"), undefined);
          NodeAssert.deepEqual(released, [0, 1]);
          NodeAssert.equal(await read(), 1);
          await sibling.update({ revision: 2, broken: false });
          await sibling;
          NodeAssert.equal(sibling.state, FiberState.ACTIVE);
          NodeAssert.equal(root.get("sibling"), 2);
          await sibling.dispose();
          NodeAssert.deepEqual(released, [0, 1, 2]);
          NodeAssert.equal(await read(), 1);
        }),
      ),
    );
    NodeAssert.deepEqual(host.releases, [1, "host"]);
  },
);

NodeTest.test(
  "scope failure and restart leave exactly one live registration per host",
  async () => {
    const host = makeHost();
    for (const revision of [1, 2]) {
      const cycle = Effect.scoped(
        Effect.gen(function* () {
          yield* host.exercise(async ({ root, consumer, read }) => {
            await root.use(provideSample, { revision });
            await consumer;
            const duplicate = root.use(provideSample, { revision: 99 });
            await NodeAssert.rejects(Promise.resolve(duplicate), /has been registered/);
            NodeAssert.equal(duplicate.state, FiberState.FAILED);
            NodeAssert.equal(await read(), revision);
          });
          if (revision === 1) return yield* Effect.fail("fixture host failure");
        }),
      );
      const result = await Effect.runPromise(Effect.result(cycle));
      if (revision === 1) NodeAssert.equal(result.failure, "fixture host failure");
      else NodeAssert.equal(result._tag, "Success");
      NodeAssert.equal(host.active.size, 0);
    }
    NodeAssert.deepEqual(host.releases, [1, "host", 2, "host"]);
  },
);
