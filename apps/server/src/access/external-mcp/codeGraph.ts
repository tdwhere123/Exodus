// @effect-diagnostics nodeBuiltinImport:off -- the managed local transport pins real paths and creates an empty process home.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { McpClient, StdioTransport, type McpTransport } from "@earendil-works/pi-mcp";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";

const unavailable = "unavailable" as const;
const denied = "not_granted" as const;
const invalid = "invalid_request" as const;
const repeated = "already_requested" as const;
const name = "codegraph_explore";
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

type CodeGraphError = typeof unavailable | typeof denied | typeof invalid | typeof repeated;

const isCodeGraphError = (error: unknown): error is CodeGraphError =>
  error === denied || error === invalid || error === repeated || error === unavailable;

export interface CodeGraphManagedLaunch {
  readonly command: (executable: string, args: ReadonlyArray<string>) => ReadonlyArray<string>;
  readonly confirm: (expectedPid?: number) => Effect.Effect<void, unknown>;
  readonly supervise: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, unknown, R>;
}

export type PrepareCodeGraphLaunch = (input: {
  readonly cwd: string;
  readonly runId: string;
}) => Effect.Effect<CodeGraphManagedLaunch, unknown, Scope.Scope>;

/** Host-provided managed launch hook for stdio CodeGraph subprocesses. */
export class CodeGraphManagedLaunchPort extends Context.Reference<
  PrepareCodeGraphLaunch | undefined
>("@exodus/server/access/external-mcp/codeGraph/CodeGraphManagedLaunchPort", {
  defaultValue: () => undefined,
}) {}

const resolveTrustedBinary = Effect.fn("CodeGraph.resolveTrustedBinary")(function* (root: string) {
  const command = yield* Config.String("EXODUS_CODEGRAPH_BINARY").pipe(
    Effect.mapError(() => unavailable),
  );
  if (
    !NodePath.isAbsolute(command) ||
    !NodePath.isAbsolute(root) ||
    root === NodePath.parse(root).root
  )
    return yield* Effect.fail(unavailable);
  return yield* Effect.tryPromise({
    catch: () => unavailable,
    try: async () => {
      if (
        (await NodeFSP.realpath(root)) !== root ||
        (await NodeFSP.realpath(NodePath.join(root, ".codegraph"))) !==
          NodePath.join(root, ".codegraph")
      )
        throw new Error("Expected an indexed project root");
      return NodeFSP.realpath(command);
    },
  });
});

const connectSession = Effect.fn("CodeGraph.connectSession")(function* (
  binary: string,
  root: string,
  live: Effect.Effect<boolean>,
  managed: CodeGraphManagedLaunch | undefined,
) {
  const home = yield* Effect.acquireRelease(
    Effect.tryPromise({
      catch: () => unavailable,
      try: () => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-codegraph-")),
    }),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
  const baseArgs = ["serve", "--mcp", "--no-watch", "--no-telemetry", "--path", root];
  const [spawnCommand, ...spawnArgs] = managed
    ? managed.command(binary, baseArgs)
    : [binary, ...baseArgs];
  if (!spawnCommand) return yield* Effect.fail(unavailable);
  const transport = new StdioTransport({
    command: spawnCommand,
    args: spawnArgs,
    cwd: root,
    inheritEnv: false,
    env: {
      HOME: home,
      TMPDIR: home,
      PATH: "/usr/bin:/bin",
      CODEGRAPH_TELEMETRY: "0",
      CODEGRAPH_NO_DAEMON: "1",
      CODEGRAPH_NO_UPDATE_CHECK: "1",
    },
    maxMessageBytes: 524288,
    maxStderrBytes: 8192,
  });
  // Share one close promise so abort and scope finalizers both wait for child exit before cleanup.
  let closing: Promise<void> | undefined;
  const closeTransport = () => (closing ??= transport.close());
  const started = yield* Effect.acquireRelease(
    Effect.tryPromise({
      catch: () => unavailable,
      try: () => transport.start().then(() => transport),
    }),
    () => Effect.promise(closeTransport),
  );
  if (managed) {
    const exited = yield* Deferred.make<never, typeof unavailable>();
    const stopWatch = started.onClose(() => {
      Deferred.doneUnsafe(exited, Exit.fail(unavailable));
    });
    yield* Effect.gen(function* () {
      const pid = started.pid;
      if (pid === undefined) return yield* Effect.fail(unavailable);
      yield* Effect.raceFirst(
        managed.confirm(pid).pipe(Effect.mapError(() => unavailable)),
        Deferred.await(exited),
      );
    }).pipe(Effect.ensuring(Effect.sync(stopWatch)));
  }
  if (!(yield* live)) return yield* Effect.fail(denied);
  if (started.pid === undefined) return yield* Effect.fail(unavailable);
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => new McpClient({ name: "exodus", version: "1", requestTimeoutMs: 10000 })),
    (c) => Effect.promise(() => c.close()),
  );
  const attached: McpTransport = {
    start: async () => {},
    send: (message, options) => started.send(message, options),
    close: closeTransport,
    onMessage: (listener) => started.onMessage(listener),
    onError: (listener) => started.onError(listener),
    onClose: (listener) => started.onClose(listener),
  };
  const { serverInfo } = yield* Effect.tryPromise({
    catch: () => unavailable,
    try: (signal) => {
      const abort = () => {
        void client.close().catch(() => {});
      };
      signal.addEventListener("abort", abort, { once: true });
      return client.connect(attached).finally(() => signal.removeEventListener("abort", abort));
    },
  });
  if (serverInfo.name !== "codegraph" || serverInfo.version !== "1.6.4")
    return yield* Effect.fail(unavailable);
  const list = yield* Effect.tryPromise({
    catch: () => unavailable,
    try: (signal) => client.listTools({ signal }),
  });
  const tools = list.filter((tool) => tool.name === name);
  const tool = tools[0];
  if (!tool || tools.length !== 1) return yield* Effect.fail(unavailable);
  const signature = canonicalJsonDigest([binary, serverInfo.version, root, tool]);
  return { client, tool, signature };
});

