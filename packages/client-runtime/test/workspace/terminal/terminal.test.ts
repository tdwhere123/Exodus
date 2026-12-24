import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { AuthSessionState } from "@exodus/contracts/access";
import {
  TerminalSessionLookupError,
  type TerminalOpenInput,
  TerminalResizeInput,
  TerminalWriteInput,
  TerminalCloseInput,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";

import {
  createTerminalEnvironmentAtoms,
  createTerminalSession,
  INITIAL_TERMINAL_LIFECYCLE,
  transitionTerminalLifecycle,
  type TerminalLifecycleEvent,
  type TerminalSessionMode,
} from "../../../src/workspace/terminal/terminal.ts";
import { runAtomCommand } from "../../../src/transport/rpc/runtime.ts";
import {
  EMPTY_TERMINAL_BUFFER_STATE,
  type TerminalBufferState,
} from "../../../src/workspace/terminal/terminalSession.ts";

function run(events: ReadonlyArray<TerminalLifecycleEvent>) {
  let state = INITIAL_TERMINAL_LIFECYCLE;
  const commands: Array<string> = [];
  for (const event of events) {
    const step = transitionTerminalLifecycle(state, event);
    state = step.state;
    if (step.command !== null) commands.push(step.command);
  }
  return commands;
}

const status = (value: TerminalBufferState["status"], version = 1): TerminalLifecycleEvent => ({
  type: "status",
  status: value,
  version,
});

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

it("does not respawn a terminal that exited after operate was revoked", () => {
  expect(
    run([status("running"), { type: "detached", canOperate: false }, status("exited")]),
  ).toEqual([]);
});

it("reopens an ended terminal on an explicit visit, once until it runs again", () => {
  expect(run([status("exited"), status("exited", 2)])).toEqual(["reopen"]);
  expect(run([status("exited"), status("running", 3), status("exited", 4)])).toEqual([
    "reopen",
    "exit",
  ]);
  expect(run([status("exited"), { type: "reopen-failed" }, status("exited", 2)])).toEqual([
    "reopen",
    "reopen",
  ]);
});

it("keeps a detached terminal from being mistaken for a live exit", () => {
  expect(
    run([status("running"), { type: "detached", canOperate: true }, status("exited")]),
  ).toEqual(["reopen"]);
});

it("leaves the history a viewer was reading when operate is granted", () => {
  expect(run([{ type: "observed" }, status("exited")])).toEqual([]);
});

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("thread");

type CommandInput =
  | TerminalOpenInput
  | TerminalResizeInput
  | TerminalWriteInput
  | TerminalCloseInput;

function setup(
  options: {
    readonly initialInput?: string;
    readonly beforeCommand?: (name: string, input: CommandInput) => Promise<void>;
    readonly resizeFailure?: () => boolean;
  } = {},
) {
  // Tests flush the registry's scheduled work to control when driver finalizers run.
  const scheduled: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      scheduled.push(task);
      return () => {};
    },
  });
  const flush = () => {
    for (const task of scheduled.splice(0)) task();
  };
  const attachment = Atom.make<AsyncResult.AsyncResult<TerminalBufferState, unknown>>(
    AsyncResult.initial(true),
  );
  const observation = Atom.make<AsyncResult.AsyncResult<TerminalBufferState, unknown>>(
    AsyncResult.initial(true),
  );
  const access = { canOperate: true };
  const calls: Array<{ readonly command: string; readonly input: CommandInput }> = [];
  const pending: Promise<unknown>[] = [];
  const command = (name: string) => ({
    label: name,
    run: (_registry: AtomRegistry.AtomRegistry, value: { readonly input: CommandInput }) => {
      const settled = Promise.withResolvers<void>();
      pending.push(settled.promise);
      return Effect.promise(async () => {
        calls.push({ command: name, input: value.input });
        if (options.beforeCommand) await options.beforeCommand(name, value.input);
      }).pipe(
        Effect.flatMap(() =>
          name === "resize" && options.resizeFailure?.()
            ? Effect.fail("resize rejected")
            : Effect.void,
        ),
        Effect.ensuring(Effect.sync(settled.resolve)),
      );
    },
  });
  const write = command("write");
  // Await command completion, then a normal input receipt through the same command runner.
  const completeCommands = async (count = pending.length) => {
    await Promise.all(pending.slice(0, count));
    await runAtomCommand(registry, write, {
      input: { threadId, terminalId: "term-1", data: "typed" },
    });
  };
  const exits: Array<true> = [];
  const live: Array<boolean> = [];
  const session = createTerminalSession(
    {
      attach: () => attachment,
      observe: () => observation,
      open: command("open"),
      resize: command("resize"),
      write,
      close: command("close"),
    },
    {
      target: { environmentId, threadId, terminalId: "term-1" },
      gridSize: { cols: 120, rows: 40 },
      initialInput: options.initialInput,
      canOperate: () => access.canOperate,
      onExit: () => exits.push(true),
      onLiveChange: (value) => live.push(value),
    },
  );
  const attached: TerminalSessionMode = {
    kind: "attached",
    input: { threadId, terminalId: "term-1", cwd: "/repo", cols: 80, rows: 24 },
  };
  const snapshot = (state: Partial<TerminalBufferState> & { readonly generation?: number }) => {
    const { generation = 1, ...rest } = state;
    return AsyncResult.success({
      ...EMPTY_TERMINAL_BUFFER_STATE,
      output: { ...EMPTY_TERMINAL_BUFFER_STATE.output, generation },
      ...rest,
    });
  };
  const emit = (state: Partial<TerminalBufferState> & { readonly generation?: number }) =>
    registry.set(attachment, snapshot(state));
  // A new attach subscription starts from an empty seed.
  const detach = () => registry.set(attachment, AsyncResult.initial(true));
  const observe = (state: Partial<TerminalBufferState>) =>
    registry.set(observation, snapshot(state));
  const mount = (mode: TerminalSessionMode) => registry.mount(session.driver(mode));
  const of = (name: string) => calls.filter((call) => call.command === name).map((c) => c.input);
  return {
    session,
    attached,
    access,
    flush,
    detach,
    emit,
    observe,
    mount,
    calls,
    of,
    exits,
    live,
    completeCommands,
  };
}

