import { describe, expect, it, vi } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
} from "@exodus/contracts/access";

import {
  createBrowseNavigationCoordinator,
  createFilesystemEnvironmentAtoms,
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
  getFilesystemBrowseTabCompletion,
  resolveFilesystemReadAccess,
} from "../../../src/workspace/files/filesystem.ts";

const SPLIT_SCOPES_SERVER = { serverUpdateScope: "environment:maintain" } as const;

vi.mock("../../../src/access/session/session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({
    verifiedSessionAtom: __verifiedSessions,
    sessionStateAtom: __grantedSessions,
    initialConfigValueAtom: __initialConfigs,
  }),
}));
const __sessionState: AuthSessionState = {
  authenticated: true,
  localSubjectId: "test-subject",
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes: [],
};
const __grantedSessions = Atom.family((_id: string) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(AsyncResult.success(__sessionState)),
);
const __verifiedSessions = Atom.family((id: string) =>
  Atom.make((get) => {
    const result = get(__grantedSessions(id));
    return result._tag === "Success" && !result.waiting ? result.value : null;
  }),
);
const __initialConfigs = Atom.family((_id: string) => Atom.make<unknown>(null));

describe("filesystem read access", () => {
  it("waits for the initial catalog before declaring a missing environment disconnected", () => {
    expect(
      resolveFilesystemReadAccess({
        isCatalogReady: false,
        connection: null,
        session: null,
        sessionError: null,
      }),
    ).toEqual({ canReadFiles: false, isPending: true, error: null });
  });

  it.each([false, true])(
    "preserves a cached file grant offline with catalog ready=%s",
    (isCatalogReady) => {
      const input = {
        isCatalogReady,
        connection: { phase: "offline", error: null },
        session: { authenticated: true, scopes: [AuthFilesystemReadScope] },
        sessionError: null,
      } as const;
      expect(resolveFilesystemReadAccess(input)).toEqual({
        canReadFiles: true,
        isPending: false,
        error: null,
      });
      expect(
        resolveFilesystemReadAccess({ ...input, sessionError: "The session has expired." }),
      ).toEqual({ canReadFiles: false, isPending: false, error: "The session has expired." });
    },
  );

  it.each([
    { authenticated: true, scopes: [AuthOrchestrationReadScope], auth: SPLIT_SCOPES_SERVER },
    { authenticated: false, scopes: [AuthFilesystemReadScope], auth: SPLIT_SCOPES_SERVER },
  ] as const)("does not infer file access from an ungranted session", (session) => {
    expect(
      resolveFilesystemReadAccess({
        isCatalogReady: true,
        connection: { phase: "connected", error: null },
        session,
        sessionError: null,
      }),
    ).toEqual({ canReadFiles: false, isPending: false, error: null });
  });

  it("falls back to the orchestration grant on a server that predates filesystem:read", () => {
    expect(
      resolveFilesystemReadAccess({
        isCatalogReady: true,
        connection: { phase: "connected", error: null },
        session: { authenticated: true, scopes: [AuthOrchestrationReadScope], auth: {} },
        sessionError: null,
      }),
    ).toEqual({ canReadFiles: true, isPending: false, error: null });
  });
});

