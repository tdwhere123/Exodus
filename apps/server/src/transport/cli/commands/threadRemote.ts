import {
  OrchestratorMcpFailure,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadWaitResult,
  type OrchestratorMcpThreadDetail,
  type OrchestratorMcpThreadRun,
  type OrchestratorMcpThreadStatus,
  type OrchestratorMcpThreadTimelineItem,
} from "@exodus/contracts/protocol/mcp";
import { ThreadId, type RunId } from "@exodus/contracts/protocol/identity";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { GlobalFlag } from "effect/cli";

import * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { mcpToolSession, type McpToolSession } from "../../mcp/server/McpToolSession.ts";
import { readLiveServerRuntimeState } from "../../../platform/lifecycle/serverRuntimeState.ts";
import { resolveCliAuthConfig } from "../runtime/config.ts";

import {
  THREAD_WAIT_SLICE_MS,
  THREAD_WAIT_WAKE_GRACE_MS,
  THREAD_WAIT_WAKE_POLL_MS,
} from "../../mcp/orchestrator/threadControl.ts";
import {
  THREAD_READ_PAGE_ITEM_MAX_CHARS,
  THREAD_READ_PAGE_LIMIT,
} from "../../mcp/orchestrator/threadTimeline.ts";

export class ThreadServerNotRunningError extends Schema.TaggedError<ThreadServerNotRunningError>()(
  "ThreadServerNotRunningError",
  { baseDir: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return `No running T3 Code server uses ${this.baseDir}. Start T3 Code, then retry.`;
  }
}

export class ThreadServerUnreachableError extends Schema.TaggedError<ThreadServerUnreachableError>()(
  "ThreadServerUnreachableError",
  { origin: Schema.String, cause: Schema.Defect() },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    const reason = this.cause instanceof Error ? ` ${this.cause.message}` : "";
    return `Could not reach the T3 Code server at ${this.origin}.${reason}`;
  }
}

export class ThreadToolFailedError extends Schema.TaggedError<ThreadToolFailedError>()(
  "ThreadToolFailedError",
  { tool: Schema.String, detail: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

/** The server answered that it has no such tool: it predates the tool, or hides it from this session. */
class ThreadToolMissingError extends Schema.TaggedError<ThreadToolMissingError>()(
  "ThreadToolMissingError",
  { tool: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return `This T3 Code server has no ${this.tool} tool. Update T3 Code, then retry.`;
  }
}

export class ThreadUsageError extends Schema.TaggedError<ThreadUsageError>()("ThreadUsageError", {
  detail: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

export class ThreadProjectNotFoundError extends Schema.TaggedError<ThreadProjectNotFoundError>()(
  "ThreadProjectNotFoundError",
  { identifier: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return `No T3 Code project matches '${this.identifier}'. Pass a project id or a path inside a project.`;
  }
}

/** Exit code 2 lets a script tell "needs a human" apart from a failed run. */
export class ThreadNeedsInputError extends Schema.TaggedError<ThreadNeedsInputError>()(
  "ThreadNeedsInputError",
  { threadId: ThreadId },
) {
  override readonly [Runtime.errorReported] = false;
  override readonly [Runtime.errorExitCode] = 2;

  override get message(): string {
    return `Thread ${this.threadId} is waiting for an answer. Open it in T3 Code to respond.`;
  }
}

export class ThreadRunEndedError extends Schema.TaggedError<ThreadRunEndedError>()(
  "ThreadRunEndedError",
  { threadId: ThreadId, status: Schema.String, error: Schema.optional(Schema.String) },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    const reason = this.error === undefined ? "." : `: ${this.error}`;
    return `Thread ${this.threadId} stopped with status ${this.status}${reason}`;
  }
}

const ThreadCliError = Schema.Union([
  ThreadServerNotRunningError,
  ThreadServerUnreachableError,
  ThreadToolFailedError,
  ThreadToolMissingError,
  ThreadUsageError,
  ThreadProjectNotFoundError,
  ThreadNeedsInputError,
  ThreadRunEndedError,
]);
const isThreadCliError = Schema.is(ThreadCliError);

/**
 * These errors are expected outcomes for a script, so they print as one line
 * on stderr instead of the runtime's logged stack trace.
 */
export const reportThreadErrors = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) =>
      isThreadCliError(error) ? Console.error(error.message) : Effect.void,
    ),
  );

