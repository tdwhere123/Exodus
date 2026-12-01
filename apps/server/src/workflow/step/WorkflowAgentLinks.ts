// Agent steps in a linked environment: the same three operations, as that environment's T3 tools.
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  OrchestratorMcpFailure,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpThreadWaitResult,
} from "@exodus/contracts/protocol/mcp";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ProjectCreateSuccess,
  ProjectCreateToolName,
  ProjectListSuccess,
  ProjectListToolName,
  ThreadLaunchSuccess,
  ThreadLaunchToolName,
} from "../../protocol/command/remoteProjectTools.ts";
import * as PeerLinks from "../../host/connection/peer/PeerLinks.ts";
import * as PeerMcpClient from "../../host/connection/peer/PeerMcpClient.ts";
import { isProjectPath } from "../definition/options.ts";
import {
  type AgentResult,
  type AgentTurn,
  checkWorkflowBot,
  launchOnContinue,
  WorkflowAgentError,
  type WorkflowAgents,
} from "./WorkflowAgents.ts";

// A run acts for whoever owns this environment, not for an agent with modes of its own, so the
// only ceiling on what it starts there is the access the link was paired with.
const LIMITS = { runtimeMode: "full-access", interactionMode: "default" } as const;

// T3 Connect's edge drops a request that is idle for about 100 s, so a wait goes out in pieces.
const WAIT_PIECE = Duration.seconds(50);

/** The link is gone or the thread is: asking again cannot help. */
const isFinal = (error: OrchestratorMcpFailure) =>
  error.code === "capability_denied" ||
  error.code === "thread_not_found" ||
  error.code === "run_not_found" ||
  error.code === "invalid_request";

// The other machine asleep or a dropped route is worth a few more tries before the run pauses.
const retried = { schedule: Schedule.exponential("2 seconds"), times: 5 };

type Service = WorkflowAgents["Service"];

