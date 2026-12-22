// @effect-diagnostics nodeBuiltinImport:off - The retention test forces garbage collection in Node.
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeV8 from "node:v8";
import * as NodeVM from "node:vm";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  type AuthSessionState,
} from "@exodus/contracts/access";
import {
  IssueOperationError,
  IssueTrackerConnectionError,
  IssueTrackerKind,
  type IssueComment,
  type IssueCommentsPage,
  type IssueDetail,
  type IssueListEntry,
  type IssueListInput,
  type IssueListResult,
  type IssueTrackerBindProjectInput,
  type IssueTrackerConnection,
  type IssueTrackerConnectInput,
  type IssueUpdateInput,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";

import {
  createIssueCommentPager,
  createMergedIssueCandidatesAtoms,
  createIssueEnvironmentAtoms,
  createMergedIssueListAtoms,
  issueEntryKey,
  mergeIssueListPage,
  type IssueListTarget,
} from "../../../../src/workspace/source-control/issue/issues.ts";
import { createIssueTrackerEnvironmentAtoms } from "../../../../src/workspace/source-control/issue/issueTrackers.ts";

function entry(overrides: Partial<IssueListEntry> & { key: string }): IssueListEntry {
  return {
    tracker: "github" as IssueTrackerKind,
    host: "github.com",
    scope: "acme/app",
    displayKey: `#${overrides.key}`,
    title: `Issue ${overrides.key}`,
    url: `https://github.com/acme/app/issues/${overrides.key}`,
    author: null,
    state: { category: "open", name: "open" },
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    closedAt: null,
    assignees: [],
    labels: [],
    commentCount: 0,
    projectId: "project-1" as ProjectId,
    projectTitle: "App",
    ...overrides,
  };
}

describe("mergeIssueListPage", () => {
  it("keeps rows from scopes the page did not continue and orders by update", () => {
    const held = [
      entry({ key: "1", updatedAt: "2026-10-03T00:00:00.000Z" }),
      entry({ key: "9", scope: "acme/other", updatedAt: "2026-10-02T00:00:00.000Z" }),
    ];
    const page = [entry({ key: "2", updatedAt: "2026-10-04T00:00:00.000Z" })];
    expect(mergeIssueListPage(held, page).map((row) => row.key)).toEqual(["2", "1", "9"]);
  });

  it("replaces a repeated row with the page's newer words", () => {
    const held = [entry({ key: "1", title: "Old title" })];
    const page = [
      entry({ key: "1", title: "New title", state: { category: "closed", name: "closed" } }),
    ];
    const merged = mergeIssueListPage(held, page);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.title).toBe("New title");
    expect(merged[0]?.state.category).toBe("closed");
  });

  it("keys rows case-insensitively by host and scope, exactly by key", () => {
    expect(issueEntryKey(entry({ key: "1", host: "GitHub.com", scope: "Acme/App" }))).toBe(
      issueEntryKey(entry({ key: "1" })),
    );
    expect(issueEntryKey(entry({ key: "ENG-1" }))).not.toBe(issueEntryKey(entry({ key: "eng-1" })));
  });
});

const comment = (id: string): IssueComment => ({
  id,
  author: null,
  body: id,
  createdAt: "2026-10-01T00:00:00.000Z",
  url: null,
});

