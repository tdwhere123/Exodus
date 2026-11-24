import {
  MessageId,
  NodeId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import type { ExecutionCallerContext, ExplicitPiModelSelection } from "@t3tools/contracts/exodus";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderAdapterV2AssembledContext } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import type { McpServer } from "effect/ai";
import type { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import { ContextAssembler } from "../context/ContextAssembler.ts";
import type { ContextBudget, ContextReferenceMaterial } from "../context/contextMaterial.ts";
import { assembledTurnInput, prepareExodusTurn } from "../context/turnContext.ts";
import {
  grantProject,
  layer as authorizationLayer,
  mainCaller,
  projectA,
  seedMainBot,
} from "../authorization/Authorization.testkit.ts";
import { executionDispatchSelection } from "../runtime/executionStart.ts";
import { resolveExecutionSkills } from "../runtime/skillResolution.ts";
import { makeExecutionHttp, seedExecutionRun } from "./executionHttpTestkit.ts";
import { makePiTestHarness, piTestServices } from "./piTestHarness.ts";
import type { ModelReply } from "./localModelEndpoint.ts";

export const layer = Layer.merge(piTestServices, authorizationLayer);

export const fixture = Effect.fn("GuardedPiFixture.make")(function* (
  replies: readonly ModelReply[],
  options: {
    readonly failPermit?: boolean;
    readonly cacheWarmer?: boolean;
    readonly codexBaseUrl?: string;
    readonly contextFiles?: boolean;
    readonly mcpTools?: Layer.Layer<
      never,
      never,
      McpServer.McpServer | McpServer.McpRequest<"Requires", McpInvocationContext>
    >;
  } = {},
) {
  const harness = yield* makePiTestHarness({
    replies,
    ...(options.codexBaseUrl === undefined ? {} : { codexBaseUrl: options.codexBaseUrl }),
    ...(options.contextFiles === true ? { contextFiles: true } : {}),
    ...(options.cacheWarmer
      ? {
          modelOptions: {
            promptCache: { short: 11 },
            cost: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 100_000 },
          },
        }
      : {}),
  });
  yield* seedMainBot();
  yield* grantProject("grant-for-production-driver");
  return { harness, http: yield* makeExecutionHttp(options.mcpTools ?? Layer.empty, options) };
});

const openExecution = Effect.fn("GuardedPiFixture.openExecution")(function* (
  { harness, http }: Effect.Success<ReturnType<typeof fixture>>,
  options: {
    readonly ordinal?: number;
    readonly tools?: readonly string[];
    readonly catalog?: Parameters<typeof resolveExecutionSkills>[1];
    readonly cwd?: string;
    readonly selection?: ExplicitPiModelSelection;
    readonly caller?: ExecutionCallerContext;
    readonly existing?: OrchestrationV2ProviderThread;
    readonly missingCredential?: boolean;
  } = {},
) {
  const ordinal = options.ordinal ?? 1;
  const caller = options.caller ?? mainCaller;
  const { threadId } = caller;
  const cwd = options.cwd ?? harness.cwd;
  const runId = RunId.make(`${threadId}-run-${ordinal}`);
  const snapshot = yield* seedExecutionRun({
    runId,
    ordinal,
    cwd,
    caller,
    allowedToolIds: options.tools ?? [],
    allowedSkillIds: options.catalog?.map((skill) => skill.id) ?? [],
    modelSelection: options.selection ?? {
      instanceId: harness.instanceId,
      model: harness.model,
      effort: "high",
    },
  });
  const skills = yield* resolveExecutionSkills(snapshot, options.catalog ?? []);
  const { config } = yield* http.issue(runId, harness.instanceId, caller);
  if (!options.missingCredential) {
    yield* (yield* McpProviderSessions.McpProviderSessions).set(config);
  }
  const modelSelection = executionDispatchSelection(snapshot.modelSelection);
  const runtimePolicy = {
    cwd,
    runtimeMode: "full-access",
    interactionMode: "default",
  } as const;
  const nativeId = options.existing?.nativeThreadRef?.nativeId;
  const runtime = yield* harness.adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(`local-pi-session-${threadId}`),
    modelSelection,
    runtimePolicy,
    ...(nativeId == null ? {} : { initialNativeThreadId: nativeId }),
    execution: {
      identity: {
        runId,
        bindingId: snapshot.bindingId,
        bindingGeneration: snapshot.bindingGeneration,
      },
      projectId: caller.projectId,
      allowedToolIds: snapshot.allowedToolIds,
      skills,
    },
  });
  const thread =
    options.existing === undefined
      ? yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy })
      : yield* runtime.resumeThread({
          providerThread: options.existing,
          modelSelection,
          runtimePolicy,
        });
  return {
    runtime,
    thread,
    modelSelection,
    runtimePolicy,
    runId,
    threadId,
    ordinal,
    caller,
    snapshot,
  };
});

