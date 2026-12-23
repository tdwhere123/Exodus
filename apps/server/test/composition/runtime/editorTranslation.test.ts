import { expect, it } from "@effect/vitest";
import { BotId } from "@exodus/contracts/protocol/identity";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";

import { makeEditorTranslation } from "../../../src/composition/runtime/editorTranslation.ts";
import { EditorTranslationBusyError } from "../../../src/execution/context/editorDisclosure.ts";
import { runDocumentWorker } from "../../../src/platform/process/documentWorker.ts";
import { makeSourceExtensions } from "../../../src/composition/runtime/sourceExtensions.ts";
import {
  DocumentExecutor,
  makeDocumentExecutor,
} from "../../../src/observation/documentExtensions.ts";
import {
  changeDocumentExtension as change,
  documentPackageDigest,
  getAuthorizedDocumentPackage,
} from "../../../src/observation/documentRegistry.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { insertBot } from "../../access/session/Authorization.testkit.ts";

const id = "local.selection";
const botId = BotId.make("bot:translator");
const release = (version: string, op: "lowercase" | "uppercase") => {
  const json = buildDocumentPackage({
    manifest: {
      apiVersion: 1,
      id,
      version,
      provides: { name: "document.extract", major: 1 },
      input: "document",
    },
    title: "Selection case",
    permissions: ["selection"],
    program: { apiVersion: 1, steps: [{ op }] },
    tests: [{ input: "Hello", expected: op === "lowercase" ? "hello" : "HELLO" }],
  });
  return { json, digest: documentPackageDigest(json) };
};
const original = release("1.0.0", "lowercase");
const replacement = release("2.0.0", "uppercase");

