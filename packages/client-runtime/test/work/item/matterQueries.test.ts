import { describe, expect, it } from "@effect/vitest";
import { ObservationSubscription } from "@exodus/contracts/observation";
import {
  BotId,
  EnvironmentId,
  Revision,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  type MatterQuery,
  type MatterQueryResult,
  WorkAttemptProjection,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";

import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "../../../src/host/connection/model/model.ts";
import { EnvironmentRegistry } from "../../../src/host/connection/supervisor/registry.ts";
import { EnvironmentSupervisor } from "../../../src/host/connection/supervisor/supervisor.ts";
import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "../../../src/observation/truth/state.ts";
import { emptyDomainProjectionState } from "../../../src/protocol/projection/projectionReducer.ts";
import { createExodusEnvironmentStreams } from "../../../src/protocol/projection/subscriptions.ts";
import type { RpcSession } from "../../../src/transport/rpc/session.ts";
import { createMatterQueries } from "../../../src/work/item/matterQueries.ts";
import { cursor, timestamp } from "../../protocol/projection/projectionStream.testkit.ts";

vi.mock("../../../src/access/session/session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ verifiedSessionAtom: () => subject }),
}));
const subject = Atom.make({ authenticated: true, localSubjectId: "owner" });
const environmentId = EnvironmentId.make("matter-environment");
const source = { sourceId: SourceId.make("news"), revision: Revision.make(1) };
const decodeAttempt = Schema.decodeUnknownEffect(WorkAttemptProjection);
const decodeSubscription = Schema.decodeEffect(ObservationSubscription);
const feed = Schema.decodeSync(ObservationSubscription)({
  subscriptionId: "feed",
  sourceKind: "external.news",
  targetKey: "news",
  credentialScopeKey: "public",
  filterDigest: "all",
  ownerKind: "user_private",
  ownerId: "user",
  projectId: null,
  exclusiveBotId: null,
  schedule: null,
  nextDueAt: null,
  status: "active",
  version: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
});
const initial: ObservationProjectionState = {
  ...emptyObservationProjectionState,
  cursor: cursor(1),
  subscriptions: { feed },
};

const makeHarness = Effect.fn("MatterQueries.makeHarness")(function* (
  answer: (input: MatterQuery) => Effect.Effect<MatterQueryResult>,
) {
  const supervisor = {
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected",
    }),
    session: yield* SubscriptionRef.make(Option.some({} as RpcSession)),
  } as EnvironmentSupervisor["Service"];
  const environments = {
    run: (_, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
    followStream: (_, stream) => Stream.provideService(stream, EnvironmentSupervisor, supervisor),
  } as EnvironmentRegistry["Service"];
  const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, environments));
  const streams = createExodusEnvironmentStreams(runtime);
  const observation = Atom.make(AsyncResult.success(initial));
  const domain = Atom.make(AsyncResult.success(emptyDomainProjectionState));
  const calls: MatterQuery[] = [];
  const queries = createMatterQueries(runtime, {
    ...streams,
    domainProjection: () => domain,
    observationProjection: () => observation,
    matterQuery: {
      ...streams.matterQuery,
      run: (_, { input }) => {
        calls.push(input);
        return answer(input);
      },
    },
  });
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  const mount = (input: MatterQuery) => {
    const atom = queries.read({ environmentId, input: { environmentId, input } });
    const unmount = registry.mount(atom);
    return {
      unmount,
      current: () => registry.get(atom),
      read: AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }),
    };
  };
  return { registry, observation, domain, calls, mount, session: supervisor.session };
});