const decodeFailureText = Schema.decodeUnknownOption(Schema.fromJsonString(OrchestratorMcpFailure));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const printJson = (value: unknown) => Console.log(encodeJson(value));

const ToolResult = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Unknown),
  content: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
  ),
});

const decodeToolResult = Schema.decodeUnknownEffect(ToolResult);

const toolFailureDetail = (result: typeof ToolResult.Type) => {
  const text = result.content?.find((part) => part.text !== undefined)?.text ?? "";
  return Option.match(decodeFailureText(text), {
    onNone: () => text || "The tool call failed.",
    onSome: (failure) => failure.message,
  });
};

/** JSON-RPC's invalid params: the arguments failed the tool's schema. */
const INVALID_PARAMS = -32602;
const rpcErrorDetail = (error: { readonly code: number; readonly message: string }) => {
  const message = error.message.replaceAll(/\s*\n\s*/g, " ");
  return error.code === INVALID_PARAMS
    ? `The server refused the arguments: ${message}`
    : `The server refused the request: ${message}`;
};

const makeThreadTools = (session: McpToolSession, origin: string) => {
  const unexpected = (tool: string) =>
    new ThreadToolFailedError({
      tool,
      detail: `The server sent an unexpected ${tool} result. Update the t3 CLI to match the server.`,
    });
  return {
    call: Effect.fn("cli.thread.callTool")(function* <S extends Schema.Decoder<unknown>>(
      tool: string,
      args: Readonly<Record<string, unknown>>,
      schema: S,
    ): Effect.fn.Return<
      S["Type"],
      ThreadServerUnreachableError | ThreadToolFailedError | ThreadToolMissingError
    > {
      const raw = yield* session.call(tool, args).pipe(
        Effect.mapError((cause) =>
          cause.rpcError === undefined
            ? new ThreadServerUnreachableError({ origin, cause })
            : // Effect's MCP server words an unknown or hidden tool exactly this way.
              cause.rpcError.code === -32602 &&
                cause.rpcError.message === `Tool '${tool}' not found`
              ? new ThreadToolMissingError({ tool })
              : new ThreadToolFailedError({ tool, detail: rpcErrorDetail(cause.rpcError) }),
        ),
      );
      const result = yield* decodeToolResult(raw).pipe(Effect.mapError(() => unexpected(tool)));
      if (result.isError === true) {
        return yield* new ThreadToolFailedError({ tool, detail: toolFailureDetail(result) });
      }
      return yield* Schema.decodeUnknownEffect(schema)(result.structuredContent).pipe(
        Effect.mapError(() => unexpected(tool)),
      );
    }),
  };
};
export type ThreadTools = ReturnType<typeof makeThreadTools>;

/**
 * Signs in as a short-lived MCP client of the running server, the same way an
 * outside agent does, and revokes that session when the command ends.
 */
export const withThreadTools = Effect.fn("cli.thread.withThreadTools")(function* <A, E, R>(
  flags: {
    readonly baseDir: Option.Option<string>;
    readonly json: boolean;
    readonly clientLabel?: string;
  },
  run: (tools: ThreadTools) => Effect.Effect<A, E, R>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, { quietLogs: flags.json });
  const minimumLogLevel = flags.json ? "Error" : config.logLevel;
  return yield* Effect.gen(function* () {
    const runtimeState = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
    if (Option.isNone(runtimeState)) {
      return yield* new ThreadServerNotRunningError({ baseDir: config.baseDir });
    }
    const origin = runtimeState.value.origin;
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const issued = yield* Effect.acquireRelease(
      environmentAuth.issueMcpClientSession({
        label: flags.clientLabel ?? "t3 thread cli",
        // The CLI runs as the machine's owner. New threads still start at
        // the project's default mode, never at this ceiling by default.
        access: "full-access",
        peerLink: false,
        client: { deviceType: "bot" },
      }),
      (session) =>
        environmentAuth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
    );
    const session = yield* mcpToolSession({
      endpoint: new URL("/mcp", origin).href,
      authorization: `Bearer ${issued.token}`,
      clientName: "t3-thread-cli",
    }).pipe(Effect.mapError((cause) => new ThreadServerUnreachableError({ origin, cause })));
    return yield* run(makeThreadTools(session, origin));
  }).pipe(
    Effect.scoped,
    Effect.provideService(References.MinimumLogLevel, minimumLogLevel),
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, minimumLogLevel)),
      ),
    ),
  );
});