export const launch = Effect.fn("GuardedPiFixture.launch")(function* (
  fixture: Parameters<typeof openExecution>[0],
  options?: Parameters<typeof openExecution>[1] & {
    readonly references?: ReadonlyArray<ContextReferenceMaterial>;
    readonly budget?: ContextBudget;
  },
) {
  const {
    runtime,
    thread,
    modelSelection,
    runtimePolicy,
    runId,
    threadId,
    ordinal,
    caller,
    snapshot,
  } = yield* openExecution(fixture, options);
  const now = yield* DateTime.now;
  const appThread = {
    id: threadId,
    projectId: caller.projectId ?? projectA,
    title: "Local Pi production driver",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: runtime.instanceId,
    modelSelection,
    runtimeMode: runtimePolicy.runtimeMode,
    interactionMode: runtimePolicy.interactionMode,
    branch: null,
    worktreePath: null,
    activeProviderThreadId: thread.id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  } satisfies OrchestrationV2AppThread;
  const start = (
    text: string,
    extras: { readonly assembledContext?: ProviderAdapterV2AssembledContext } = {},
  ) =>
    Effect.gen(function* () {
      const turn = {
        appThread,
        threadId,
        providerThread: thread,
        runId,
        runOrdinal: ordinal,
        providerTurnOrdinal: ordinal,
        attemptId: RunAttemptId.make(`${runId}-attempt`),
        rootNodeId: NodeId.make(`${runId}-root`),
        message: {
          messageId: MessageId.make(`${runId}-message`),
          text,
          attachments: [],
          createdBy: "user" as const,
          creationSource: "web" as const,
        },
        modelSelection,
        runtimePolicy,
        ...(extras.assembledContext === undefined
          ? {}
          : { assembledContext: extras.assembledContext }),
      };
      if (extras.assembledContext !== undefined) return yield* runtime.startTurn(turn);
      const assembler = Option.getOrUndefined(yield* Effect.serviceOption(ContextAssembler));
      if (assembler === undefined) return yield* runtime.startTurn(turn);
      const prepared = yield* prepareExodusTurn({
        caller,
        personaVersionRefs: snapshot.personaVersionRefs,
        allowedToolIds: snapshot.allowedToolIds,
        current: { author: { kind: "user" }, text },
        ...(options?.references === undefined ? {} : { references: options.references }),
        ...(options?.budget === undefined ? {} : { budget: options.budget }),
      }).pipe(Effect.provideService(ContextAssembler, assembler));
      return yield* runtime.startTurn(assembledTurnInput(turn, prepared));
    });
  const settle = runtime.events.pipe(
    Stream.takeUntil((event) => event.type === "turn.terminal"),
    Stream.runCollect,
    Effect.map((events) => events.at(-1)),
  );
  return { runId, runtime, thread, start, settle };
});

export function guardedCommand(harness: Effect.Success<ReturnType<typeof makePiTestHarness>>) {
  const command = harness.launches.at(-1)?.command;
  if (command === undefined || !ChildProcess.isStandardCommand(command)) {
    throw new Error("Expected the actual guarded Pi launch command");
  }
  return command;
}