it("replays the measured grid on every new attachment generation", () => {
  const { session, attached, emit, mount, of } = setup();
  mount(attached);
  emit({ status: "running", version: 1 });
  expect(of("resize")).toEqual([{ threadId, terminalId: "term-1", cols: 120, rows: 40 }]);

  session.reportGridSize({ cols: 100, rows: 30 });
  expect(of("resize")).toHaveLength(2);
  session.reportGridSize({ cols: 100, rows: 30 });
  expect(of("resize")).toHaveLength(2);

  // A reconnect seeds an empty state first, then the new generation's snapshot.
  emit({ status: "running", version: 0, generation: 2 });
  expect(of("resize")).toHaveLength(2);
  emit({ status: "running", version: 1, generation: 2 });
  expect(of("resize")).toHaveLength(3);
  emit({ status: "running", version: 2, generation: 3 });
  expect(of("resize")).toEqual([
    { threadId, terminalId: "term-1", cols: 120, rows: 40 },
    { threadId, terminalId: "term-1", cols: 100, rows: 30 },
    { threadId, terminalId: "term-1", cols: 100, rows: 30 },
    { threadId, terminalId: "term-1", cols: 100, rows: 30 },
  ]);
});

it("sends each failed resize again once, in every attachment generation", async () => {
  // Resizes stay in flight until the test settles them, and every one fails.
  const resizes: Array<() => void> = [];
  const { session, attached, emit, detach, mount, of } = setup({
    resizeFailure: () => true,
    beforeCommand: (name) =>
      name === "resize" ? new Promise<void>((resolve) => resizes.push(resolve)) : Promise.resolve(),
  });
  const failResize = async (index: number) => {
    resizes[index]!();
    // No promise marks the retry decision, so flush the command's continuation chain.
    for (let tick = 0; tick < 20; tick++) await Promise.resolve();
  };
  mount(attached);
  emit({ status: "running", version: 1 });
  detach();
  await failResize(0);
  expect(of("resize")).toHaveLength(1);

  emit({ status: "running", version: 1, generation: 2 });
  await failResize(1);
  expect(of("resize")).toHaveLength(3);
  await failResize(2);
  session.reportGridSize({ cols: 100, rows: 30 });
  await failResize(3);
  await failResize(4);
  expect(of("resize")).toEqual([
    { threadId, terminalId: "term-1", cols: 120, rows: 40 },
    { threadId, terminalId: "term-1", cols: 120, rows: 40 },
    { threadId, terminalId: "term-1", cols: 120, rows: 40 },
    { threadId, terminalId: "term-1", cols: 100, rows: 30 },
    { threadId, terminalId: "term-1", cols: 100, rows: 30 },
  ]);
});

