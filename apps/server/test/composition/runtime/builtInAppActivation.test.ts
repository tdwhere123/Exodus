import { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  BuiltInAppRegistry,
  makeBuiltInAppRegistry,
  wrapLazyAppLayer,
  type BuiltInAppDescriptor,
} from "../../../src/composition/runtime/builtInApps/BuiltInAppRegistry.ts";
import { builtInAppDescriptors } from "../../../src/composition/runtime/builtInApps/descriptors.ts";
import {
  layerLazyTerminalManager,
  TerminalManagerTag,
} from "../../../src/composition/runtime/builtInApps/lazyFacades.ts";
import {
  GitManagerTag,
  layerLazySourceControl,
  PullRequestServiceTag,
  VcsStatusBroadcasterTag,
} from "../../../src/composition/runtime/builtInApps/sourceControlFacades.ts";

class DummyAppService extends Context.Service<
  DummyAppService,
  { readonly id: number; readonly ping: Effect.Effect<string> }
>()("@exodus/server/test/composition/runtime/builtInAppActivation.test/DummyAppService") {}

class ExtraHostDep extends Context.Service<ExtraHostDep, { readonly tag: string }>()(
  "@exodus/server/test/composition/runtime/builtInAppActivation.test/ExtraHostDep",
) {}

class TransientAppInitError extends Schema.TaggedError<
  TransientAppInitError,
  { readonly brand: unique symbol }
>()("TransientAppInitError", { reason: Schema.String }) {}