describe("createIssueCommentPager", () => {
  it("keeps older pages through a failed refresh", async () => {
    const loaded = AsyncResult.success({ comments: [comment("newest")], commentsCursor: "first" });
    const detail =
      Atom.make<AsyncResult.AsyncResult<Pick<IssueDetail, "comments" | "commentsCursor">, string>>(
        loaded,
      );
    const pager = createIssueCommentPager(detail);
    const registry = AtomRegistry.make();
    const unmount = registry.mount(pager.view);
    try {
      await pager.loadOlder(registry, async () =>
        AsyncResult.success({ comments: [comment("older")], nextCursor: null }),
      );
      await pager.refresh(registry, async () => {
        registry.set(detail, AsyncResult.waiting(loaded));
        registry.set(
          detail,
          AsyncResult.failure(Cause.fail("rate limited"), { previousSuccess: Option.some(loaded) }),
        );
      });
      expect(registry.get(pager.view).comments.map(({ id }) => id)).toEqual(["older", "newest"]);
    } finally {
      unmount();
      registry.dispose();
    }
  });

  it("drops older pages once a refresh lands, including one still loading, and pauses paging until it ends", async () => {
    // The refreshed detail hands back the same cursor, so only the refresh itself can tell pages apart.
    const detail = Atom.make(
      AsyncResult.success({ comments: [comment("newest")], commentsCursor: "first-page" }),
    );
    const pager = createIssueCommentPager(detail);
    const registry = AtomRegistry.make();
    const unmount = registry.mount(pager.view);
    const ids = () => registry.get(pager.view).comments.map(({ id }) => id);
    const cursors: string[] = [];
    const page = AsyncResult.success<IssueCommentsPage>({
      comments: [comment("older"), comment("newest")],
      nextCursor: "second-page",
    });
    const read = async (cursor: string) => {
      cursors.push(cursor);
      return page;
    };
    try {
      await pager.loadOlder(registry, read);
      expect(ids()).toEqual(["older", "newest"]);

      const pending = Promise.withResolvers<typeof page>();
      const inFlight = pager.loadOlder(registry, () => pending.promise);
      const refreshed = Promise.withResolvers<void>();
      const refresh = pager.refresh(registry, async () => {
        await refreshed.promise;
        registry.set(
          detail,
          AsyncResult.success({ comments: [comment("newest")], commentsCursor: "first-page" }),
        );
      });
      pending.resolve(page);
      await inFlight;

      await pager.loadOlder(registry, read);
      expect(registry.get(pager.view).canLoadOlder).toBe(false);
      refreshed.resolve();
      await refresh;
      expect(ids()).toEqual(["newest"]);
      await pager.loadOlder(registry, read);
      expect(cursors).toEqual(["first-page", "first-page"]);
      expect(ids()).toEqual(["older", "newest"]);
    } finally {
      unmount();
      registry.dispose();
    }
  });

  it("discards loaded and late older pages after refreshing unchanged detail", async () => {
    const value = { comments: [comment("newest")], commentsCursor: "first" };
    const detail = Atom.make(AsyncResult.success(value));
    const pager = createIssueCommentPager(detail);
    const registry = AtomRegistry.make();
    const unmount = registry.mount(pager.view);
    const pending = Promise.withResolvers<AsyncResult.Success<IssueCommentsPage>>();
    try {
      await pager.loadOlder(registry, async () =>
        AsyncResult.success({ comments: [comment("older")], nextCursor: "second" }),
      );
      const inFlight = pager.loadOlder(registry, () => pending.promise);
      await pager.refresh(registry, async () => {
        registry.set(detail, AsyncResult.waiting(registry.get(detail)));
        registry.set(detail, AsyncResult.success(value));
      });
      const afterRefresh = registry.get(pager.view);

      pending.resolve(AsyncResult.success({ comments: [comment("oldest")], nextCursor: null }));
      await inFlight;

      expect(afterRefresh.comments.map(({ id }) => id)).toEqual(["newest"]);
      const settled = registry.get(pager.view);
      expect(settled.comments.map(({ id }) => id)).toEqual(["newest"]);
      expect(settled.nextCursor).toBe("first");
      expect(settled.canLoadOlder).toBe(true);
    } finally {
      unmount();
      registry.dispose();
    }
  });
});

describe("createMergedIssueCandidatesAtoms", () => {
  it("retries only failed scopes that are not already reloading", () => {
    const registry = AtomRegistry.make();
    const target = (scope: string) => ({
      environmentId: EnvironmentId.make("issues"),
      input: {
        projectId: ProjectId.make(scope),
        tracker: IssueTrackerKind.make("github"),
        host: "github.com",
        scope,
      },
    });
    const targets = [target("acme/healthy"), target("acme/flaky")];
    const requests: string[] = [];
    const candidates = Atom.family((scope: string) =>
      Atom.make(
        Effect.suspend(() => {
          requests.push(scope);
          if (scope === "acme/healthy") {
            return Effect.succeed({ labels: [], assignees: [], truncated: false });
          }
          return requests.length === 2 ? Effect.fail("Repository unavailable") : Effect.never;
        }),
      ),
    );
    const merged = createMergedIssueCandidatesAtoms(
      (t) => candidates(t.input.scope),
      () => "Repository unavailable",
    );
    const view = merged.atom(targets);
    const unmount = registry.mount(view);
    try {
      expect(registry.get(view)).toMatchObject({
        error: "Repository unavailable",
        isPending: false,
      });

      merged.retry(registry, targets);
      expect(registry.get(view).isPending).toBe(true);
      merged.retry(registry, targets);

      expect(requests).toEqual(["acme/healthy", "acme/flaky", "acme/flaky"]);
    } finally {
      unmount();
      registry.dispose();
    }
  });
});