export const make = Effect.gen(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));

  const requireLink = Effect.fn("WorkflowAgentLinks.requireLink")(function* (environment: string) {
    if (!(yield* links.enabled)) {
      return yield* new WorkflowAgentError({ reason: PeerLinks.LINKED_ENVIRONMENTS_OFF });
    }
    const link = yield* links
      .get(EnvironmentId.make(environment))
      .pipe(Effect.mapError((error) => new WorkflowAgentError({ reason: error.message })));
    if (Option.isNone(link) || link.value.environmentId !== environment) {
      return yield* new WorkflowAgentError({ reason: `Environment ${environment} is not linked.` });
    }
    if (DateTime.isLessThanOrEqualTo(link.value.expiresAt, yield* DateTime.now)) {
      return yield* new WorkflowAgentError({ reason: `The link to ${environment} has expired.` });
    }
    if (link.value.access !== "full-access") {
      return yield* new WorkflowAgentError({
        reason: `The link to ${environment} requires full-access for workflow agent work.`,
      });
    }
  });

  const call = <S extends Schema.Decoder<unknown>>(
    environment: string,
    tool: string,
    success: S,
    args: Record<string, unknown>,
    authorize: Effect.Effect<void, WorkflowAgentError> = Effect.void,
  ) =>
    Effect.flatMap(authorize, () => requireLink(environment)).pipe(
      Effect.flatMap(() =>
        peers.call({
          environmentId: EnvironmentId.make(environment),
          tool,
          arguments: args,
          limits: LIMITS,
          success,
        }),
      ),
      Effect.retry({
        ...retried,
        while: (error) => error._tag !== "WorkflowAgentError" && !isFinal(error),
      }),
      Effect.catchTags({
        OrchestratorMcpFailure: (error) =>
          Effect.fail(
            new WorkflowAgentError({
              reason: `Environment ${environment} refused ${tool}: ${error.message}`,
            }),
          ),
      }),
    );

  const listed = Effect.fn("WorkflowAgentLinks.listed")(function* (
    environment: string,
    path: string,
  ) {
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: Schema.Schema.Type<typeof ProjectListSuccess> = yield* call(
        environment,
        ProjectListToolName,
        ProjectListSuccess,
        { cursor, limit: 100 },
      );
      const found = page.projects.find((project) => project.workspaceRoot === path);
      if (found !== undefined) return found.id;
      cursor = page.nextCursor;
    }
    return undefined;
  });

  /**
   * The project at a folder there. A machine made for one run has the folder and no project yet,
   * so a folder that is not one is registered. Two steps may do that at once; the one that is
   * refused finds the other's.
   */
  const projectAt = Effect.fn("WorkflowAgentLinks.projectAt")(function* (
    environment: string,
    path: string,
  ) {
    const known = yield* listed(environment, path);
    if (known !== undefined) return known;
    const title = path.split("/").findLast((part) => part.length > 0) ?? path;
    const created = yield* call(
      environment,
      ProjectCreateToolName,
      ProjectCreateSuccess,
      { title, workspaceRoot: path },
    ).pipe(Effect.result);
    if (Result.isSuccess(created)) return created.success.id;
    return (yield* listed(environment, path)) ?? (yield* created.failure);
  });

  /** The whole text of the run's last assistant message. */
  const reply = Effect.fn("WorkflowAgentLinks.reply")(function* (
    turn: AgentTurn,
    environment: string,
  ) {
    let last: OrchestratorMcpThreadReadResult["items"][number] | undefined;
    let afterPosition: number | undefined;
    while (true) {
      const read = yield* call(environment, "exodus_thread_read", OrchestratorMcpThreadReadResult, {
        threadId: turn.threadId,
        view: "messages",
        limit: 100,
        ...(afterPosition === undefined ? {} : { afterPosition }),
      });
      last =
        read.items.findLast(
          (item) => item.type === "assistant_message" && item.runId === turn.turnId,
        ) ?? last;
      if (!read.hasMore || read.nextPosition === null) break;
      afterPosition = read.nextPosition;
    }
    if (last === undefined) return "";
    let text = last.text ?? "";
    let textOffset = last.textTruncated ? (last.nextTextOffset ?? null) : null;
    while (textOffset !== null) {
      const rest = yield* call(environment, "exodus_thread_read", OrchestratorMcpThreadReadResult, {
        threadId: turn.threadId,
        itemId: last.itemId,
        textOffset,
        maxCharsPerItem: 50_000,
      });
      const part = rest.items[0];
      if (part === undefined) break;
      text += part.text ?? "";
      textOffset = part.textTruncated ? (part.nextTextOffset ?? null) : null;
    }
    return text;
  });

  const start = Effect.fn("WorkflowAgentLinks.start")(function* (
    input: Parameters<Service["start"]>[0],
    environment: string,
    requestId: string,
    here: EnvironmentId,
  ) {
    if (input.thread !== undefined && input.launch !== undefined) return yield* launchOnContinue;
    const scoped = input.botId !== undefined || input.allowedProjectIds !== undefined;
    if (
      scoped &&
      input.thread === undefined &&
      (input.project === undefined || isProjectPath(input.project))
    ) {
      return yield* new WorkflowAgentError({
        reason: "A scoped remote workflow must launch in an explicitly authorized project ID.",
      });
    }
    const target = input.project === undefined ? null : ProjectId.make(input.project);
    if (
      input.allowedProjectIds !== undefined &&
      (target === null || !input.allowedProjectIds.includes(target))
    ) {
      return yield* new WorkflowAgentError({
        reason: "The remote project is outside the workflow's authorized scope.",
      });
    }
    if (input.allowedProjectIds !== undefined && input.botId === undefined) {
      return yield* new WorkflowAgentError({
        reason: "A scoped remote workflow requires an explicitly assigned Bot.",
      });
    }
    const authorize =
      input.botId === undefined
        ? Effect.void
        : Effect.forEach(
            [input.botId, ...(input.ancestorBotIds ?? [])],
            (botId) => checkWorkflowBot(sql, botId, target),
            { discard: true },
          );
    const outputSchema =
      input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema };
    if (input.thread !== undefined) {
      const sent = yield* call(
        environment,
        "exodus_thread_send",
        OrchestratorMcpThreadSendResult,
        {
          threadId: input.thread,
          message: input.prompt,
          mode: "queue",
          ...outputSchema,
          clientRequestId: requestId,
        },
        authorize,
      );
      return { threadId: sent.threadId, turnId: sent.runId, environment };
    }
    if (input.project === undefined) {
      return yield* new WorkflowAgentError({
        reason: "An agent step needs a `project` to start in, or a `thread` to continue.",
      });
    }
    const projectId = isProjectPath(input.project)
      ? yield* projectAt(environment, input.project)
      : input.project;
    const launched = yield* call(
      environment,
      ThreadLaunchToolName,
      ThreadLaunchSuccess,
      {
        projectId,
        title: input.title,
        ...(input.model === undefined ? {} : { modelSelection: input.model }),
        ...(input.launch?.runtimeMode === undefined
          ? {}
          : { runtimeMode: input.launch.runtimeMode }),
        ...(input.launch?.interactionMode === undefined
          ? {}
          : { interactionMode: input.launch.interactionMode }),
        ...(input.launch?.workspace === undefined
          ? {}
          : { workspaceStrategy: input.launch.workspace }),
        message: input.prompt,
        ...outputSchema,
        clientRequestId: requestId,
        // The thread there says which run it is a step of, and where that run lives.
        workflowRun: { environmentId: here, ...input.origin },
      },
      authorize,
    );
    if (launched.runId === null) {
      return yield* new WorkflowAgentError({
        reason: `Thread ${launched.threadId} in ${environment} started without a turn for its first message.`,
      });
    }
    return { threadId: launched.threadId, turnId: launched.runId, environment };
  });

  const result = Effect.fn("WorkflowAgentLinks.result")(function* (
    turn: AgentTurn,
    environment: string,
    options?: { readonly quiet?: Duration.Duration | undefined },
  ): Effect.fn.Return<AgentResult, WorkflowAgentError> {
    const ended = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);
    /** The result a later turn submits, or nothing once the thread has been quiet. */
    const owed = Effect.fn("WorkflowAgentLinks.owed")(function* (quiet: Duration.Duration) {
      let left = Duration.toMillis(quiet);
      // The newest turn already seen to end without the result, so quiet is not restarted by it.
      let counted = turn.turnId;
      while (true) {
        const piece = Math.min(left, Duration.toMillis(WAIT_PIECE));
        const waited = yield* call(
          environment,
          "exodus_thread_wait",
          OrchestratorMcpThreadWaitResult,
          {
            threadId: turn.threadId,
            runId: turn.turnId,
            untilOutput: true,
            timeoutMs: piece,
          },
        );
        if (waited.output !== undefined) return Option.some(waited.output);
        // An environment that does not know `untilOutput` answers at once: nothing to wait on.
        if (!waited.timedOut) return Option.none<Schema.Json>();
        left -= piece;
        if (left > 0) continue;
        const read = yield* call(
          environment,
          "exodus_thread_read",
          OrchestratorMcpThreadReadResult,
          {
            threadId: turn.threadId,
            limit: 1,
            runLimit: 1,
          },
        );
        const latest = read.recentRuns[0];
        if (latest === undefined || latest.runId === counted) return Option.none<Schema.Json>();
        // Quiet is counted from the thread's last turn: one under way, or one not yet counted.
        if (ended.has(latest.status)) counted = latest.runId;
        left = Duration.toMillis(quiet);
      }
    });
    while (true) {
      const waited = yield* call(
        environment,
        "exodus_thread_wait",
        OrchestratorMcpThreadWaitResult,
        {
          threadId: turn.threadId,
          runId: turn.turnId,
          timeoutMs: Duration.toMillis(WAIT_PIECE),
        },
      );
      if (waited.timedOut) continue;
      const read = yield* call(environment, "exodus_thread_read", OrchestratorMcpThreadReadResult, {
        threadId: turn.threadId,
        limit: 1,
        runLimit: 50,
      });
      const status = read.recentRuns.find((run) => run.runId === turn.turnId)?.status;
      if (status === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${turn.threadId} in ${environment} no longer lists turn ${turn.turnId}.`,
        });
      }
      if (status === "completed") {
        const output =
          waited.output !== undefined || options?.quiet === undefined
            ? Option.fromUndefinedOr(waited.output)
            : yield* owed(options.quiet);
        return {
          ending: "completed",
          detail: "",
          reply: yield* reply(turn, environment),
          ...(Option.isNone(output) ? {} : { output: output.value }),
        };
      }
      if (
        status === "failed" ||
        status === "interrupted" ||
        status === "cancelled" ||
        status === "rolled_back"
      ) {
        return { ending: status === "failed" ? "failed" : "stopped", detail: status, reply: "" };
      }
      // The wait answered for a turn that has not ended. Asking again at once would spin.
      yield* Effect.sleep("5 seconds");
    }
  });

  const interrupt = (threadId: string, environment: string, runId?: string) =>
    Effect.map(
      call(environment, "exodus_thread_interrupt", OrchestratorMcpThreadInterruptResult, {
        threadId,
        ...(runId === undefined ? {} : { runId }),
        reason: "Its workflow run was cancelled",
      }),
      (stopped): "stopped" | "ended" =>
        stopped.status === "interrupt_requested" ? "stopped" : "ended",
    );

  return { start, result, interrupt };
});