describe("BuiltInAppRegistry lazy activation & idle TTL", () => {
  it.effect(
    "performs zero activations on cold boot and deduplicates concurrent cold acquisitions",
    () =>
      Effect.gen(function* () {
        let builds = 0;
        const gate = yield* Deferred.make<void>();
        const descriptor: BuiltInAppDescriptor<"preview"> = {
          id: "preview",
          idleTtl: Duration.minutes(5),
          lazyLayer: wrapLazyAppLayer(async () =>
            Layer.effect(
              DummyAppService,
              Effect.gen(function* () {
                yield* Deferred.await(gate);
                builds += 1;
                return DummyAppService.of({ id: builds, ping: Effect.succeed(`ok-${builds}`) });
              }),
            ),
          ),
        };

        const registry = yield* makeBuiltInAppRegistry([descriptor]);
        expect(builds).toBe(0);
        expect(yield* registry.isActive("preview")).toBe(false);
        expect((yield* registry.stats("preview")).activations).toBe(0);

        const first = yield* registry
          .withService("preview", DummyAppService, (svc) => svc.ping)
          .pipe(Effect.forkChild);
        const second = yield* registry
          .withService("preview", DummyAppService, (svc) => svc.ping)
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, undefined);

        expect(yield* Fiber.join(first)).toBe("ok-1");
        expect(yield* Fiber.join(second)).toBe("ok-1");
        expect(builds).toBe(1);
        expect((yield* registry.stats("preview")).activations).toBe(1);
        expect(yield* registry.isActive("preview")).toBe(true);
      }),
  );

  it.effect(
    "holds leases across idleTtl, runs finalizers upon TTL expiry after release, and re-activates cleanly",
    () =>
      Effect.gen(function* () {
        let builds = 0;
        let finalized = 0;
        const descriptor: BuiltInAppDescriptor<"device"> = {
          id: "device",
          idleTtl: Duration.minutes(2),
          lazyLayer: wrapLazyAppLayer(async () =>
            Layer.effect(
              DummyAppService,
              Effect.gen(function* () {
                const extra = yield* ExtraHostDep;
                builds += 1;
                const instanceId = builds;
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    finalized += 1;
                  }),
                );
                return DummyAppService.of({
                  id: instanceId,
                  ping: Effect.succeed(`${extra.tag}-${instanceId}`),
                });
              }),
            ),
          ),
        };

        const registry = yield* makeBuiltInAppRegistry([descriptor]);
        yield* registry.provideHostContext(Context.make(ExtraHostDep, { tag: "host" }));

        const lease = Scope.makeUnsafe();
        const ctx = yield* registry
          .acquire("device")
          .pipe(Effect.provideService(Scope.Scope, lease));
        expect(Context.getUnsafe(ctx, DummyAppService).id).toBe(1);

        // Advancing well past idleTtl must NOT reclaim while an active lease is open.
        yield* TestClock.adjust("10 minutes");
        yield* Effect.yieldNow;
        expect(finalized).toBe(0);
        expect(yield* registry.isActive("device")).toBe(true);

        // Closing the lease starts the idleTtl countdown cleanly.
        yield* Scope.close(lease, Exit.void);
        yield* TestClock.adjust("1 minute");
        yield* Effect.yieldNow;
        expect(finalized).toBe(0);
        expect(yield* registry.isActive("device")).toBe(true);

        // Past idleTtl, scoped finalizers run and memory is reclaimed.
        yield* TestClock.adjust("2 minutes");
        yield* Effect.yieldNow;
        expect(finalized).toBe(1);
        expect(yield* registry.isActive("device")).toBe(false);

        // Subsequent access seamlessly re-activates a fresh instance.
        const result = yield* registry.withService("device", DummyAppService, (svc) => svc.ping);
        expect(result).toBe("host-2");
        expect(builds).toBe(2);
        expect((yield* registry.stats("device")).activations).toBe(2);
        expect(yield* registry.isActive("device")).toBe(true);
      }),
  );

  it.effect("does not cache activation failures and recovers cleanly on retry", () =>
    Effect.gen(function* () {
      let attempt = 0;
      const descriptor: BuiltInAppDescriptor<"speech"> = {
        id: "speech",
        idleTtl: Duration.minutes(5),
        lazyLayer: wrapLazyAppLayer(async () => {
          attempt += 1;
          if (attempt === 1) {
            throw new Error("transient dynamic import error");
          }
          if (attempt === 2) {
            return Layer.effect(
              DummyAppService,
              Effect.fail(new TransientAppInitError({ reason: "transient layer init error" })),
            );
          }
          return Layer.succeed(DummyAppService, {
            id: attempt,
            ping: Effect.succeed(`recovered-${attempt}`),
          });
        }),
      };

      const registry = yield* makeBuiltInAppRegistry([descriptor]);

      const firstExit = yield* Effect.exit(Effect.scoped(registry.acquire("speech")));
      expect(firstExit._tag).toBe("Failure");
      expect(yield* registry.isActive("speech")).toBe(false);

      const secondExit = yield* Effect.exit(Effect.scoped(registry.acquire("speech")));
      expect(secondExit._tag).toBe("Failure");
      expect(yield* registry.isActive("speech")).toBe(false);
      expect((yield* registry.stats("speech")).failures).toBe(2);

      const recovered = yield* registry.withService("speech", DummyAppService, (svc) => svc.ping);
      expect(recovered).toBe("recovered-3");
      expect(yield* registry.isActive("speech")).toBe(true);
      expect((yield* registry.stats("speech")).activations).toBe(3);
    }),
  );

  it.effect(
    "keeps lazy facades and passive startup subscriptions dormant on cold boot, relays live events when active, and reclaims after idleTtl",
    () =>
      Effect.gen(function* () {
        let terminalBuilds = 0;
        let terminalFinalized = 0;
        let vcsBuilds = 0;
        let vcsFinalized = 0;

        const receivedMetadata: Array<unknown> = [];
        const receivedBranchChanges: Array<unknown> = [];
        const receivedPrStates: Array<unknown> = [];
        const receivedPrMerges: Array<unknown> = [];

        type TerminalShape = Context.Service.Shape<typeof TerminalManagerTag>;
        type MetadataListener = Parameters<TerminalShape["subscribeMetadata"]>[0];
        type MetadataEvent = Parameters<MetadataListener>[0];
        type VcsShape = Context.Service.Shape<typeof VcsStatusBroadcasterTag>;
        type PrShape = Context.Service.Shape<typeof PullRequestServiceTag>;

        const terminalDescriptor: BuiltInAppDescriptor<"terminal"> = {
          id: "terminal",
          idleTtl: Duration.minutes(2),
          lazyLayer: wrapLazyAppLayer(async () =>
            Layer.unwrap(
              Effect.gen(function* () {
                terminalBuilds += 1;
                const listeners = new Set<MetadataListener>();
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    terminalFinalized += 1;
                  }),
                );
                return Layer.mock(TerminalManagerTag)({
                  hasActiveSubprocess: () => Effect.succeed(true),
                  closeIdle: () => Effect.void,
                  closeOnSettle: () => Effect.void,
                  close: () => Effect.void,
                  subscribeMetadata: (listener) =>
                    Effect.sync(() => {
                      listeners.add(listener);
                      return () => {
                        listeners.delete(listener);
                      };
                    }),
                  open: (input) =>
                    Effect.gen(function* () {
                      const event: MetadataEvent = {
                        type: "started",
                        threadId: input.threadId,
                        terminalId: input.terminalId,
                        pid: 123,
                      } as unknown as MetadataEvent;
                      for (const listener of listeners) {
                        yield* listener(event);
                      }
                      return {
                        threadId: input.threadId,
                        terminalId: input.terminalId,
                      } as unknown as Effect.Success<ReturnType<TerminalShape["open"]>>;
                    }),
                });
              }),
            ),
          ),
        };

        const sourceControlDescriptor: BuiltInAppDescriptor<"source-control"> = {
          id: "source-control",
          idleTtl: Duration.minutes(2),
          lazyLayer: wrapLazyAppLayer(async () =>
            Layer.unwrap(
              Effect.gen(function* () {
                vcsBuilds += 1;
                const branchPub = yield* PubSub.unbounded<{
                  readonly cwd: string;
                  readonly refName: string | null;
                }>();
                const statesPub = yield* PubSub.unbounded<Parameters<PrShape["reportState"]>[0]>();
                const mergesPub = yield* PubSub.unbounded<Parameters<PrShape["reportState"]>[0]>();
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    vcsFinalized += 1;
                  }),
                );
                return Layer.mergeAll(
                  Layer.mock(VcsStatusBroadcasterTag)({
                    streamBranchChanges: Stream.fromPubSub(branchPub),
                    getStatus: (input) =>
                      PubSub.publish(branchPub, { cwd: input.cwd, refName: "feature/lazy" }).pipe(
                        Effect.as({ branch: "feature/lazy" } as unknown as Effect.Success<
                          ReturnType<VcsShape["getStatus"]>
                        >),
                      ),
                  }),
                  Layer.mock(PullRequestServiceTag)({
                    subscribeStateChanges: Effect.succeed(
                      Stream.fromPubSub(statesPub) as unknown as Effect.Success<
                        PrShape["subscribeStateChanges"]
                      >,
                    ),
                    subscribeMerges: Effect.succeed(
                      Stream.fromPubSub(mergesPub) as unknown as Effect.Success<
                        PrShape["subscribeMerges"]
                      >,
                    ),
                    subscribeRefreshes: Stream.empty,
                    subscribeLinkedThreadRefreshes: Stream.empty,
                    notifyLinkedThreadsChanged: Effect.void,
                    reportState: (input) =>
                      PubSub.publish(statesPub, input).pipe(
                        Effect.andThen(PubSub.publish(mergesPub, input)),
                        Effect.asVoid,
                      ),
                  }),
                  Layer.mock(GitManagerTag)({
                    subscribePullRequestStateChanges: Effect.succeed(Stream.empty),
                  }),
                );
              }),
            ),
          ),
        };

        const registry = yield* makeBuiltInAppRegistry([
          terminalDescriptor,
          sourceControlDescriptor,
        ]);

        const envLayer = Layer.mergeAll(layerLazyTerminalManager, layerLazySourceControl).pipe(
          Layer.provideMerge(Layer.succeed(BuiltInAppRegistry, registry)),
        );

        yield* Effect.gen(function* () {
          const terminals = yield* TerminalManagerTag;
          const broadcaster = yield* VcsStatusBroadcasterTag;
          const pullRequests = yield* PullRequestServiceTag;
          const git = yield* GitManagerTag;

          // Wire startup passive reactors + dormant no-ops.
          const stopMetadata = yield* terminals.subscribeMetadata((ev) =>
            Effect.sync(() => {
              receivedMetadata.push(ev);
            }),
          );
          yield* broadcaster.streamBranchChanges.pipe(
            Stream.runForEach((ev) => Effect.sync(() => void receivedBranchChanges.push(ev))),
            Effect.forkScoped,
          );
          const stateChanges = yield* pullRequests.subscribeStateChanges;
          yield* stateChanges.pipe(
            Stream.runForEach((ev) => Effect.sync(() => void receivedPrStates.push(ev))),
            Effect.forkScoped,
          );
          const merges = yield* pullRequests.subscribeMerges;
          yield* merges.pipe(
            Stream.runForEach((ev) => Effect.sync(() => void receivedPrMerges.push(ev))),
            Effect.forkScoped,
          );
          const _gitStates = yield* git.subscribePullRequestStateChanges;

          expect(yield* terminals.hasActiveSubprocess({ threadId: ThreadId.make("t1") })).toBe(
            false,
          );
          yield* terminals.closeIdle({ threadId: ThreadId.make("t1") });
          yield* pullRequests.notifyLinkedThreadsChanged;

          // Passive reactors and dormant maintenance MUST NOT trigger activation.
          yield* TestClock.adjust("10 minutes");
          yield* Effect.yieldNow;
          expect(receivedMetadata).toEqual([{ type: "snapshot", terminals: [] }]);
          expect(terminalBuilds).toBe(0);
          expect(vcsBuilds).toBe(0);
          expect(yield* registry.isActive("terminal")).toBe(false);
          expect(yield* registry.isActive("source-control")).toBe(false);

          // Real user demand activates lazily and relays events to already-attached reactors.
          yield* terminals.open({
            threadId: ThreadId.make("t1"),
            terminalId: "term-1",
            cwd: "/repo",
          });
          yield* broadcaster.getStatus({ cwd: "/repo" });
          yield* pullRequests.reportState({
            reference: {
              projectId: ProjectId.make("p1"),
              repository: "owner/repo",
              number: 1,
            },
            state: "open",
          } as unknown as Parameters<PrShape["reportState"]>[0]);
          yield* Effect.yieldNow;

          expect(terminalBuilds).toBe(1);
          expect(vcsBuilds).toBe(1);
          expect(receivedMetadata).toHaveLength(2);
          expect(receivedBranchChanges).toEqual([{ cwd: "/repo", refName: "feature/lazy" }]);
          expect(receivedPrStates).toHaveLength(1);
          expect(receivedPrMerges).toHaveLength(1);

          // Passive reactors MUST NOT pin apps open forever once demand calls complete.
          yield* TestClock.adjust("3 minutes");
          yield* Effect.yieldNow;
          expect(terminalFinalized).toBe(1);
          expect(vcsFinalized).toBe(1);
          expect(yield* registry.isActive("terminal")).toBe(false);
          expect(yield* registry.isActive("source-control")).toBe(false);

          stopMetadata();
        }).pipe(Effect.scoped, Effect.provide(envLayer));
      }),
  );

  it.effect(
    "orders cold terminal metadata before a concurrently activated manager, without pinning it",
    () =>
      Effect.gen(function* () {
        const coldStarted = yield* Deferred.make<void>();
        const finishCold = yield* Deferred.make<void>();
        const activating = yield* Deferred.make<void>();
        let subscribers = 0;
        const snapshot = { type: "snapshot", managerId: "manager", terminals: [] } as const;
        const registry = yield* makeBuiltInAppRegistry([
          {
            id: "terminal",
            idleTtl: Duration.minutes(2),
            lazyLayer: wrapLazyAppLayer(async () =>
              Layer.mock(TerminalManagerTag)({
                subscribeMetadata: (listener) =>
                  Effect.gen(function* () {
                    subscribers += 1;
                    yield* listener(snapshot);
                    return () => {
                      subscribers -= 1;
                    };
                  }),
              }),
            ),
          },
        ]);
        yield* registry.observeLifecycle("terminal", {
          onActivate: () => Deferred.succeed(activating, undefined).pipe(Effect.asVoid),
          onDeactivate: () => Effect.void,
        });
        yield* Effect.gen(function* () {
          const terminal = yield* TerminalManagerTag;
          const received: unknown[] = [];
          const stopPending = yield* terminal
            .subscribeMetadata((event) =>
              Effect.gen(function* () {
                if (event.type === "snapshot" && event.managerId === undefined) {
                  yield* Deferred.succeed(coldStarted, undefined);
                  yield* Deferred.await(finishCold);
                }
                received.push(event);
              }),
            )
            .pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          yield* TestClock.adjust("1 second");
          expect(yield* Deferred.isDone(coldStarted)).toBe(true);
          expect((yield* registry.stats("terminal")).activations).toBe(0);

          const demand = yield* registry
            .withService("terminal", TerminalManagerTag, () => Effect.void)
            .pipe(Effect.forkScoped);
          yield* Deferred.await(activating);
          expect(received).toEqual([]);
          expect(subscribers).toBe(0);
          yield* Deferred.succeed(finishCold, undefined);
          const stop = yield* Fiber.join(stopPending);
          yield* Fiber.join(demand);
          expect(received).toEqual([{ type: "snapshot", terminals: [] }, snapshot]);

          // A new metadata stream on an active manager (including reconnect) gets only the real frame.
          const reconnect: unknown[] = [];
          const stopReconnect = yield* terminal.subscribeMetadata((event) =>
            Effect.sync(() => {
              reconnect.push(event);
            }),
          );
          expect(reconnect).toEqual([snapshot]);
          expect(subscribers).toBe(2);
          stopReconnect();
          expect(subscribers).toBe(1);
          yield* TestClock.adjust("3 minutes");
          expect(yield* registry.isActive("terminal")).toBe(false);
          expect(subscribers).toBe(0);
          stop();

          // If the first listener is interrupted, the registered observer must not survive activation.
          const interrupted = yield* Deferred.make<void>();
          const pending = yield* terminal
            .subscribeMetadata((event) =>
              event.type === "snapshot" && event.managerId === undefined
                ? Deferred.succeed(interrupted, undefined).pipe(Effect.andThen(Effect.never))
                : Effect.die("cancelled metadata observer was called"),
            )
            .pipe(Effect.forkScoped);
          yield* Deferred.await(interrupted);
          yield* Fiber.interrupt(pending);
          yield* registry.withService("terminal", TerminalManagerTag, () => Effect.void);
          expect(subscribers).toBe(0);
        }).pipe(
          Effect.scoped,
          Effect.provide(layerLazyTerminalManager),
          Effect.provideService(BuiltInAppRegistry, registry),
        );
      }),
  );

  it.effect("drops an observer if its initial active callback defects", () =>
    Effect.gen(function* () {
      const registry = yield* makeBuiltInAppRegistry([
        {
          id: "preview",
          idleTtl: Duration.minutes(5),
          lazyLayer: wrapLazyAppLayer(async () => Layer.empty),
        },
      ]);
      const acquire = registry.acquire("preview").pipe(Effect.scoped);
      yield* acquire;
      let calls = 0;
      const failure = yield* registry
        .observeLifecycle("preview", {
          onActivate: () =>
            Effect.sync(() => {
              calls += 1;
            }).pipe(Effect.andThen(Effect.die("initial observer callback fault"))),
          onDeactivate: () => Effect.void,
        })
        .pipe(Effect.scoped, Effect.exit);
      expect(Exit.isFailure(failure)).toBe(true);
      expect(calls).toBe(1);
      yield* registry.invalidate("preview");
      // Reacquire a different activation; the aborted callback must not run again.
      yield* acquire;
      expect((yield* registry.stats("preview")).activations).toBe(2);
      expect(calls).toBe(1);
    }),
  );

  it.effect(
    "does not publish dormant terminal metadata while replacement manager is available",
    () =>
      Effect.gen(function* () {
        const oldClosing = yield* Deferred.make<void>();
        const finishOld = yield* Deferred.make<void>();
        let builds = 0;
        const registry = yield* makeBuiltInAppRegistry([
          {
            id: "terminal",
            idleTtl: Duration.minutes(10),
            lazyLayer: wrapLazyAppLayer(async () =>
              Layer.unwrap(
                Effect.gen(function* () {
                  const managerId = "generation-" + ++builds;
                  if (builds === 1) {
                    yield* Effect.addFinalizer(() =>
                      Deferred.succeed(oldClosing, undefined).pipe(
                        Effect.andThen(Deferred.await(finishOld)),
                      ),
                    );
                  }
                  return Layer.mock(TerminalManagerTag)({
                    subscribeMetadata: (listener) =>
                      listener({ type: "snapshot", terminals: [], managerId }).pipe(
                        Effect.as(() => {}),
                      ),
                  });
                }),
              ),
            ),
          },
        ]);
        const demand = registry.withService("terminal", TerminalManagerTag, () => Effect.void);
        yield* demand;
        const closing = yield* registry.invalidate("terminal").pipe(Effect.forkScoped);
        yield* Deferred.await(oldClosing);
        yield* registry.acquireService("terminal", TerminalManagerTag);
        expect(builds).toBe(2);
        yield* Deferred.succeed(finishOld, undefined);
        yield* Fiber.join(closing);

        yield* Effect.gen(function* () {
          const terminal = yield* TerminalManagerTag;
          const received: unknown[] = [];
          const stop = yield* terminal.subscribeMetadata((event) =>
            Effect.sync(() => {
              received.push(event);
            }),
          );
          expect(received).toEqual([
            { type: "snapshot", terminals: [], managerId: "generation-2" },
          ]);
          expect(yield* registry.isActive("terminal")).toBe(true);
          stop();
        }).pipe(
          Effect.provide(layerLazyTerminalManager),
          Effect.provideService(BuiltInAppRegistry, registry),
        );
      }),
  );

  it("declares static compile-time descriptors for all 8 built-in apps", () => {
    const ids = builtInAppDescriptors.map((descriptor) => descriptor.id).toSorted();
    expect(ids).toEqual([
      "device",
      "documents",
      "preview",
      "source-control",
      "speech",
      "terminal",
      "workflow",
      "workspace-files",
    ]);
    for (const descriptor of builtInAppDescriptors) {
      expect(Duration.toMillis(descriptor.idleTtl)).toBeGreaterThan(0);
      expect(typeof descriptor.lazyLayer).toBe("function");
    }
  });
});