describe("createMergedIssueListAtoms", () => {
  const answer: IssueListResult = {
    viewers: {},
    trackers: [],
    entries: [],
    errors: [],
    nextCursors: {},
  };

  it("refreshes the open listings of the environment written to", () => {
    const reads = new Map<string, number>();
    const lists = new Map<string, Atom.Atom<AsyncResult.AsyncResult<IssueListResult>>>();
    const list = (target: IssueListTarget) => {
      const key = `${target.environmentId}:${target.input.query}`;
      const existing = lists.get(key);
      if (existing !== undefined) return existing;
      const atom = Atom.make(() => {
        reads.set(key, (reads.get(key) ?? 0) + 1);
        return AsyncResult.success(answer);
      });
      lists.set(key, atom);
      return atom;
    };
    const listings = createMergedIssueListAtoms(
      { list, refreshList: (registry, target) => registry.refresh(list(target)) },
      String,
    );
    const registry = AtomRegistry.make();
    const written = EnvironmentId.make("written");
    const other = EnvironmentId.make("other");
    try {
      const listing = listings.atom([
        { environmentId: written, input: { state: "open", query: "bug" } },
        { environmentId: other, input: { state: "open", query: "bug" } },
      ]);
      registry.mount(listing);

      listings.refreshEnvironment(registry, written);
      registry.get(listing);
      expect(Object.fromEntries(reads)).toEqual({ "written:bug": 2, "other:bug": 1 });
    } finally {
      registry.dispose();
    }
  });

  it("retries only failed environments, leaving one still loading to finish", () => {
    const registry = AtomRegistry.make();
    const targets = ["slow", "flaky"].map((environmentId) => ({
      environmentId: EnvironmentId.make(environmentId),
      input: { state: "open" as const },
    }));
    const requests: string[] = [];
    const lists = Atom.family((environmentId: string) =>
      Atom.make(
        Effect.suspend(() => {
          requests.push(environmentId);
          return environmentId === "flaky" ? Effect.fail("Tracker unavailable") : Effect.never;
        }),
      ),
    );
    const listings = createMergedIssueListAtoms(
      { list: (target) => lists(target.environmentId), refreshList: () => {} },
      () => "Tracker unavailable",
    );
    const view = listings.atom(targets);
    const unmount = registry.mount(view);
    try {
      expect(registry.get(view)).toMatchObject({ error: "Tracker unavailable", isPending: true });

      listings.retry(registry, targets);

      expect(requests).toEqual(["slow", "flaky", "flaky"]);
    } finally {
      unmount();
      registry.dispose();
    }
  });

  it("releases historical search targets when the list closes", async () => {
    NodeV8.setFlagsFromString("--expose-gc");
    const gc = NodeVM.runInNewContext("gc") as () => void;
    const listings = createMergedIssueListAtoms(
      { list: () => Atom.make(AsyncResult.success(answer)), refreshList: () => {} },
      String,
    );
    const registry = AtomRegistry.make();
    const environmentId = EnvironmentId.make("environment");
    try {
      const historical = ["search-one", "search-two", "search-three"].map((query) => {
        const targets = [
          { environmentId, input: { state: "open", query } },
        ] satisfies IssueListTarget[];
        const close = registry.mount(listings.atom(targets));
        close();
        return new WeakRef(targets);
      });
      // Let the registry remove all three unmounted queries and the WeakRefs leave their creation job.
      // oxlint-disable-next-line exodus/no-real-time-wait-in-tests -- a zero-delay macrotask boundary, not a wait for time
      await NodeTimersPromises.setImmediate();
      gc();

      listings.refreshEnvironment(registry, environmentId);
      expect(
        historical.filter((target) => target.deref() !== undefined).length,
        "historical issue searches retained after closing",
      ).toBe(0);
    } finally {
      registry.dispose();
    }
  });
});