it("does not retry a failed resize that a newer one replaced", async () => {
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const written = Promise.withResolvers<void>();
  let resizes = 0;
  let settling = -1;
  const { session, attached, emit, mount, of, completeCommands } = setup({
    initialInput: "pnpm dev\r",
    // The newer resize succeeds; the superseded one, and any retry of it, fail.
    resizeFailure: () => settling !== 1,
    beforeCommand: async (name, input) => {
      if (name === "resize") {
        const call = resizes++;
        await gates[call]?.promise;
        settling = call;
      }
      if (name === "write" && "data" in input && input.data === "pnpm dev\r") written.resolve();
    },
  });
  session.reportGridSize({ cols: 120, rows: 40 });
  mount(attached);
  emit({ status: "running", version: 1 });
  session.reportGridSize({ cols: 100, rows: 30 });
  gates[0]!.resolve();
  await completeCommands(1);
  gates[1]!.resolve();
  await completeCommands();
  await written.promise;
  expect(of("resize")).toEqual([
    { threadId, terminalId: "term-1", cols: 120, rows: 40 },
    { threadId, terminalId: "term-1", cols: 100, rows: 30 },
  ]);
});

it("writes the launch's initial input once, after the measured resize lands", async () => {
  const resize = Promise.withResolvers<void>();
  const latestResize = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  let shellCols = 80;
  let resizes = 0;
  const commandWidths: number[] = [];
  const { session, attached, emit, mount, calls, of, completeCommands } = setup({
    initialInput: "stty size\r",
    beforeCommand: async (name, input) => {
      if (name === "resize") {
        await (++resizes === 1 ? resize : latestResize).promise;
        if ("cols" in input && input.cols !== undefined) shellCols = input.cols;
      }
      if (name === "write" && "data" in input && input.data === "stty size\r") {
        commandWidths.push(shellCols);
        written.resolve();
      }
    },
  });
  mount(attached);
  emit({ status: "running", version: 1 });
  emit({ status: "running", version: 2 });
  session.reportGridSize({ cols: 100, rows: 30 });
  resize.resolve();
  await completeCommands(1);
  expect(of("write")).toEqual([{ threadId, terminalId: "term-1", data: "typed" }]);
  latestResize.resolve();
  await written.promise;
  expect(commandWidths).toEqual([100]);
  expect(of("write")).toEqual([
    { threadId, terminalId: "term-1", data: "typed" },
    { threadId, terminalId: "term-1", data: "stty size\r" },
  ]);
  expect(calls.map((call) => call.command)).toEqual(["resize", "resize", "write", "write"]);
});

it.each(["failed resize", "starting snapshot", "unmeasured grid"] as const)(
  "keeps launch input pending after a %s until a running shell is successfully resized",
  async (scenario) => {
    let failResize = scenario === "failed resize";
    const written = Promise.withResolvers<void>();
    const { session, attached, emit, mount, of, completeCommands } = setup({
      initialInput: "pnpm dev\r",
      resizeFailure: () => failResize,
      beforeCommand: async (name, input) => {
        if (name === "write" && "data" in input && input.data === "pnpm dev\r") written.resolve();
      },
    });
    // The seeded grid is 120x40; only "unmeasured grid" never hears from the surface.
    if (scenario !== "unmeasured grid") session.reportGridSize({ cols: 120, rows: 40 });
    mount(attached);
    emit({ status: scenario === "starting snapshot" ? "starting" : "running", version: 1 });
    await completeCommands();
    expect(of("write")).toEqual([{ threadId, terminalId: "term-1", data: "typed" }]);
    // A failed resize is sent again once, and the retry fails too.
    expect(of("resize")).toHaveLength(
      { "failed resize": 2, "starting snapshot": 0, "unmeasured grid": 1 }[scenario],
    );

    failResize = false;
    session.reportGridSize(
      scenario === "unmeasured grid" ? { cols: 120, rows: 40 } : { cols: 100, rows: 30 },
    );
    emit({ status: "running", version: 2 });
    await written.promise;
    emit({ status: "running", version: 3 });
    await completeCommands();
    expect(of("write")).toEqual([
      { threadId, terminalId: "term-1", data: "typed" },
      { threadId, terminalId: "term-1", data: "pnpm dev\r" },
      { threadId, terminalId: "term-1", data: "typed" },
    ]);
  },
);