describe("filesystem browse model", () => {
  it("derives the browse target and navigation state", () => {
    expect(getFilesystemBrowsePath("~/projects/t3")).toEqual({
      isBrowsing: true,
      directoryPath: "~/projects/",
      filterQuery: "t3",
      parentPath: "~/",
      canBrowseUp: true,
    });
    expect(getFilesystemBrowsePath("D:", "Win32")).toEqual({
      isBrowsing: true,
      directoryPath: "D:\\",
      filterQuery: "",
      parentPath: null,
      canBrowseUp: false,
    });
    expect(getFilesystemBrowsePath("C:\\Users\\test", "MacIntel").isBrowsing).toBe(false);
    expect(getFilesystemBrowsePath("~/projects/", "", false).isBrowsing).toBe(false);
  });

  it("completes Tab like a shell", () => {
    const entry = (name: string) => ({ name, fullPath: `/Users/me/${name}` });
    expect(getFilesystemBrowseTabCompletion([entry("Creations")], "Creation")).toEqual({
      name: "Creations",
      isComplete: true,
    });
    expect(getFilesystemBrowseTabCompletion([entry("OpenSourced"), entry("OpenAI")], "op")).toEqual(
      { name: "Open", isComplete: false },
    );
    expect(getFilesystemBrowseTabCompletion([entry("Open"), entry("Opal")], "Op")).toBeNull();
    expect(getFilesystemBrowseTabCompletion([entry("openAI"), entry("OpenSource")], "o")).toEqual({
      name: "open",
      isComplete: false,
    });
    expect(getFilesystemBrowseTabCompletion([entry("😀one"), entry("😁two")], "")).toBeNull();
    expect(getFilesystemBrowseTabCompletion([entry("ΟΣα"), entry("οσβ")], "ο")).toBeNull();
    expect(getFilesystemBrowseTabCompletion([entry("İfoo"), entry("İfar")], "i\u0307")).toEqual({
      name: "İf",
      isComplete: false,
    });
    expect(getFilesystemBrowseTabCompletion([entry("😀one"), entry("😀other")], "😀")).toEqual({
      name: "😀o",
      isComplete: false,
    });
    expect(getFilesystemBrowseTabCompletion([], "x")).toBeNull();
    // The list also shows substring and fuzzy matches; Tab completes only the typed name.
    expect(getFilesystemBrowseTabCompletion([entry("t3code"), entry("my-t3code")], "t3")).toEqual({
      name: "t3code",
      isComplete: true,
    });
    expect(
      getFilesystemBrowseTabCompletion(
        [entry("OpenSourced"), entry("OpenAI"), entry("reopen"), entry("photos")],
        "op",
      ),
    ).toEqual({ name: "Open", isComplete: false });
    expect(getFilesystemBrowseTabCompletion([entry("t3code")], "tcd")).toBeNull();
  });

  it("matches folder names stored decomposed, as macOS Finder names them", () => {
    const entry = { name: "De\u0301veloppement", fullPath: "/Users/me/De\u0301veloppement" };
    expect(filterFilesystemBrowseEntries([entry], "d\u00e9v")).toEqual({
      visibleEntries: [entry],
      exactEntry: null,
    });
    expect(filterFilesystemBrowseEntries([entry], "De").visibleEntries).toEqual([entry]);
    expect(filterFilesystemBrowseEntries([entry], "dévpt").visibleEntries).toEqual([entry]);
    expect(filterFilesystemBrowseEntries([entry], "D\u00e9veloppement").exactEntry).toBe(entry);
    // Linux keeps both spellings as separate folders; the one typed exactly wins.
    const composed = { name: "D\u00e9veloppement", fullPath: "/home/me/D\u00e9veloppement" };
    expect(filterFilesystemBrowseEntries([entry, composed], "D\u00e9veloppement").exactEntry).toBe(
      composed,
    );
    // Two spellings that both normalize to the query are ambiguous; neither is picked.
    const angstroms = [
      { name: "\u212B", fullPath: "/home/me/\u212B" },
      { name: "A\u030A", fullPath: "/home/me/A\u030A" },
    ];
    expect(filterFilesystemBrowseEntries(angstroms, "\u00C5").exactEntry).toBeNull();
  });
});

describe("browse navigation", () => {
  it("only commits the latest valid navigation", async () => {
    const navigation = createBrowseNavigationCoordinator();
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const commits: string[] = [];
    const commit = (name: string) => () => commits.push(name);
    const firstRun = navigation.run(() => first.promise, commit("first"));
    const secondRun = navigation.run(() => second.promise, commit("second"));

    second.resolve();
    await expect(secondRun).resolves.toBe(true);
    first.resolve();
    await expect(firstRun).resolves.toBe(false);

    const invalidated = Promise.withResolvers<void>();
    const invalidatedRun = navigation.run(() => invalidated.promise, commit("stale"));
    navigation.invalidate();
    invalidated.resolve();

    await expect(invalidatedRun).resolves.toBe(false);
    expect(commits).toEqual(["second"]);
  });
});