import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../../../../src/host/connection/model/model.ts";
import * as EnvironmentRegistry from "../../../../src/host/connection/supervisor/registry.ts";
import * as EnvironmentSupervisor from "../../../../src/host/connection/supervisor/supervisor.ts";
import type * as RpcSession from "../../../../src/transport/rpc/session.ts";
import type { QueryPersistence } from "../../../../src/transport/rpc/queryPersistence.ts";
import {
  createEnvironmentQueryAtomFamily,
  runAtomCommand,
  type QueryAnswerHandler,
} from "../../../../src/transport/rpc/runtime.ts";

const QUERY_ENVIRONMENT = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("query-environment"),
  label: "Query environment",
  httpBaseUrl: "https://query.example.test",
  wsBaseUrl: "wss://query.example.test",
});

const QUERY_RPC_SESSION = {} as RpcSession.RpcSession;

function queryConnectionState(
  overrides: Partial<SupervisorConnectionState> = {},
): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
    ...overrides,
  };
}

const makeEnvironmentQueryHarness = Effect.fn("TestEnvironmentQuery.makeHarness")(function* <A, E>(
  execute: Effect.Effect<A, E>,
  {
    refreshTrigger,
    idleTtlMs,
    persistence,
    initialState,
    rpcSession,
    isFinal,
    onAnswer,
  }: {
    readonly refreshTrigger?: Atom.Atom<unknown>;
    readonly onAnswer?: QueryAnswerHandler<undefined, A>;
    readonly isFinal?: (value: A) => boolean;
    readonly idleTtlMs?: number;
    readonly persistence?: QueryPersistence<A>;
    readonly initialState?: SupervisorConnectionState;
    readonly rpcSession?: RpcSession.RpcSession;
  } = {},
) {
  const supervisorState = yield* SubscriptionRef.make(initialState ?? queryConnectionState());
  const supervisorSession = yield* SubscriptionRef.make(
    Option.some(rpcSession ?? QUERY_RPC_SESSION),
  );
  const streamGeneration = yield* SubscriptionRef.make(0);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: QUERY_ENVIRONMENT,
    state: supervisorState,
    session: supervisorSession,
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
      Option.some({
        environmentId: QUERY_ENVIRONMENT.environmentId,
        label: QUERY_ENVIRONMENT.label,
        httpBaseUrl: QUERY_ENVIRONMENT.httpBaseUrl,
        socketUrl: QUERY_ENVIRONMENT.wsBaseUrl,
        httpAuthorization: null,
        target: QUERY_ENVIRONMENT,
      }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) =>
    SubscriptionRef.changes(streamGeneration).pipe(
      Stream.switchMap(() =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      ),
    );
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(supervisorState),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.merge(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => {
            const scopes = [AuthSettingsWriteScope, AuthSourceControlWriteScope];
            return HttpClientResponse.fromWeb(
              request,
              Response.json({
                localSubjectId: "issue-test-subject",
                authenticated: true,
                scopes,
                permissions: scopes,
                auth: {
                  policy: "remote-reachable",
                  bootstrapMethods: [],
                  sessionMethods: [],
                  sessionCookieName: "test",
                },
              } satisfies AuthSessionState),
            );
          }),
        ),
      ),
    ),
  );
  const family = createEnvironmentQueryAtomFamily(runtime, {
    label: "test.environment-query",
    staleTimeMs: 60_000,
    ...(persistence === undefined ? {} : { persistence }),
    execute: () => execute,
    ...(refreshTrigger === undefined ? {} : { refreshTrigger: () => refreshTrigger }),
    ...(idleTtlMs === undefined ? {} : { idleTtlMs }),
    ...(isFinal === undefined ? {} : { isFinal }),
    ...(onAnswer === undefined ? {} : { onAnswer }),
  });

  return {
    runtime,
    family,
    atom: family({ environmentId: QUERY_ENVIRONMENT.environmentId, input: undefined }),
    supervisorSession,
    supervisorState,
    streamGeneration,
  };
});

/**
 * `getResult` resumes from inside the query's listener, so it only unsubscribes
 * once the reader yields.
 */
const readEnvironmentQuery = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) =>
  AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }).pipe(
    Effect.tap(() => Effect.yieldNow),
  );

const mountEnvironmentQuery = Effect.fn("TestEnvironmentQuery.mount")(function* <A>(
  atom: Atom.Atom<A>,
) {
  const registry = AtomRegistry.make();
  const unmount = registry.mount(atom);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unmount();
      registry.dispose();
    }),
  );
  return registry;
});