it("closes and reports a shell that exits while attached", () => {
  const { attached, emit, mount, of, exits, live } = setup();
  mount(attached);
  emit({ status: "running", version: 1, lifecycleVersion: 0 });
  emit({ status: "exited", version: 2 });
  expect(of("close")).toEqual([{ threadId, terminalId: "term-1" }]);
  expect(of("open")).toEqual([]);
  expect(exits).toHaveLength(1);
  expect(live).toEqual([true, false]);
});

it("does not reopen an ended shell after a viewer is granted operate", () => {
  const { attached, flush, access, emit, observe, mount, of } = setup();
  access.canOperate = false;
  const unmountViewer = mount({ kind: "observing" });
  observe({ status: "exited", version: 1 });
  access.canOperate = true;
  unmountViewer();
  flush();
  mount(attached);
  emit({ status: "exited", version: 1 });
  expect(of("open")).toEqual([]);
});

it("does not reopen on grant when the viewer had no snapshot yet", () => {
  const { attached, flush, access, emit, mount, of } = setup();
  access.canOperate = false;
  const unmountViewer = mount({ kind: "observing" });
  access.canOperate = true;
  unmountViewer();
  flush();
  mount(attached);
  emit({ status: "exited", version: 1 });
  expect(of("open")).toEqual([]);
});

it("leaves a shell that exited after operate was revoked mid-run", () => {
  const { attached, flush, access, detach, emit, mount, of, exits } = setup();
  const unmountAttached = mount(attached);
  emit({ status: "running", version: 1 });
  access.canOperate = false;
  unmountAttached();
  flush();
  detach();
  access.canOperate = true;
  mount(attached);
  emit({ status: "exited", version: 2 });
  expect(of("open")).toEqual([]);
  expect(of("close")).toEqual([]);
  expect(exits).toEqual([]);
});

it("reopens instead of closing a shell that ended while detached", () => {
  const { attached, flush, detach, emit, mount, of, exits } = setup();
  const unmountAttached = mount(attached);
  emit({ status: "running", version: 1 });
  unmountAttached();
  flush();
  detach();
  mount(attached);
  emit({ status: "exited", version: 2 });
  expect(of("close")).toEqual([]);
  expect(exits).toEqual([]);
  expect(of("open")).toHaveLength(1);
});

it("keeps one attached driver, so a remount before release keeps its state", () => {
  const { session, attached, flush, emit, mount, of, exits } = setup();
  const driver = session.driver(attached);
  expect(session.driver({ ...attached })).toBe(driver);
  const unmountFirst = mount(attached);
  emit({ status: "running", version: 1 });
  // A brief disconnect unmounts and remounts the driver before its release runs.
  unmountFirst();
  mount(attached);
  flush();
  emit({ status: "exited", version: 2 });
  expect(of("close")).toHaveLength(1);
  expect(exits).toHaveLength(1);
});

import {
  DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
  type TerminalAttachInput,
  type TerminalAttachStreamEvent,
  type TerminalMetadataStreamEvent,
  type TerminalSummary,
} from "@exodus/contracts/workspace";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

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
  selectEnvironmentQueryData,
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