describe("matter evidence queries", () => {
  it.effect("refreshes only owner detail and active reverse lookups on Feed changes", () =>
    Effect.gen(function* () {
      const { registry, observation, domain, calls, mount } = yield* makeHarness(() =>
        Effect.succeed({ kind: "unavailable" }),
      );
      const owner = mount({ action: "open", matterId: "a" });
      const bot = mount({ action: "open", matterId: "a", botId: BotId.make("bot") });
      const list = mount({ action: "list", history: false });
      yield* owner.read;
      yield* bot.read;
      yield* list.read;
      expect(calls).toHaveLength(3);
      const reverse = mount({ action: "evidenceMatters", source });
      yield* reverse.read;
      yield* Effect.yieldNow;
      calls.length = 0;

      registry.set(
        domain,
        AsyncResult.success({ ...emptyDomainProjectionState, cursor: cursor(2) }),
      );
      registry.set(
        observation,
        AsyncResult.success({
          ...initial,
          cursor: cursor(3),
          subscriptions: {
            feed: { ...feed, updatedAt: "2025-03-04T00:01:00.000Z" },
            other: yield* decodeSubscription({
              ...feed,
              subscriptionId: "other",
              sourceKind: "webhook",
            }),
          },
        }),
      );
      yield* Effect.yieldNow;
      expect(calls).toEqual([]);

      registry.set(observation, AsyncResult.success({ ...initial, subscriptions: {} }));
      yield* owner.read;
      yield* reverse.read;
      expect(calls).toHaveLength(2);
      expect(calls).toContainEqual({ action: "open", matterId: "a" });
      expect(calls).toContainEqual({ action: "evidenceMatters", source });

      yield* Effect.yieldNow;
      reverse.unmount();
      calls.length = 0;
      registry.set(observation, AsyncResult.success(initial));
      yield* owner.read;
      expect(calls).toEqual([{ action: "open", matterId: "a" }]);

      calls.length = 0;
      registry.set(observation, AsyncResult.success({ ...initial, cursor: cursor(1, "new") }));
      yield* owner.read;
      expect(calls).toEqual([{ action: "open", matterId: "a" }]);
    }),
  );

  it.effect("keeps owner detail visible while another matter refreshes", () =>
    Effect.gen(function* () {
      const release = yield* Latch.make();
      const detail = {
        kind: "open",
        card: {
          matterId: "a",
          title: "Draft",
          version: 1,
          updatedAt: timestamp,
          status: "active",
          questions: [],
          outputs: [],
        },
        text: { title: "Draft", goal: "", decisions: "", progress: "", next: "", questions: [] },
        sources: [],
        evidence: [],
        discussions: [],
        shares: [],
      } as const;
      let first = true;
      const { registry, domain, mount } = yield* makeHarness(() => {
        if (!first) return release.await.pipe(Effect.as(detail));
        first = false;
        return Effect.succeed(detail);
      });
      const owner = mount({ action: "open", matterId: "a" });
      expect(yield* owner.read).toEqual(detail);
      registry.set(
        domain,
        AsyncResult.success({ ...emptyDomainProjectionState, mattersRevision: 2 }),
      );
      expect(owner.current()).toMatchObject({ _tag: "Success", waiting: true, value: detail });
      release.openUnsafe();
      expect(yield* owner.read).toEqual(detail);
    }),
  );

  it.effect("hides cached titles immediately and discards a late answer after revocation", () =>
    Effect.gen(function* () {
      const started = yield* Latch.make();
      const stale = Promise.withResolvers<MatterQueryResult>();
      const revoked = yield* Latch.make();
      const visible = {
        kind: "evidenceMatters",
        items: [{ matterId: "a", title: "private", version: 1 }],
      } as const;
      let request = 0;
      const { registry, observation, mount } = yield* makeHarness(() => {
        request++;
        if (request === 1) return Effect.succeed(visible);
        if (request === 2) {
          started.openUnsafe();
          return Effect.promise(() => stale.promise);
        }
        return revoked.await.pipe(Effect.as({ kind: "unavailable" } as const));
      });
      const reverse = mount({ action: "evidenceMatters", source });
      expect(yield* reverse.read).toEqual(visible);
      const change = (subscription: ObservationSubscription) =>
        registry.set(
          observation,
          AsyncResult.success({
            ...initial,
            subscriptions: { feed: subscription },
          }),
        );
      change(yield* decodeSubscription({ ...feed, version: 2 }));
      yield* started.await;
      expect(reverse.current()._tag).toBe("Initial");
      change(yield* decodeSubscription({ ...feed, status: "revoked", version: 3 }));
      expect(reverse.current()._tag).toBe("Initial");
      revoked.openUnsafe();
      expect(yield* reverse.read).toEqual({ kind: "unavailable" });
      stale.resolve(visible);
      yield* Effect.promise(() => stale.promise);
      expect(yield* reverse.read).toEqual({ kind: "unavailable" });
    }),
  );
});