it.live.each(["revocation", "cancellation"] as const)(
  "discards an in-flight extraction on %s without blocking concurrent requests",
  (reason) =>
    Effect.gen(function* () {
      yield* insertBot(botId);
      yield* change({ action: "installLocal", id, ...original, expectedRevision: 0 });
      yield* change({ action: "grant", id, botId, expectedRevision: 1 });
      yield* change({ action: "enable", id, expectedRevision: 2 });
      const authorized = ({ digest, json }: typeof original, revision: number) =>
        getAuthorizedDocumentPackage({ id, digest, botId, revision }).pipe(
          Effect.map((current) => current === json),
        );
      const initialGrant = authorized(original, 3);
      const worker = yield* makeDocumentExecutor();
      const extracted = yield* Deferred.make<string>();
      const deliver = yield* Deferred.make<void>();
      const inputs: string[] = [];
      const executor = DocumentExecutor.of({
        execute: Effect.fn("EditorTranslationFixture.execute")(function* (input) {
          if (input.operation === "run") inputs.push(input.text);
          const reply = yield* worker.execute(input);
          // Hold only delivery of the first real worker result, never worker shutdown.
          if (input.operation === "run" && reply._tag === "run" && input.text === "# Hello old") {
            yield* Deferred.succeed(extracted, reply.text);
            yield* Deferred.await(deliver);
          }
          return reply;
        }),
      });
      const { prepare } = yield* makeEditorTranslation(
        yield* makeSourceExtensions({ namespace: "external" }),
        executor,
      );
      const pending = yield* prepare(original.json)!("# Hello old", initialGrant).pipe(
        Effect.forkScoped,
      );
      expect(yield* Deferred.await(extracted).pipe(Effect.timeout("8 seconds"))).toBe(
        "# hello old",
      );
      // Concurrent default and custom-package requests complete without waiting on or colliding with pending.
      expect(yield* prepare()!("# Hello competing", Effect.succeed(true))).toBe("你好 competing");
      expect(yield* prepare(original.json)!("# Hello duplicate", initialGrant)).toBe(
        "# hello duplicate",
      );
      if (reason === "revocation") {
        yield* change({ action: "revoke", id, botId, expectedRevision: 3 });
        yield* Deferred.succeed(deliver, undefined);
        expect(yield* Fiber.join(pending)).toBeNull();
      } else {
        yield* Fiber.interrupt(pending);
        const exit = yield* Fiber.await(pending);
        expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        expect(yield* prepare(original.json)!("# Hello retry", initialGrant)).toBe("# hello retry");
      }
      expect(yield* prepare()!("# Hello default", Effect.succeed(true))).toBe("你好 default");

      // Reusing the package id must not resurrect the old grant or its Cordis instance.
      const installed = yield* change({
        action: "installLocal",
        id,
        ...replacement,
        expectedRevision: reason === "revocation" ? 4 : 3,
      });
      const granted = yield* change({
        action: "grant",
        id,
        botId,
        expectedRevision: installed.revision,
      });
      const enabled = yield* change({ action: "enable", id, expectedRevision: granted.revision });
      expect(yield* prepare(original.json)!("# Hello stale", initialGrant)).toBeNull();
      expect(
        yield* prepare(replacement.json)!("# Hello new", authorized(replacement, enabled.revision)),
      ).toBe("# HELLO NEW");
      expect(inputs).toEqual(
        reason === "revocation"
          ? ["# Hello old", "# Hello duplicate", "# Hello new"]
          : ["# Hello old", "# Hello duplicate", "# Hello retry", "# Hello new"],
      );
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.live("runs concurrent in-flight translations in isolated pipelines without cross-talk", () =>
  Effect.gen(function* () {
    const worker = yield* makeDocumentExecutor();
    const enteredA = yield* Deferred.make<void>();
    const enteredB = yield* Deferred.make<void>();
    const releaseA = yield* Deferred.make<void>();
    const releaseB = yield* Deferred.make<void>();

    const executor = DocumentExecutor.of({
      execute: Effect.fn("EditorTranslationConcurrencyFixture.execute")(function* (input) {
        const reply = yield* worker.execute(input);
        if (input.operation === "run" && reply._tag === "run" && input.text === "# Hello alpha") {
          yield* Deferred.succeed(enteredA, undefined);
          yield* Deferred.await(releaseA);
        } else if (
          input.operation === "run" &&
          reply._tag === "run" &&
          input.text === "# Hello beta"
        ) {
          yield* Deferred.succeed(enteredB, undefined);
          yield* Deferred.await(releaseB);
        }
        return reply;
      }),
    });

    const { prepare } = yield* makeEditorTranslation(
      yield* makeSourceExtensions({ namespace: "external" }),
      executor,
    );

    const fiberA = yield* prepare(original.json)!("# Hello alpha", Effect.succeed(true)).pipe(
      Effect.forkScoped,
    );
    yield* Deferred.await(enteredA).pipe(Effect.timeout("8 seconds"));

    // While A is held in-flight, fork B with the same manifest.id but a different package.
    const fiberB = yield* prepare(replacement.json)!("# Hello beta", Effect.succeed(true)).pipe(
      Effect.forkScoped,
    );
    yield* Deferred.await(enteredB).pipe(Effect.timeout("8 seconds"));

    // A third default-pipeline request finishes immediately while A and B are both held.
    expect(yield* prepare()!("# Hello gamma", Effect.succeed(true))).toBe("你好 gamma");

    // Release B before A to verify out-of-order completion preserves per-request results.
    yield* Deferred.succeed(releaseB, undefined);
    expect(yield* Fiber.join(fiberB)).toBe("# HELLO BETA");

    yield* Deferred.succeed(releaseA, undefined);
    expect(yield* Fiber.join(fiberA)).toBe("# hello alpha");
  }),
);

it.live(
  "isolates concurrent v1 revocation and v2 activation so only the revoked request returns null",
  () =>
    Effect.gen(function* () {
      yield* insertBot(botId);
      yield* change({ action: "installLocal", id, ...original, expectedRevision: 0 });
      yield* change({ action: "grant", id, botId, expectedRevision: 1 });
      yield* change({ action: "enable", id, expectedRevision: 2 });
      const authorized = ({ digest, json }: typeof original, revision: number) =>
        getAuthorizedDocumentPackage({ id, digest, botId, revision }).pipe(
          Effect.map((current) => current === json),
        );

      const worker = yield* makeDocumentExecutor();
      const enteredV1 = yield* Deferred.make<void>();
      const releaseV1 = yield* Deferred.make<void>();
      const executor = DocumentExecutor.of({
        execute: Effect.fn("EditorTranslationUpgradeFixture.execute")(function* (input) {
          const reply = yield* worker.execute(input);
          if (input.operation === "run" && reply._tag === "run" && input.text === "# Hello v1") {
            yield* Deferred.succeed(enteredV1, undefined);
            yield* Deferred.await(releaseV1);
          }
          return reply;
        }),
      });

      const { prepare } = yield* makeEditorTranslation(
        yield* makeSourceExtensions({ namespace: "external" }),
        executor,
      );

      const pendingV1 = yield* prepare(original.json)!("# Hello v1", authorized(original, 3)).pipe(
        Effect.forkScoped,
      );
      yield* Deferred.await(enteredV1).pipe(Effect.timeout("8 seconds"));

      // Revoke v1 and enable v2 while v1 is still in-flight.
      const revoked = yield* change({ action: "revoke", id, botId, expectedRevision: 3 });
      const installed = yield* change({
        action: "installLocal",
        id,
        ...replacement,
        expectedRevision: revoked.revision,
      });
      const granted = yield* change({
        action: "grant",
        id,
        botId,
        expectedRevision: installed.revision,
      });
      const enabled = yield* change({ action: "enable", id, expectedRevision: granted.revision });

      // Concurrent v2 request succeeds immediately.
      expect(
        yield* prepare(replacement.json)!("# Hello v2", authorized(replacement, enabled.revision)),
      ).toBe("# HELLO V2");

      // Releasing v1 fails post-stage authorize() recheck and returns null without polluting v2.
      yield* Deferred.succeed(releaseV1, undefined);
      expect(yield* Fiber.join(pendingV1)).toBeNull();
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.live("isolates interruption and worker failure of one request from a concurrent sibling", () =>
  Effect.gen(function* () {
    const worker = yield* makeDocumentExecutor();
    const enteredA = yield* Deferred.make<void>();
    const enteredB = yield* Deferred.make<void>();
    const releaseA = yield* Deferred.make<void>();
    const releaseB = yield* Deferred.make<void>();

    const executor = DocumentExecutor.of({
      execute: Effect.fn("EditorTranslationFailureFixture.execute")(function* (input) {
        if (input.operation === "run" && input.text === "# Hello fail") {
          return yield* Effect.fail({ reason: "simulated failure" } as never);
        }
        const reply = yield* worker.execute(input);
        if (
          input.operation === "run" &&
          reply._tag === "run" &&
          input.text === "# Hello interrupt"
        ) {
          yield* Deferred.succeed(enteredA, undefined);
          yield* Deferred.await(releaseA);
        } else if (
          input.operation === "run" &&
          reply._tag === "run" &&
          input.text === "# Hello survivor"
        ) {
          yield* Deferred.succeed(enteredB, undefined);
          yield* Deferred.await(releaseB);
        }
        return reply;
      }),
    });

    const { prepare } = yield* makeEditorTranslation(
      yield* makeSourceExtensions({ namespace: "external" }),
      executor,
    );

    const fiberInterrupt = yield* prepare(original.json)!(
      "# Hello interrupt",
      Effect.succeed(true),
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(enteredA).pipe(Effect.timeout("8 seconds"));

    const fiberSurvivor = yield* prepare(replacement.json)!(
      "# Hello survivor",
      Effect.succeed(true),
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(enteredB).pipe(Effect.timeout("8 seconds"));

    // A failing sibling returns null without disturbing in-flight survivor.
    expect(yield* prepare(original.json)!("# Hello fail", Effect.succeed(true))).toBeNull();

    // Interrupting fiberInterrupt does not affect fiberSurvivor.
    yield* Fiber.interrupt(fiberInterrupt);
    const exitA = yield* Fiber.await(fiberInterrupt);
    expect(Exit.isFailure(exitA) && Cause.hasInterruptsOnly(exitA.cause)).toBe(true);

    yield* Deferred.succeed(releaseB, undefined);
    expect(yield* Fiber.join(fiberSurvivor)).toBe("# HELLO SURVIVOR");
  }),
);

it.live("returns null cleanly once the parent external host scope is closed", () =>
  Effect.gen(function* () {
    const worker = yield* makeDocumentExecutor();
    const externalScope = yield* Scope.make();
    const externalHost = yield* makeSourceExtensions({ namespace: "external" }).pipe(
      Scope.provide(externalScope),
    );
    const { prepare } = yield* makeEditorTranslation(externalHost, worker);

    expect(yield* prepare()!("# Hello open", Effect.succeed(true))).toBe("你好 open");
    yield* Scope.close(externalScope, Exit.void);
    expect(yield* prepare()!("# Hello closed", Effect.succeed(true))).toBeNull();
  }),
);

it.live("binds an explicit compatible event decoder to the selected counter for one call", () =>
  Effect.gen(function* () {
    const { prepare } = yield* makeEditorTranslation(
      yield* makeSourceExtensions({ namespace: "external" }),
      yield* makeDocumentExecutor(),
    );
    const input = { name: "studio.events", major: 2 };
    const decoder = (id: string, field: string, major = 2) =>
      buildDocumentPackage({
        manifest: {
          apiVersion: 1,
          id,
          version: "1.0.0",
          input: "document",
          provides: { ...input, major },
        },
        permissions: ["selection"],
        title: "Events",
        program: { apiVersion: 1, steps: [{ op: "jsonField", field }] },
        tests: [{ input: JSON.stringify({ [field]: "ok" }), expected: "ok" }],
      });
    const counter = buildDocumentPackage({
      manifest: {
        apiVersion: 1,
        id: "studio.counter",
        version: "1.0.0",
        input,
        provides: { name: "studio.totals", major: 1 },
      },
      permissions: ["selection"],
      title: "Event counts",
      view: "lines",
      program: { apiVersion: 1, steps: [{ op: "countLines" }] },
      tests: [{ input: "ok\nok", expected: "2 × ok" }],
    });
    const data = JSON.stringify({ events: "bug\nok\nbug", alerts: "WARN\nWARN" });
    const count = (upstream?: string, allowed = true, text = data) =>
      prepare(counter, upstream, false)?.(text, Effect.succeed(allowed)) ?? Effect.succeed(null);
    const first = decoder("first.events", "events");
    expect(yield* count()).toBeNull();
    expect(prepare(counter, decoder("old.events", "events", 1), false)).toBeNull();
    expect(yield* count(first, false)).toBeNull();
    expect(yield* count(first)).toBe("2 × bug\n1 × ok");
    expect(yield* count(first, true, '{"events":"a","events":"b"}')).toBeNull();
    expect(yield* count(decoder("next.events", "alerts"))).toBe("2 × WARN");
    expect(yield* count()).toBeNull();
    expect(yield* count(first)).toBe("2 × bug\n1 × ok");
  }),
);

function trackForkDisposal(host: Effect.Success<ReturnType<typeof makeSourceExtensions>>) {
  const forks: { registered: number; disposed: number }[] = [];
  const trackedHost: typeof host = {
    ...host,
    fork: () =>
      host.fork().pipe(
        Effect.map((child) => {
          const stats = { registered: 0, disposed: 0 };
          forks.push(stats);
          return {
            ...child,
            register(source, initial) {
              return child.register(
                {
                  ...source,
                  activate(config, ctx) {
                    stats.registered += 1;
                    ctx.onDispose(() => {
                      stats.disposed += 1;
                    });
                    return source.activate(config, ctx);
                  },
                },
                initial,
              );
            },
          };
        }),
      ),
  };
  return { trackedHost, forks };
}

it.live(
  "disposes forked child Cordis roots after normal, interrupted, and failed translation requests",
  () =>
    Effect.gen(function* () {
      const host = yield* makeSourceExtensions({ namespace: "external" });
      const { trackedHost, forks } = trackForkDisposal(host);
      const entered = yield* Deferred.make<void>();
      const hold = yield* Deferred.make<void>();
      const executor = yield* makeDocumentExecutor({
        maxConcurrency: 2,
        runWorker: Effect.fn("EditorTranslationDisposalFixture.runWorker")(function* (input) {
          if (input.operation === "run" && input.text === "# Hello hold") {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(hold);
          }
          if (input.operation === "run" && input.text === "# Hello boom") {
            return yield* Effect.fail({ reason: "worker_failed" });
          }
          return yield* runDocumentWorker(input);
        }),
      });
      const { prepare } = yield* makeEditorTranslation(trackedHost, executor);

      // 1. Normal completion must dispose every service on its forked child root.
      expect(yield* prepare(original.json)!("# Hello ok", Effect.succeed(true))).toBe("# hello ok");
      expect(forks).toHaveLength(1);
      expect(forks[0]!.registered).toBeGreaterThan(0);
      expect(forks[0]!.disposed).toBe(forks[0]!.registered);

      // 2. Interruption while in-flight must still dispose the forked child root.
      const heldFiber = yield* prepare(original.json)!("# Hello hold", Effect.succeed(true)).pipe(
        Effect.forkScoped,
      );
      yield* Deferred.await(entered).pipe(Effect.timeout("8 seconds"));
      yield* Fiber.interrupt(heldFiber);
      const interruptedExit = yield* Fiber.await(heldFiber);
      expect(
        Exit.isFailure(interruptedExit) && Cause.hasInterruptsOnly(interruptedExit.cause),
      ).toBe(true);
      expect(forks).toHaveLength(2);
      expect(forks[1]!.registered).toBeGreaterThan(0);
      expect(forks[1]!.disposed).toBe(forks[1]!.registered);

      // 3. Worker failure must also dispose the forked child root.
      expect(yield* prepare(original.json)!("# Hello boom", Effect.succeed(true))).toBeNull();
      expect(forks).toHaveLength(3);
      expect(forks[2]!.registered).toBeGreaterThan(0);
      expect(forks[2]!.disposed).toBe(forks[2]!.registered);
    }),
);

it.live(
  "executes concurrent external packages through production DocumentExecutor with bounded concurrency and explicit busy",
  () =>
    Effect.gen(function* () {
      // 1. Real un-mocked production DocumentExecutor runs multiple concurrent external workers.
      const realExecutor = yield* makeDocumentExecutor();
      const realTranslation = yield* makeEditorTranslation(
        yield* makeSourceExtensions({ namespace: "external" }),
        realExecutor,
      );
      const concurrentResults = yield* Effect.all(
        [
          realTranslation.prepare(original.json)!("# Hello one", Effect.succeed(true)),
          realTranslation.prepare(replacement.json)!("# Hello two", Effect.succeed(true)),
          realTranslation.prepare(original.json)!("# Hello three", Effect.succeed(true)),
        ],
        { concurrency: "unbounded" },
      );
      expect(concurrentResults).toEqual(["# hello one", "# HELLO TWO", "# hello three"]);

      // 2. Bounded concurrency inside makeDocumentExecutor: 2 permits overlap; 3rd returns explicit busy.
      const entered1 = yield* Deferred.make<void>();
      const entered2 = yield* Deferred.make<void>();
      const release1 = yield* Deferred.make<void>();
      const release2 = yield* Deferred.make<void>();
      const boundedExecutor = yield* makeDocumentExecutor({
        maxConcurrency: 2,
        runWorker: Effect.fn("DocumentExecutorBoundedFixture.runWorker")(function* (input) {
          if (input.operation === "run" && input.text === "# Hello slot1") {
            yield* Deferred.succeed(entered1, undefined);
            yield* Deferred.await(release1);
          } else if (input.operation === "run" && input.text === "# Hello slot2") {
            yield* Deferred.succeed(entered2, undefined);
            yield* Deferred.await(release2);
          }
          return yield* runDocumentWorker(input);
        }),
      });
      const host = yield* makeSourceExtensions({ namespace: "external" });
      const { trackedHost, forks } = trackForkDisposal(host);
      const { prepare } = yield* makeEditorTranslation(trackedHost, boundedExecutor);

      const fiber1 = yield* prepare(original.json)!("# Hello slot1", Effect.succeed(true)).pipe(
        Effect.forkScoped,
      );
      yield* Deferred.await(entered1).pipe(Effect.timeout("8 seconds"));

      // Second concurrent request enters DocumentExecutor simultaneously (would be busy under Semaphore(1)).
      const fiber2 = yield* prepare(replacement.json)!("# Hello slot2", Effect.succeed(true)).pipe(
        Effect.forkScoped,
      );
      yield* Deferred.await(entered2).pipe(Effect.timeout("8 seconds"));

      // Third concurrent request exceeds maxConcurrency=2 and must fail explicitly with busy, not null.
      const busyError = yield* Effect.flip(
        prepare(original.json)!("# Hello slot3", Effect.succeed(true)),
      );
      expect(busyError).toBeInstanceOf(EditorTranslationBusyError);
      expect(busyError._tag).toBe("EditorTranslationBusyError");
      expect(busyError.reason).toBe("busy");

      // Busy request's forked child root must still be disposed.
      expect(forks[2]!.registered).toBeGreaterThan(0);
      expect(forks[2]!.disposed).toBe(forks[2]!.registered);

      // Direct executor call while saturated also explicitly reports { reason: "busy" }.
      const directBusy = yield* Effect.flip(
        boundedExecutor.execute({ operation: "run", json: original.json, text: "# Hello direct" }),
      );
      expect(directBusy).toEqual({ reason: "busy" });

      // Release in-flight slots; both succeed and subsequent requests work again.
      yield* Deferred.succeed(release1, undefined);
      yield* Deferred.succeed(release2, undefined);
      expect(yield* Fiber.join(fiber1)).toBe("# hello slot1");
      expect(yield* Fiber.join(fiber2)).toBe("# HELLO SLOT2");
      expect(yield* prepare(original.json)!("# Hello after", Effect.succeed(true))).toBe(
        "# hello after",
      );
    }),
);
