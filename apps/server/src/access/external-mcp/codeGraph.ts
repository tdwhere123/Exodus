// @effect-diagnostics nodeBuiltinImport:off -- the managed local transport pins real paths and creates an empty process home.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { canonicalJsonDigest } from "../../protocol/command/CommandReceipts.ts";

const unavailable = "unavailable" as const;
const denied = "not_granted" as const;
const name = "codegraph_explore";
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const session = Effect.fn("CodeGraph.session")(function* (
  root: string,
  live: Effect.Effect<boolean>,
) {
  const command = yield* Config.String("EXODUS_CODEGRAPH_BINARY");
  if (
    !NodePath.isAbsolute(command) ||
    !NodePath.isAbsolute(root) ||
    root === NodePath.parse(root).root
  )
    return yield* Effect.fail(unavailable);
  const binary = yield* Effect.tryPromise({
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
  const home = yield* Effect.acquireRelease(
    Effect.tryPromise({
      catch: () => unavailable,
      try: () => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-codegraph-")),
    }),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
  const transport = new StdioTransport({
    command: binary,
    args: ["serve", "--mcp", "--no-watch", "--no-telemetry", "--path", root],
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
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => new McpClient({ name: "exodus", version: "1", requestTimeoutMs: 10000 })),
    (c) => Effect.promise(() => c.close()),
  );
  if (!(yield* live)) return yield* Effect.fail(denied);
  const { serverInfo } = yield* Effect.tryPromise({
    catch: () => unavailable,
    try: () => client.connect(transport),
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
export const discoverGraph = Effect.fn("CodeGraph.discover")(
  function* (root: string, live: Effect.Effect<boolean>) {
    const { tool, signature } = yield* session(root, live);
    return [
      {
        name,
        signature,
        description: tool.description?.slice(0, 512) ?? "Explore code in this project",
      },
    ];
  },
  Effect.scoped,
  Effect.timeout(20000),
  Effect.mapError(() => unavailable),
);
export const useGraph = Effect.fn("CodeGraph.use")(
  function* (
    root: string,
    live: Effect.Effect<boolean>,
    signature: string,
    call?: { args: Record<string, Schema.Json>; claim: Effect.Effect<boolean> },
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
      return yield* Effect.fail("invalid_request" as const);
    const current = yield* session(root, live);
    if (current.signature !== signature) return yield* Effect.fail(unavailable);
    if (!call)
      return {
        isError: false,
        untrustedData: yield* encode({
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
          additionalProperties: false,
        }),
      };
    if (!(yield* live)) return yield* Effect.fail(denied);
    if (!(yield* call.claim)) return yield* Effect.fail("already_requested" as const);
    const result = yield* Effect.tryPromise({
      catch: () => unavailable,
      try: (signal) =>
        current.client.callTool(name, { query: call.args.query, projectPath: root }, { signal }),
    });
    const text = result.content.flatMap((item) => (item.type === "text" ? [item.text] : []));
    const untrustedData = yield* encode({
      text,
      omittedNonText: result.content.length - text.length,
      structuredContent: null,
    });
    if (new TextEncoder().encode(untrustedData).length > 65536)
      return yield* Effect.fail(unavailable);
    return { isError: result.isError === true, untrustedData };
  },
  Effect.scoped,
  Effect.timeout(20000),
  Effect.mapError((error) =>
    error === denied || error === "invalid_request" || error === "already_requested"
      ? error
      : unavailable,
  ),
);