describe("browse entry filtering", () => {
  const entries = ["my-t3code", "t3code", "cotton", "T3Code-old", ".t3", "docs"].map((name) => ({
    name,
    fullPath: `~/code/${name}`,
  }));
  const names = (query: string) =>
    filterFilesystemBrowseEntries(entries, query).visibleEntries.map((entry) => entry.name);

  it("keeps every visible entry in order for an empty query", () => {
    expect(names("")).toEqual(["my-t3code", "t3code", "cotton", "T3Code-old", "docs"]);
  });

  it("matches substrings and subsequences, best match first", () => {
    expect(names("code")).toEqual(["t3code", "T3Code-old", "my-t3code"]);
    expect(names("t3c")).toEqual(["t3code", "T3Code-old", "my-t3code"]);
    expect(names("tcd")).toEqual(["t3code", "T3Code-old", "my-t3code"]);
    expect(names("xyz")).toEqual([]);
  });

  it("ranks a word-start match in a long name above any substring match", () => {
    const longName = `${"a".repeat(240)}-foo`;
    const folders = [
      { name: "xfoo", fullPath: "~/xfoo" },
      { name: longName, fullPath: "~/long" },
    ];
    expect(
      filterFilesystemBrowseEntries(folders, "foo").visibleEntries.map((entry) => entry.name),
    ).toEqual([longName, "xfoo"]);
  });

  it("shows dot folders only when the query starts with a dot", () => {
    expect(names("t3")).not.toContain(".t3");
    expect(filterFilesystemBrowseEntries(entries, ".t3")).toEqual({
      visibleEntries: [entries[4]],
      exactEntry: entries[4],
    });
  });
});

import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { type FilesystemBrowseEntry } from "@exodus/contracts/workspace";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../../../src/host/connection/model/model.ts";
import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import * as EnvironmentSupervisor from "../../../src/host/connection/supervisor/supervisor.ts";
import type * as RpcSession from "../../../src/transport/rpc/session.ts";
import type { QueryPersistence } from "../../../src/transport/rpc/queryPersistence.ts";
import {
  createEnvironmentQueryAtomFamily,
  type QueryAnswerHandler,
} from "../../../src/transport/rpc/runtime.ts";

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
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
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
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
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

effectIt.effect("filesystem browse lists the directory afresh when a picker reopens it", () =>
  Effect.gen(function* () {
    const harness = yield* makeEnvironmentQueryHarness(Effect.void);
    const entry = (name: string): FilesystemBrowseEntry => ({
      name,
      fullPath: `/tmp/t3-11476-repro/${name}`,
    });
    let onDisk = [entry("existing")];
    const client = {
      [WS_METHODS.filesystemBrowse]: () =>
        Effect.sync(() => ({ parentPath: "/tmp/t3-11476-repro/", entries: onDisk })),
    } as unknown as RpcSession.RpcSession["client"];
    yield* SubscriptionRef.set(
      harness.supervisorSession,
      Option.some({ ...QUERY_RPC_SESSION, client }),
    );
    const atom = createFilesystemEnvironmentAtoms(harness.runtime).browse({
      environmentId: QUERY_ENVIRONMENT.environmentId,
      input: { partialPath: "/tmp/t3-11476-repro/" },
    });
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    // Stale-while-revalidate refreshes from a task on the registry scheduler;
    // queue behind it so the read sees the revalidation instead of racing it.
    const afterScheduledTasks = Effect.callback<void>((resume) => {
      registry.schedulerAsync.makeDispatcher().scheduleTask(() => resume(Effect.void), 0);
    });
    const listNames = afterScheduledTasks.pipe(
      Effect.andThen(readEnvironmentQuery(registry, atom)),
      Effect.map((result) => result.entries.map((browseEntry) => browseEntry.name)),
    );

    const closePicker = registry.mount(atom);
    expect(yield* listNames).toEqual(["existing"]);
    closePicker();
    // A closed picker stays closed past the registry's scheduled node
    // removal; a remount within the same tick keeps the live node.
    yield* afterScheduledTasks;

    onDisk = [entry("created-externally"), entry("existing")];
    registry.mount(atom);
    expect(yield* listNames).toEqual(["created-externally", "existing"]);
  }),
);