effectIt.effect("keeps manual Issues refresh intent through an overlapping write", () =>
  Effect.gen(function* () {
    const requests = yield* Queue.unbounded<IssueListInput>();
    const release = yield* Deferred.make<void>();
    const answer: IssueListResult = {
      viewers: {},
      trackers: [],
      entries: [],
      errors: [],
      nextCursors: {},
    };
    const rpcSession = {
      client: {
        [WS_METHODS.issuesList]: (input: IssueListInput) =>
          Queue.offer(requests, input).pipe(
            Effect.andThen(input.refresh ? Deferred.await(release) : Effect.void),
            Effect.as(answer),
          ),
      },
    } as unknown as RpcSession.RpcSession;
    const { runtime } = yield* makeEnvironmentQueryHarness(Effect.void, { rpcSession });
    const issues = createIssueEnvironmentAtoms(runtime);
    const listings = createMergedIssueListAtoms(issues, String);
    const target = {
      environmentId: QUERY_ENVIRONMENT.environmentId,
      input: { state: "all" },
    } as const;
    const registry = yield* mountEnvironmentQuery(listings.atom([target]));
    expect(yield* Queue.take(requests)).toEqual({ state: "all" });
    yield* readEnvironmentQuery(registry, issues.list(target));

    listings.refresh(registry, [target], "manual");
    expect(yield* Queue.take(requests)).toEqual({ state: "all", refresh: true });

    listings.refreshEnvironment(registry, target.environmentId);
    expect(yield* Queue.take(requests)).toEqual({ state: "all", refresh: true });

    yield* Deferred.succeed(release, undefined);
    yield* readEnvironmentQuery(registry, issues.list(target));
    listings.refreshEnvironment(registry, target.environmentId);
    expect(yield* Queue.take(requests)).toEqual({ state: "all" });
  }),
);

effectIt.effect(
  "reconciles tracker connection and project binding through reads and reconnect",
  () =>
    Effect.gen(function* () {
      const tracker = IssueTrackerKind.make("linear");
      const projectId = ProjectId.make("project-1");
      const environmentId = QUERY_ENVIRONMENT.environmentId;
      let account: IssueTrackerConnection = {
        tracker,
        host: "linear.example",
        displayName: "Linear",
        scopeNoun: "team",
        credential: { label: "API key", helpUrl: null },
        connected: false,
        account: null,
        detail: null,
        scopes: [],
      };
      let binding: IssueTrackerBindProjectInput["binding"] = null;
      let listReads = 0;
      const rpcSession = {
        client: {
          [WS_METHODS.issueTrackersList]: () =>
            Effect.sync(() => ({
              trackers: [account],
              bindings: binding === null ? {} : { [projectId]: binding },
            })),
          [WS_METHODS.issueTrackersConnect]: ({ token }: IssueTrackerConnectInput) =>
            token !== "fixture-approved"
              ? Effect.fail(
                  new IssueTrackerConnectionError({
                    tracker,
                    reason: "rejected",
                    detail: "Rejected credential.",
                  }),
                )
              : Effect.sync(
                  () =>
                    (account = {
                      ...account,
                      connected: true,
                      account: "fixture",
                      scopes: [{ key: "ENG", name: "Engineering" }],
                    }),
                ),
          [WS_METHODS.issueTrackersBindProject]: (input: IssueTrackerBindProjectInput) =>
            Effect.sync(() => {
              binding = input.binding;
            }),
          [WS_METHODS.issuesList]: () =>
            Effect.sync(() => {
              listReads += 1;
              return {
                viewers: {},
                trackers: [],
                entries: [],
                errors: [],
                nextCursors: {},
                scopes: binding
                  ? [{ projectId, tracker, host: account.host, scope: binding.scope }]
                  : [],
              };
            }),
        },
      } as unknown as RpcSession.RpcSession;
      const { runtime, supervisorState } = yield* makeEnvironmentQueryHarness(Effect.void, {
        rpcSession,
      });
      const trackers = createIssueTrackerEnvironmentAtoms(runtime);
      const issues = createIssueEnvironmentAtoms(runtime);
      const connections = trackers.connections({ environmentId, input: {} });
      const list = issues.list({ environmentId, input: { state: "all", projectId } });
      const registry = yield* mountEnvironmentQuery(connections);
      yield* Effect.acquireRelease(
        Effect.sync(() => registry.mount(list)),
        (unmount) => Effect.sync(unmount),
      );
      const connect = (token: string) =>
        Effect.promise(() =>
          runAtomCommand(
            registry,
            trackers.connect,
            { environmentId, input: { tracker, token } },
            { reportFailure: false },
          ),
        );
      expect((yield* readEnvironmentQuery(registry, connections)).trackers[0]?.connected).toBe(
        false,
      );
      expect((yield* readEnvironmentQuery(registry, list)).scopes).toEqual([]);
      expect((yield* connect("fixture-rejected"))._tag).toBe("Failure");
      expect((yield* readEnvironmentQuery(registry, connections)).trackers[0]?.connected).toBe(
        false,
      );
      expect((yield* connect("fixture-approved"))._tag).toBe("Success");
      expect((yield* readEnvironmentQuery(registry, connections)).trackers[0]?.account).toBe(
        "fixture",
      );

      const beforeBinding = listReads;
      const bind = yield* Effect.promise(() =>
        runAtomCommand(registry, trackers.bindProject, {
          environmentId,
          input: { projectId, binding: { tracker, scope: "ENG" } },
        }),
      );
      expect(bind._tag).toBe("Success");
      expect((yield* readEnvironmentQuery(registry, list)).scopes?.[0]?.scope).toBe("ENG");
      expect(listReads).toBeGreaterThan(beforeBinding);

      yield* SubscriptionRef.set(supervisorState, queryConnectionState({ phase: "offline" }));
      yield* AtomRegistry.toStream(registry, list).pipe(
        Stream.filter((value) => value._tag === "Failure" && !value.waiting),
        Stream.runHead,
      );
      yield* SubscriptionRef.set(supervisorState, queryConnectionState({ generation: 2 }));
      const recovered = yield* AtomRegistry.toStream(registry, connections).pipe(
        Stream.filter(
          (value) =>
            AsyncResult.isSuccess(value) &&
            !value.waiting &&
            value.value.bindings[projectId]?.scope === "ENG",
        ),
        Stream.runHead,
      );
      expect(Option.isSome(recovered)).toBe(true);
    }),
);