effectIt.effect(
  "terminal metadata retains known sessions until a new snapshot and keeps the manager identity",
  () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.void);
      const started = yield* Queue.unbounded<void>();
      const events = yield* Queue.unbounded<TerminalMetadataStreamEvent>();
      const receivedCheckout = yield* Deferred.make<void>();
      const receivedEmpty = yield* Deferred.make<void>();
      const checkout: TerminalSummary = {
        threadId: "thread-1",
        terminalId: "terminal-1",
        cwd: "/repo/root/packages/app",
        worktreePath: null,
        status: "running",
        pid: 123,
        exitCode: null,
        exitSignal: null,
        hasRunningSubprocess: false,
        label: "Terminal 1",
        updatedAt: "2026-04-01T00:00:00.000Z",
      };
      const client = {
        [WS_METHODS.subscribeTerminalMetadata]: () =>
          Stream.fromEffect(Queue.offer(started, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.fromQueue(events)),
          ),
      } as unknown as RpcSession.RpcSession["client"];
      const session = { ...QUERY_RPC_SESSION, client };
      yield* SubscriptionRef.set(harness.supervisorSession, Option.some(session));
      const atoms = createTerminalEnvironmentAtoms(harness.runtime);
      const target = { environmentId: QUERY_ENVIRONMENT.environmentId, input: null };
      const atom = atoms.metadata(target);
      const feed = atoms.metadataFeed(target);
      const registry = AtomRegistry.make();
      const observed: Array<ReadonlyArray<TerminalSummary>> = [];
      const unsubscribe = registry.subscribe(
        atom,
        (result) => {
          if (!AsyncResult.isSuccess(result)) return;
          observed.push(result.value);
          if (result.value.length > 0) Deferred.doneUnsafe(receivedCheckout, Exit.void);
          else Deferred.doneUnsafe(receivedEmpty, Exit.void);
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribe();
          registry.dispose();
        }),
      );

      yield* Queue.take(started);
      expect(selectEnvironmentQueryData(registry.get(atom))).toBeNull();
      expect(observed).toEqual([]);

      yield* Queue.offer(events, {
        type: "snapshot",
        terminals: [checkout],
        managerId: "manager-1",
      });
      yield* Deferred.await(receivedCheckout);
      expect(selectEnvironmentQueryData(registry.get(atom))).toEqual([checkout]);
      const initialSnapshotId = selectEnvironmentQueryData(registry.get(feed))?.snapshotId;
      expect(initialSnapshotId).toBe("manager-1");

      yield* SubscriptionRef.set(harness.supervisorSession, Option.some({ ...session }));
      yield* Queue.take(started);
      expect(selectEnvironmentQueryData(registry.get(atom))).toEqual([checkout]);

      yield* SubscriptionRef.update(harness.streamGeneration, (generation) => generation + 1);
      yield* Queue.take(started);
      expect(selectEnvironmentQueryData(registry.get(atom))).toEqual([checkout]);

      yield* Queue.offer(events, { type: "snapshot", terminals: [], managerId: "manager-1" });
      yield* Deferred.await(receivedEmpty);
      expect(selectEnvironmentQueryData(registry.get(atom))).toEqual([]);
      expect(selectEnvironmentQueryData(registry.get(feed))?.snapshotId).toBe(initialSnapshotId);
    }),
);

effectIt.effect("terminal attach resubscribes with resume only after the stream replied", () =>
  Effect.gen(function* () {
    const harness = yield* makeEnvironmentQueryHarness(Effect.void);
    const inputs = yield* Queue.unbounded<TerminalAttachInput>();
    const events = yield* Queue.unbounded<TerminalAttachStreamEvent>();
    const received = yield* Deferred.make<void>();
    const client = {
      [WS_METHODS.terminalAttach]: (input: TerminalAttachInput) =>
        Stream.fromEffect(Queue.offer(inputs, input)).pipe(
          Stream.drain,
          Stream.concat(Stream.fromQueue(events)),
        ),
    } as unknown as RpcSession.RpcSession["client"];
    const firstSession = { ...QUERY_RPC_SESSION, client };
    yield* SubscriptionRef.set(harness.supervisorSession, Option.some(firstSession));
    const input = {
      threadId: "thread-1",
      terminalId: "terminal-1",
      cwd: "/tmp/project",
      restartIfNotRunning: true,
    };
    const sent = { ...input, maxHistoryBytes: DEFAULT_MAX_TERMINAL_BUFFER_BYTES };
    const atoms = createTerminalEnvironmentAtoms(harness.runtime);
    const registry = AtomRegistry.make();
    const atom = atoms.attach({ environmentId: QUERY_ENVIRONMENT.environmentId, input });
    const unmount = registry.subscribe(
      atom,
      (result) => {
        if (AsyncResult.isSuccess(result) && result.value.version > 0) {
          Deferred.doneUnsafe(received, Exit.void);
        }
      },
      { immediate: true },
    );
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unmount();
        registry.dispose();
      }),
    );

    expect(yield* Queue.take(inputs)).toEqual(sent);
    yield* SubscriptionRef.set(harness.supervisorSession, Option.some({ ...firstSession }));
    expect(yield* Queue.take(inputs)).toEqual(sent);
    yield* Queue.offer(events, {
      type: "closed",
      threadId: input.threadId,
      terminalId: input.terminalId,
    });
    yield* Deferred.await(received);

    yield* SubscriptionRef.set(harness.supervisorSession, Option.some({ ...firstSession }));
    expect(yield* Queue.take(inputs)).toEqual({ ...sent, resume: true });
    // Catalog replacements rerun the same stream through followStream's switchMap.
    yield* SubscriptionRef.update(harness.streamGeneration, (generation) => generation + 1);
    expect(yield* Queue.take(inputs)).toEqual({ ...sent, resume: true });

    unmount();
    registry.dispose();
    const remountedRegistry = AtomRegistry.make();
    const remount = remountedRegistry.subscribe(atom, () => {}, { immediate: true });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        remount();
        remountedRegistry.dispose();
      }),
    );
    expect(yield* Queue.take(inputs)).toEqual(sent);
  }),
);