const TERMINAL_RUN_STATUSES = new Set<OrchestratorMcpThreadRun["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

/** Every item on a timeline view, oldest first. */
const readTimeline = Effect.fn("cli.thread.readTimeline")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  view: "messages" | "activity",
) {
  const items: Array<OrchestratorMcpThreadTimelineItem> = [];
  let afterPosition: number | undefined;
  let page: OrchestratorMcpThreadReadResult;
  do {
    page = yield* tools.call(
      "exodus_thread_read",
      {
        threadId,
        view,
        limit: THREAD_READ_PAGE_LIMIT,
        maxCharsPerItem: THREAD_READ_PAGE_ITEM_MAX_CHARS,
        runLimit: 1,
        ...(afterPosition === undefined ? {} : { afterPosition }),
      },
      OrchestratorMcpThreadReadResult,
    );
    items.push(...page.items);
    afterPosition = page.nextPosition ?? undefined;
  } while (page.hasMore && afterPosition !== undefined);
  return { thread: page.thread, items };
});

/**
 * The latest `count` user and assistant messages, oldest first. Positions
 * count every timeline item, so the read starts near the end and widens
 * backward only while tool and plan items leave too few messages.
 */
export const readLatestMessages = Effect.fn("cli.thread.readLatestMessages")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  count: number,
) {
  let { thread } = yield* tools.call(
    "exodus_thread_read",
    { threadId, limit: 1, runLimit: 1 },
    OrchestratorMcpThreadReadResult,
  );
  let messages: Array<OrchestratorMcpThreadTimelineItem> = [];
  // The newest window has no upper bound, so items added since the first
  // read are still shown.
  let before: number | undefined;
  let start = thread.itemCount;
  let span = Math.max(count, THREAD_READ_PAGE_LIMIT);
  do {
    const end = before;
    start = Math.max(0, start - span);
    const window: Array<OrchestratorMcpThreadTimelineItem> = [];
    let afterPosition = start - 1;
    let page: OrchestratorMcpThreadReadResult;
    do {
      page = yield* tools.call(
        "exodus_thread_read",
        {
          threadId,
          view: "messages",
          limit: THREAD_READ_PAGE_LIMIT,
          maxCharsPerItem: THREAD_READ_PAGE_ITEM_MAX_CHARS,
          runLimit: 1,
          ...(afterPosition < 0 ? {} : { afterPosition }),
        },
        OrchestratorMcpThreadReadResult,
      );
      window.push(
        ...page.items.filter(
          (item) =>
            (item.type === "user_message" || item.type === "assistant_message") &&
            (end === undefined || item.position < end),
        ),
      );
      afterPosition = page.nextPosition ?? Number.POSITIVE_INFINITY;
    } while (page.hasMore && afterPosition < (end ?? Number.POSITIVE_INFINITY) - 1);
    // Only the first read carries pull request previews; later pages omit them.
    thread = Object.assign({}, thread, page.thread);
    // A window can hold the whole --messages count, too many to spread as arguments.
    messages = window.concat(messages);
    before = start;
    span *= 2;
  } while (messages.length < count && start > 0);
  return { thread, messages: messages.slice(Math.max(0, messages.length - count)) };
});

/** Item text past the read's per-item cap. */
export const readFullText = Effect.fn("cli.thread.readFullText")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  item: OrchestratorMcpThreadTimelineItem,
) {
  let text = item.text ?? "";
  let nextTextOffset = item.textTruncated ? (item.nextTextOffset ?? null) : null;
  while (nextTextOffset !== null) {
    const page = yield* tools.call(
      "exodus_thread_read",
      {
        threadId,
        itemId: item.itemId,
        textOffset: nextTextOffset,
        runLimit: 1,
        maxCharsPerItem: THREAD_READ_PAGE_ITEM_MAX_CHARS,
      },
      OrchestratorMcpThreadReadResult,
    );
    const chunk = page.items.find((candidate) => candidate.itemId === item.itemId);
    if (chunk === undefined) break;
    text += chunk.text ?? "";
    nextTextOffset = chunk.textTruncated ? (chunk.nextTextOffset ?? null) : null;
  }
  return text;
});