describe("pending matter results", () => {
  it.effect(
    "refreshes owner controls and exact results once on durable Work revisions, not ordinary cursor changes",
    () =>
      Effect.gen(function* () {
        const { registry, observation, domain, calls, mount } = yield* makeHarness(() =>
          Effect.succeed({ kind: "workResults", items: [] }),
        );
        const input = { action: "workResults", matterId: "a" } as const;
        const results = mount(input);
        const owner = mount({ action: "open", matterId: "a" });
        const bot = mount({ action: "open", matterId: "a", botId: BotId.make("bot") });
        const list = mount({ action: "list", history: false });
        yield* owner.read;
        yield* bot.read;
        yield* list.read;
        yield* results.read;
        calls.length = 0;
        registry.set(
          domain,
          AsyncResult.success({ ...emptyDomainProjectionState, cursor: cursor(2) }),
        );
        yield* Effect.yieldNow;
        expect(calls).toEqual([]);
        const attempt = yield* decodeAttempt({
          attemptId: "attempt",
          workItemId: "work",
          attemptOrdinal: 1,
          bindingId: "binding",
          childThreadId: "thread",
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          runId: null,
          executionSnapshotId: null,
          phase: "result_committed",
          terminalOutcome: "failed",
          result: null,
          failureReason: null,
          isArchivedLateResult: false,
          version: 2,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        registry.set(
          domain,
          AsyncResult.success({
            ...emptyDomainProjectionState,
            workAttempts: { attempt },
            workRevision: 3,
          }),
        );
        yield* results.read;
        yield* owner.read;
        expect(calls).toHaveLength(2);
        expect(calls).toContainEqual(input);
        expect(calls).toContainEqual({ action: "open", matterId: "a" });
        calls.length = 0;
        const previous = AsyncResult.getOrElse(
          registry.get(domain),
          () => emptyDomainProjectionState,
        );
        registry.set(domain, AsyncResult.success({ ...previous, workItems: {}, workRevision: 4 }));
        yield* owner.read;
        yield* results.read;
        expect(calls).toHaveLength(2);
        expect(calls).toContainEqual(input);
        expect(calls).toContainEqual({ action: "open", matterId: "a" });
        calls.length = 0;
        registry.set(observation, AsyncResult.success({ ...initial, subscriptions: {} }));
        yield* owner.read;
        expect(calls).toEqual([{ action: "open", matterId: "a" }]);
        results.unmount();
        owner.unmount();
        calls.length = 0;
        registry.set(domain, AsyncResult.success(emptyDomainProjectionState));
        yield* Effect.yieldNow;
        expect(calls).toEqual([]);
      }),
  );

  it.effect("hides the previous result list until the replacement session answers", () =>
    Effect.gen(function* () {
      const visible = {
        kind: "workResults",
        items: [
          {
            workItemId: WorkItemId.make("private-work"),
            attemptId: WorkAttemptId.make("private-attempt"),
            responsibleBotId: BotId.make("bot"),
            isCurrentAttempt: true,
            ordinal: 1,
            outcome: "completed",
            archived: false,
            matterVersion: 1,
            result: source,
            unavailable: false,
          },
        ],
      } as const;
      const started = yield* Latch.make();
      const release = yield* Latch.make();
      let first = true;
      const { mount, session } = yield* makeHarness(() => {
        if (first) {
          first = false;
          return Effect.succeed(visible);
        }
        started.openUnsafe();
        return release.await.pipe(Effect.as({ kind: "unavailable" } as const));
      });
      const results = mount({ action: "workResults", matterId: "a" });
      expect(yield* results.read).toEqual(visible);
      yield* SubscriptionRef.set(session, Option.some({} as RpcSession));
      yield* started.await;
      expect(results.current()._tag).toBe("Initial");
      expect(AsyncResult.value(results.current())).toEqual(Option.none());
      release.openUnsafe();
      expect(yield* results.read).toEqual({ kind: "unavailable" });
    }),
  );

  it.effect("discards a late private page after a second session replacement", () =>
    Effect.gen(function* () {
      const visible = {
        kind: "readWorkResult",
        page: { kind: "page", source, text: "private report", nextCursor: null },
      } as const;
      const started = yield* Latch.make();
      const replacement = yield* Latch.make();
      const release = yield* Latch.make();
      const late = Promise.withResolvers<MatterQueryResult>();
      let request = 0;
      const { mount, session } = yield* makeHarness(() => {
        request++;
        if (request === 1) return Effect.succeed(visible);
        if (request === 2) {
          started.openUnsafe();
          return Effect.promise(() => late.promise);
        }
        replacement.openUnsafe();
        return release.await.pipe(Effect.as({ kind: "unavailable" } as const));
      });
      const page = mount({
        action: "readWorkResult",
        matterId: "a",
        attemptId: WorkAttemptId.make("private-attempt"),
        result: source,
        cursor: null,
      });
      expect(yield* page.read).toEqual(visible);
      yield* SubscriptionRef.set(session, Option.some({} as RpcSession));
      yield* started.await;
      expect(AsyncResult.value(page.current())).toEqual(Option.none());
      yield* SubscriptionRef.set(session, Option.some({} as RpcSession));
      yield* replacement.await;
      expect(AsyncResult.value(page.current())).toEqual(Option.none());
      release.openUnsafe();
      expect(yield* page.read).toEqual({ kind: "unavailable" });
      late.resolve(visible);
      yield* Effect.promise(() => late.promise);
      expect(yield* page.read).toEqual({ kind: "unavailable" });
    }),
  );
});