// The server sizes a shared PTY to every attached viewer, so a lingering attach pins its grid.
effectIt.effect("terminal attach detaches as soon as its last viewer leaves", () =>
  Effect.gen(function* () {
    const harness = yield* makeEnvironmentQueryHarness(Effect.void);
    const attached = yield* Deferred.make<void>();
    const detached = yield* Deferred.make<void>();
    const client = {
      [WS_METHODS.terminalAttach]: () =>
        Stream.fromEffect(Deferred.succeed(attached, undefined)).pipe(
          Stream.drain,
          Stream.concat(Stream.never),
          Stream.ensuring(Deferred.succeed(detached, undefined)),
        ),
    } as unknown as RpcSession.RpcSession["client"];
    yield* SubscriptionRef.set(
      harness.supervisorSession,
      Option.some({ ...QUERY_RPC_SESSION, client }),
    );
    const atoms = createTerminalEnvironmentAtoms(harness.runtime);
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    const unsubscribe = registry.subscribe(
      atoms.attach({
        environmentId: QUERY_ENVIRONMENT.environmentId,
        input: { threadId: "thread-1", terminalId: "terminal-1", cwd: "/tmp/project" },
      }),
      () => {},
      { immediate: true },
    );
    yield* Deferred.await(attached);

    unsubscribe();
    yield* Deferred.await(detached);
  }),
);

function makeTestAbortController() {
  return new AbortController();
}

effectIt.effect(
  "terminal observe drops the synthetic closed scan seed until the server emits",
  () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.void);
      const events = yield* Queue.unbounded<TerminalAttachStreamEvent>();
      const subscribed = yield* Deferred.make<void>();
      const received = yield* Deferred.make<TerminalBufferState>();
      const client = {
        [WS_METHODS.terminalObserve]: () =>
          Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.fromQueue(events)),
          ),
      } as unknown as RpcSession.RpcSession["client"];
      yield* SubscriptionRef.set(
        harness.supervisorSession,
        Option.some({ ...QUERY_RPC_SESSION, client }),
      );
      const atoms = createTerminalEnvironmentAtoms(harness.runtime);
      const registry = AtomRegistry.make();
      const atom = atoms.observe({
        environmentId: QUERY_ENVIRONMENT.environmentId,
        input: { threadId: ThreadId.make("thread-1"), terminalId: "terminal-1" },
      });
      const seen: Array<AsyncResult.AsyncResult<TerminalBufferState, unknown>> = [];
      const unmount = registry.subscribe(
        atom,
        (result) => {
          seen.push(result);
          if (AsyncResult.isSuccess(result) && result.value.version > 0) {
            Deferred.doneUnsafe(received, Exit.succeed(result.value));
          }
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unmount();
          registry.dispose();
        }),
      );

      yield* Deferred.await(subscribed);
      expect(
        seen.some((result) => AsyncResult.isSuccess(result) && result.value.version === 0),
      ).toBe(false);

      yield* Queue.offer(events, {
        type: "snapshot",
        snapshot: {
          threadId: ThreadId.make("thread-1"),
          terminalId: "terminal-1",
          cwd: "/tmp/project",
          worktreePath: null,
          label: "Terminal 1",
          status: "running",
          pid: 123,
          history: "",
          exitCode: null,
          exitSignal: null,
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      });
      const buffer = yield* Deferred.await(received);
      expect(buffer.status).toBe("running");
      expect(buffer.version).toBe(1);
    }),
);