/** The run's last assistant message, or its last error when it did not complete. */
const runResultText = Effect.fn("cli.thread.runResultText")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  runId: RunId,
  type: "assistant_message" | "error",
) {
  const { items } = yield* readTimeline(
    tools,
    threadId,
    type === "assistant_message" ? "messages" : "activity",
  );
  const item = items.findLast((candidate) => candidate.runId === runId && candidate.type === type);
  return item === undefined ? null : yield* readFullText(tools, threadId, item);
});

/** The latest run's last error once it ended without completing, else null. */
export const latestRunError = Effect.fn("cli.thread.latestRunError")(function* (
  tools: ThreadTools,
  thread: Pick<OrchestratorMcpThreadDetail, "threadId" | "status" | "latestRunId">,
) {
  const { status, latestRunId } = thread;
  if (latestRunId === null || status === "idle" || status === "completed") return null;
  if (!TERMINAL_RUN_STATUSES.has(status)) return null;
  return yield* runResultText(tools, thread.threadId, latestRunId, "error");
});

type WaitOutcome =
  | {
      readonly type: "ended";
      readonly runId: RunId | null;
      readonly status: OrchestratorMcpThreadStatus;
      readonly output?: Schema.Json;
    }
  | { readonly type: "needs_input" };

/**
 * Whether the thread has nothing left to do: no active run and no delegated
 * or background work. Only then is the work a later wait settles on this
 * send's own.
 */
export const threadIsIdle = Effect.fn("cli.thread.threadIsIdle")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
) {
  const waited = yield* tools.call(
    "exodus_thread_wait",
    { threadId, timeoutMs: 1, untilDelegatedWorkSettled: true },
    OrchestratorMcpThreadWaitResult,
  );
  return !waited.timedOut;
});

/**
 * The runs after `runId`, and whether one holds a message someone sent.
 * Background work wakes a run with a notification, never a user message, so
 * such a run is another request and its reply is not this one's.
 */
const runsAfter = Effect.fn("cli.thread.runsAfter")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  runId: RunId,
) {
  const { recentRuns } = yield* tools.call(
    "exodus_thread_read",
    { threadId, limit: 1, runLimit: 50 },
    OrchestratorMcpThreadReadResult,
  );
  const own = recentRuns.find((run) => run.runId === runId);
  if (own === undefined) return { later: [], sent: true };
  const later = recentRuns.filter((run) => run.ordinal > own.ordinal);
  if (later.length === 0) return { later, sent: false };
  const { items } = yield* readTimeline(tools, threadId, "messages");
  const sent = items.some(
    (item) => item.type === "user_message" && later.some((run) => run.runId === item.runId),
  );
  return { later, sent };
});

/**
 * Waits for this exact run, following a restart to its continuation, so a
 * message another client sends meanwhile cannot stand in for its result.
 * With `followWakes`, a completed run is followed further to the runs its
 * background work wakes, as long as no one else sends to the thread.
 */