effectIt.effect("refreshes the affected issue only after the tracker accepts its edit", () =>
  Effect.gen(function* () {
    const { projectId, key, tracker, scope, host } = entry({ key: "42" });
    const reference = { projectId, key, tracker, scope, host };
    const environmentId = QUERY_ENVIRONMENT.environmentId;
    let title = "Original";
    const rpcSession = {
      client: {
        [WS_METHODS.issuesDetail]: () => Effect.sync(() => ({ ...reference, title })),
        [WS_METHODS.issuesUpdate]: (input: IssueUpdateInput) =>
          input.title === "denied"
            ? Effect.fail(
                new IssueOperationError({
                  operation: "update",
                  detail: "Tracker refused the edit.",
                }),
              )
            : Effect.sync(() => {
                title = input.title ?? title;
              }),
      },
    } as unknown as RpcSession.RpcSession;
    const { runtime } = yield* makeEnvironmentQueryHarness(Effect.void, { rpcSession });
    const issues = createIssueEnvironmentAtoms(runtime);
    const atom = issues.detail({ environmentId, input: reference });
    const registry = yield* mountEnvironmentQuery(atom);
    const update = (nextTitle: string) =>
      Effect.promise(() =>
        runAtomCommand(
          registry,
          issues.update,
          {
            environmentId,
            input: { ...reference, title: nextTitle },
          },
          { reportFailure: false },
        ),
      );
    expect((yield* readEnvironmentQuery(registry, atom)).title).toBe("Original");
    expect((yield* update("denied"))._tag).toBe("Failure");
    expect((yield* readEnvironmentQuery(registry, atom)).title).toBe("Original");
    expect((yield* update("Accepted"))._tag).toBe("Success");
    const reread = yield* AtomRegistry.toStream(registry, atom).pipe(
      Stream.filter(
        (value) =>
          AsyncResult.isSuccess(value) && !value.waiting && value.value.title === "Accepted",
      ),
      Stream.runHead,
    );
    expect(Option.isSome(reread)).toBe(true);
  }),
);
