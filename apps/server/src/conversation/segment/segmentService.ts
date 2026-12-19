import { ExplicitPiModelSelection } from "@exodus/contracts/execution";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import {
  CommandId,
  type BotId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  MainUpdateModelCommand,
  SegmentUserCommands,
  type SegmentCommand,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { evaluateBotModelReadiness } from "../../bot/readiness/botModelReadiness.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { executionDispatchSelection } from "../../execution/binding/executionStart.ts";
import { BindingExecution } from "../../execution/kernel/BindingExecution.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { applyUpdateMainModelCommand } from "../main/mainCommands.ts";
import { readReceipt } from "../../protocol/command/CommandReceipts.ts";
import {
  freshSegmentThreadId,
  inspectSegmentCommand,
  type SegmentWorkspace,
  writeSegmentCommandInTx,
} from "./segmentCommands.ts";

const decodeExplicitSelection = Schema.decodeUnknownEffect(ExplicitPiModelSelection);

interface EmptyThreadPlan {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly botId: BotId;
}

const commands = new Set<string>([...SegmentUserCommands, MainUpdateModelCommand]);
export const isSegmentCommand = (command: string): command is SegmentDispatchCommandTag =>
  commands.has(command);

const unavailable = { _tag: "configuration_unavailable" } as const;

const prepareWorkspace = Effect.fn("SegmentService.prepareWorkspace")(function* (
  decision: Effect.Success<ReturnType<typeof inspectSegmentCommand>>,
  fileSystem: FileSystem.FileSystem | undefined,
  managedFolders: ManagedProjectFolders["Service"] | undefined,
) {
  if (!decision.grant) return { workspace: undefined, scratch: null, orchestration: undefined };
  const { existing, projectId, project, command } = decision;
  if (fileSystem === undefined) return yield* Effect.fail(unavailable);
  if (project !== undefined) {
    const workspace = yield* fileSystem.stat(project.cwd).pipe(Effect.mapError(() => unavailable));
    if (workspace.type !== "Directory") return yield* Effect.fail(unavailable);
  }
  if (command.command === "segment.restart" && command.payload.mode === "with_summary") {
    return { workspace: undefined, scratch: null, orchestration: undefined };
  }
  if (existing !== undefined) {
    const stat = yield* fileSystem.stat(existing.cwd).pipe(Effect.mapError(() => unavailable));
    if (stat.type !== "Directory") return yield* Effect.fail(unavailable);
    return { workspace: existing, scratch: null, orchestration: undefined };
  }
  const threadId = freshSegmentThreadId();
  if (project !== undefined) {
    return {
      workspace: { projectId, cwd: project.cwd, threadId },
      scratch: null,
      orchestration:
        projectId === null
          ? undefined
          : { threadId, projectId, cwd: project.cwd, botId: decision.botId },
    };
  }
  if (managedFolders === undefined) return yield* Effect.fail(unavailable);
  const scratch = yield* managedFolders.ensureScratchProject.pipe(
    Effect.mapError(() => unavailable),
  );
  const folder = yield* managedFolders
    .folderForThread({
      projectId: scratch.projectId,
      threadId,
      text: "Main",
    })
    .pipe(Effect.mapError(() => unavailable));
  const cwd = yield* Effect.fromOption(folder).pipe(Effect.mapError(() => unavailable));
  return {
    workspace: { projectId, cwd, threadId } satisfies SegmentWorkspace,
    scratch: cwd,
    orchestration: {
      threadId,
      projectId: scratch.projectId,
      cwd,
      botId: decision.botId,
    },
  };
});

const openEmptyOrchestrationThread = Effect.fn("SegmentService.openEmptyThread")(function* (
  sql: SqlClient.SqlClient,
  plan: EmptyThreadPlan,
  threads: Option.Option<BindingExecution["Service"]>,
  registry: Option.Option<ProviderRegistry["Service"]>,
) {
  if (Option.isNone(threads) || Option.isNone(registry)) return;
  const [row] = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present FROM orchestration_v2_projection_threads
    WHERE thread_id = ${plan.threadId} LIMIT 1
  `;
  if (row !== undefined) return;
  const bot = yield* readBotById(plan.botId);
  if (bot === undefined) return;
  const providers = yield* registry.value.getProviders;
  const readiness = evaluateBotModelReadiness(bot, providers, plan.cwd);
  if (readiness.status !== "ready") return;
  const model = yield* decodeExplicitSelection(readiness.model).pipe(Effect.option);
  if (Option.isNone(model)) return;
  yield* threads.value
    .openSegment({
      commandId: CommandId.make(`segment-thread:${plan.threadId}`),
      threadId: plan.threadId,
      projectId: plan.projectId,
      title: bot.name,
      modelSelection: executionDispatchSelection(model.value),
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: plan.cwd,
    })
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not open an empty conversation for the new binding.", {
          threadId: plan.threadId,
          error: String(error),
        }),
      ),
    );
});

export type SegmentDispatchCommandTag = SegmentCommand["command"] | typeof MainUpdateModelCommand;

export const makeSegmentDispatch = Effect.fn("SegmentService.makeDispatch")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* CommandAdmission;
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const managedFolders = Option.getOrUndefined(yield* Effect.serviceOption(ManagedProjectFolders));
  const authorization = Option.getOrUndefined(yield* Effect.serviceOption(SourceAuthorization));
  const threads = yield* Effect.serviceOption(BindingExecution);
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  const internalFault = { _tag: "internal_fault" } as const;

  const dispatchImpl = Effect.fn("SegmentService.dispatch")(function* (
    envelope: CommandEnvelope<SegmentDispatchCommandTag>,
  ): Effect.fn.Return<CommandReceipt<SegmentDispatchCommandTag>, CommandError> {
    if (envelope.command === MainUpdateModelCommand) {
      return yield* admission.admit(envelope, applyUpdateMainModelCommand(envelope));
    }
    const stored = yield* readReceipt(sql, envelope.requestId).pipe(
      Effect.mapError(() => internalFault),
    );
    if (stored !== undefined) {
      return yield* admission.admit(envelope, Effect.fail(internalFault));
    }

    const inspected = yield* Effect.result(
      inspectSegmentCommand(envelope).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    );
    if (Result.isFailure(inspected)) {
      return yield* admission.admit(envelope, Effect.fail(inspected.failure));
    }
    return yield* Effect.acquireUseRelease(
      Effect.result(prepareWorkspace(inspected.success, fileSystem, managedFolders)),
      (prepared) =>
        admission
          .admit(
            envelope,
            Result.isFailure(prepared)
              ? Effect.fail(prepared.failure)
              : writeSegmentCommandInTx(
                  envelope,
                  prepared.success.workspace,
                  authorization,
                  fileSystem,
                ),
          )
          .pipe(
            Effect.tap((receipt) => {
              if (Result.isFailure(prepared) || prepared.success.orchestration === undefined) {
                return Effect.void;
              }
              if (receipt.outcome.kind !== "success") return Effect.void;
              const value = receipt.outcome.value;
              if (
                typeof value !== "object" ||
                value === null ||
                !("action" in value) ||
                (value.action !== "created" && value.action !== "restarted")
              ) {
                return Effect.void;
              }
              return openEmptyOrchestrationThread(
                sql,
                prepared.success.orchestration,
                threads,
                registry,
              ).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.ignore);
            }),
          ),
      (prepared) =>
        Effect.gen(function* () {
          if (Result.isFailure(prepared) || fileSystem === undefined) return;
          const { scratch, workspace } = prepared.success;
          if (scratch === null || workspace === undefined) return;
          const [binding] = yield* sql`
          SELECT 1 FROM exodus_execution_bindings WHERE thread_id = ${workspace.threadId}
        `;
          if (binding === undefined) yield* fileSystem.remove(scratch, { recursive: true });
        }).pipe(Effect.ignore),
    );
  });

  function dispatch<K extends SegmentDispatchCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatch(envelope: CommandEnvelope<SegmentDispatchCommandTag>) {
    return dispatchImpl(envelope);
  }
  return dispatch;
});