export const waitForRun = Effect.fn("cli.thread.waitForRun")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  runId: RunId,
  followWakes = false,
) {
  const waitSlice = (timeoutMs: number, untilDelegatedWorkSettled?: true) =>
    tools.call(
      "exodus_thread_wait",
      {
        threadId,
        runId,
        timeoutMs,
        ...(untilDelegatedWorkSettled ? { untilDelegatedWorkSettled } : {}),
      },
      OrchestratorMcpThreadWaitResult,
    );
  const ended = (waited: OrchestratorMcpThreadWaitResult) =>
    ({
      type: "ended",
      runId: waited.runId,
      status: waited.status,
      ...(waited.output === undefined ? {} : { output: waited.output }),
    }) satisfies WaitOutcome;
  const ownRun = Effect.gen(function* () {
    while (true) {
      const waited = yield* waitSlice(THREAD_WAIT_SLICE_MS);
      if (!waited.timedOut) return ended(waited);
      // A pending request on this run, or on an earlier run this one is queued
      // behind, blocks it until someone answers.
      const { thread } = yield* tools.call(
        "exodus_thread_read",
        { threadId, limit: 1, runLimit: 1 },
        OrchestratorMcpThreadReadResult,
      );
      if (thread.pendingRequestCount > 0) {
        // The count is thread-wide: if this run ended since the slice, the
        // request belongs to a later run.
        const recheck = yield* waitSlice(1);
        return recheck.timedOut ? ({ type: "needs_input" } satisfies WaitOutcome) : ended(recheck);
      }
    }
  });
  const outcome = yield* ownRun;
  if (!followWakes || outcome.type !== "ended" || outcome.status !== "completed") return outcome;
  const finalRunId = outcome.runId ?? runId;
  // A provider records the run that background work wakes only after that
  // work has ended, so the thread briefly looks settled in between.
  const wakeRunRecorded = Effect.gen(function* () {
    for (let waited = 0; waited < THREAD_WAIT_WAKE_GRACE_MS; waited += THREAD_WAIT_WAKE_POLL_MS) {
      yield* Effect.sleep(THREAD_WAIT_WAKE_POLL_MS);
      const after = yield* runsAfter(tools, threadId, finalRunId);
      if (after.sent) return false;
      if (after.later.length > 0) return true;
    }
    return false;
  });
  let workOutlivedRun = false;
  while (true) {
    const waited = yield* waitSlice(THREAD_WAIT_SLICE_MS, true);
    // `resultRun` is the thread's latest finished run, whoever sent it.
    const result = waited.timedOut ? undefined : waited.resultRun;
    // A later run can submit the result the asked run owes, so read it again.
    const settled = waited.output === undefined ? outcome : { ...outcome, output: waited.output };
    const after = yield* runsAfter(tools, threadId, finalRunId);
    if (after.sent) return settled;
    if (!waited.timedOut) {
      if (result !== undefined && after.later.some((run) => run.runId === result.runId)) {
        // A run that work woke was not asked for the result; the run before it holds it.
        return {
          type: "ended",
          runId: result.runId,
          status: result.status,
          ...(settled.output === undefined ? {} : { output: settled.output }),
        } satisfies WaitOutcome;
      }
      if (!workOutlivedRun) return settled;
      if (after.later.some((run) => !TERMINAL_RUN_STATUSES.has(run.status))) continue;
      if (after.later.length === 0 && (yield* wakeRunRecorded)) continue;
      return settled;
    }
    workOutlivedRun = true;
    const { thread } = yield* tools.call(
      "exodus_thread_read",
      { threadId, limit: 1, runLimit: 1 },
      OrchestratorMcpThreadReadResult,
    );
    // Earlier runs have ended, so the request is on a run this one's work woke.
    if (thread.pendingRequestCount > 0) return { type: "needs_input" } satisfies WaitOutcome;
  }
});

/**
 * With --json the result always reaches stdout, so a script keeps the thread
 * id even when the run fails.
 */
export const finishRun = Effect.fn("cli.thread.finishRun")(function* (
  tools: ThreadTools,
  input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly json: boolean;
    readonly followWakes: boolean;
  },
) {
  const outcome = yield* waitForRun(tools, input.threadId, input.runId, input.followWakes);
  const runId = outcome.type === "ended" ? (outcome.runId ?? input.runId) : input.runId;
  const status = outcome.type === "ended" ? outcome.status : "waiting";
  const reply =
    status === "completed"
      ? yield* runResultText(tools, input.threadId, runId, "assistant_message")
      : null;
  const error =
    status === "completed" || status === "waiting"
      ? null
      : yield* runResultText(tools, input.threadId, runId, "error");
  if (input.json) {
    const output = outcome.type === "ended" ? outcome.output : undefined;
    yield* printJson({
      threadId: input.threadId,
      runId,
      status,
      reply,
      error,
      ...(output === undefined ? {} : { output }),
    });
  } else if (reply !== null) {
    yield* Console.log(reply);
  }
  if (outcome.type === "needs_input") {
    return yield* new ThreadNeedsInputError({ threadId: input.threadId });
  }
  if (status !== "completed") {
    return yield* new ThreadRunEndedError({
      threadId: input.threadId,
      status,
      ...(error === null ? {} : { error }),
    });
  }
});