effectIt.effect(
  "terminal observeSnapshot resolves one-shot for a live session and detaches without hanging",
  () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.void);
      const detached = yield* Deferred.make<void>();
      const client = {
        [WS_METHODS.terminalObserve]: () =>
          Stream.make({
            type: "snapshot" as const,
            snapshot: {
              threadId: ThreadId.make("thread-1"),
              terminalId: "terminal-live",
              cwd: "/tmp/project",
              worktreePath: null,
              label: "Terminal 1",
              status: "running" as const,
              pid: 456,
              history: "hello",
              exitCode: null,
              exitSignal: null,
              updatedAt: "2026-12-24T00:00:00.000Z",
            },
          }).pipe(
            Stream.concat(Stream.never),
            Stream.ensuring(Deferred.succeed(detached, undefined)),
          ),
      } as unknown as RpcSession.RpcSession["client"];
      yield* SubscriptionRef.set(
        harness.supervisorSession,
        Option.some({ ...QUERY_RPC_SESSION, client }),
      );
      const atoms = createTerminalEnvironmentAtoms(harness.runtime);
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const result = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          atoms.observeSnapshot,
          {
            environmentId: QUERY_ENVIRONMENT.environmentId,
            input: { threadId: ThreadId.make("thread-1"), terminalId: "terminal-live" },
          },
          { reportFailure: false },
        ),
      );
      expect(result._tag).toBe("Success");
      if (result._tag === "Success") {
        expect(result.value.status).toBe("running");
        expect(result.value.version).toBe(1);
      }
      yield* Deferred.await(detached);
    }),
);

effectIt.effect(
  "terminal observeSnapshot reports TerminalSessionLookupError, empty stream seed, and AbortSignal cancellation",
  () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.void);
      const subscribedHang = yield* Deferred.make<void>();
      const detachedHang = yield* Deferred.make<void>();
      const client = {
        [WS_METHODS.terminalObserve]: (input: { readonly terminalId: string }) => {
          if (input.terminalId === "missing") {
            return Stream.fail(
              new TerminalSessionLookupError({
                threadId: "thread-1",
                terminalId: "missing",
              }),
            );
          }
          if (input.terminalId === "empty") {
            return Stream.empty;
          }
          return Stream.fromEffect(Deferred.succeed(subscribedHang, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.never),
            Stream.ensuring(Deferred.succeed(detachedHang, undefined)),
          );
        },
      } as unknown as RpcSession.RpcSession["client"];
      yield* SubscriptionRef.set(
        harness.supervisorSession,
        Option.some({ ...QUERY_RPC_SESSION, client }),
      );
      const atoms = createTerminalEnvironmentAtoms(harness.runtime);
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

      const missingResult = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          atoms.observeSnapshot,
          {
            environmentId: QUERY_ENVIRONMENT.environmentId,
            input: { threadId: ThreadId.make("thread-1"), terminalId: "missing" },
          },
          { reportFailure: false },
        ),
      );
      expect(missingResult._tag).toBe("Failure");

      const emptyResult = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          atoms.observeSnapshot,
          {
            environmentId: QUERY_ENVIRONMENT.environmentId,
            input: { threadId: ThreadId.make("thread-1"), terminalId: "empty" },
          },
          { reportFailure: false },
        ),
      );
      expect(emptyResult._tag).toBe("Success");
      if (emptyResult._tag === "Success") {
        expect(emptyResult.value.version).toBe(0);
      }

      const controller = makeTestAbortController();
      const hangPromise = runAtomCommand(
        registry,
        atoms.observeSnapshot,
        {
          environmentId: QUERY_ENVIRONMENT.environmentId,
          input: { threadId: ThreadId.make("thread-1"), terminalId: "hang" },
        },
        { reportFailure: false, signal: controller.signal },
      );
      yield* Deferred.await(subscribedHang);
      controller.abort();
      const abortedResult = yield* Effect.promise(() => hangPromise);
      expect(abortedResult._tag).toBe("Failure");
      yield* Deferred.await(detachedHang);
    }),
);