const withManagedSession = Effect.fn("CodeGraph.session")(function* <A>(
  root: string,
  runId: string,
  live: Effect.Effect<boolean>,
  body: (
    current: Effect.Success<ReturnType<typeof connectSession>>,
  ) => Effect.Effect<A, CodeGraphError>,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const binary = yield* resolveTrustedBinary(root);
      if (!(yield* live)) return yield* Effect.fail(denied);
      const prepareLaunch = yield* CodeGraphManagedLaunchPort;
      const managed = prepareLaunch
        ? yield* prepareLaunch({ cwd: root, runId }).pipe(Effect.mapError(() => unavailable))
        : undefined;
      if (managed && !(yield* live)) return yield* Effect.fail(denied);
      // Close the child process and temporary home inside supervision so finish drains an exited group.
      const work = Effect.scoped(
        Effect.gen(function* () {
          const current = yield* connectSession(binary, root, live, managed);
          return yield* body(current);
        }),
      );
      return yield* managed
        ? managed
            .supervise(work)
            .pipe(
              Effect.mapError((error): CodeGraphError =>
                isCodeGraphError(error) ? error : unavailable,
              ),
            )
        : work;
    }),
  );
});

export const discoverGraph = Effect.fn("CodeGraph.discover")(
  function* (
    root: string,
    live: Effect.Effect<boolean>,
    runId = "external-mcp:codegraph:discover",
  ) {
    return yield* withManagedSession(root, runId, live, ({ tool, signature }) =>
      Effect.succeed([
        {
          name,
          signature,
          description: tool.description?.slice(0, 512) ?? "",
        },
      ]),
    );
  },
  Effect.timeout(20000),
  Effect.mapError(() => unavailable),
);

export const useGraph = Effect.fn("CodeGraph.use")(
  function* (
    root: string,
    live: Effect.Effect<boolean>,
    signature: string,
    call?: { args: Record<string, Schema.Json>; claim: Effect.Effect<boolean> },
    runId = "external-mcp:codegraph:use",
  ) {
    const args = call?.args;
    if (
      args &&
      (typeof args.query !== "string" ||
        !args.query.trim() ||
        args.query.length > 2048 ||
        Object.keys(args).some((k) => k !== "query" && k !== "projectPath") ||
        (args.projectPath !== undefined && args.projectPath !== root))
    )
      return yield* Effect.fail(invalid);
    return yield* withManagedSession(root, runId, live, (current) =>
      Effect.gen(function* () {
        if (current.signature !== signature) return yield* Effect.fail(unavailable);
        if (!call)
          return {
            isError: false,
            untrustedData: yield* encode({
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
              additionalProperties: false,
            }).pipe(Effect.mapError(() => unavailable)),
          };
        if (!(yield* live)) return yield* Effect.fail(denied);
        if (!(yield* call.claim)) return yield* Effect.fail(repeated);
        const result = yield* Effect.tryPromise({
          catch: () => unavailable,
          try: (signal) =>
            current.client.callTool(
              name,
              { query: call.args.query, projectPath: root },
              { signal },
            ),
        });
        const text = result.content.flatMap((item) => (item.type === "text" ? [item.text] : []));
        const untrustedData = yield* encode({
          text,
          omittedNonText: result.content.length - text.length,
          structuredContent: null,
        }).pipe(Effect.mapError(() => unavailable));
        if (new TextEncoder().encode(untrustedData).length > 65536)
          return yield* Effect.fail(unavailable);
        return { isError: result.isError === true, untrustedData };
      }),
    );
  },
  Effect.timeout(20000),
  Effect.mapError((error) =>
    error === denied || error === invalid || error === repeated ? error : unavailable,
  ),
);
