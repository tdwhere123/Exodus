import {
  MessageId,
  NodeId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
  ExplicitPiModelSelection,
} from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { openAgentRuntimeSession } from "../../../src/execution/engine/sessions/bridge/openAgentRuntimeSession.ts";
import type { ProviderAdapterV2SteerInput } from "../../../src/execution/engine/policy/runtime/providerRuntimeTypes.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import type { McpServer } from "effect/ai";
import type { McpInvocationContext } from "../../../src/protocol/command/McpInvocationContext.ts";
import type {
  ContextBudget,
  ContextReferenceMaterial,
} from "../../../src/execution/context/contextMaterial.ts";
import {
  bindExodusTurnSession,
  deliverExodusTurn,
  getExodusTurnServices,
} from "../../../src/execution/context/turnSession.ts";
import {
  grantProject,
  mainCaller,
  projectA,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { executionDispatchSelection } from "../../../src/execution/binding/executionStart.ts";
import { resolveExecutionSkills } from "../../../src/execution/binding/skillResolution.ts";
import { makeExecutionHttp, seedExecutionRun } from "../access/executionHttpTestkit.ts";
import { layer as personaRuntimeLayer } from "../persona/personaRuntime.testkit.ts";
import { makePiTestHarness, piTestServices } from "./piTestHarness.ts";
import type { ModelReply } from "../model/localModelEndpoint.ts";

export const layer = Layer.merge(piTestServices, personaRuntimeLayer);

export const fixture = Effect.fn("GuardedPiFixture.make")(function* (
  replies: readonly ModelReply[],
  options: NonNullable<Parameters<typeof makeExecutionHttp>[1]> & {
    readonly cacheWarmer?: boolean;
    readonly bundledDefaults?: boolean;
    readonly trackLocalPiRoot?: NonNullable<
      Parameters<typeof makePiTestHarness>[0]
    >["trackLocalPiRoot"];
    readonly codexBaseUrl?: string;
    readonly anthropicFederation?: boolean;
    readonly anthropicThreads?: boolean;
    readonly azureEndpoint?: boolean;
    readonly googleEndpoint?: {
      readonly baseUrlPath: string;
      readonly vertexAi?: boolean;
    };
    readonly contextFiles?: boolean;
    readonly mcpTools?: Layer.Layer<
      never,
      never,
      McpServer.McpServer | McpServer.McpRequest<"Requires", McpInvocationContext>
    >;
  } = {},
) {
  const harness = yield* makePiTestHarness({
    ...(options.bundledDefaults ? { bundledDefaults: true } : {}),
    replies,
    ...(options.trackLocalPiRoot === undefined
      ? {}
      : {
          trackLocalPiRoot: options.trackLocalPiRoot,
        }),
    ...(options.codexBaseUrl === undefined ? {} : { codexBaseUrl: options.codexBaseUrl }),
    ...(options.anthropicFederation ? { anthropicFederation: true } : {}),
    ...(options.anthropicThreads ? { anthropicThreads: true } : {}),
    ...(options.azureEndpoint ? { azureEndpoint: true } : {}),
    ...(options.googleEndpoint === undefined ? {} : { googleEndpoint: options.googleEndpoint }),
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
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const runtime = yield* openAgentRuntimeSession({
    driver: harness.instance.driverKind,
    instanceId: harness.instanceId,
    runtimeDriver: harness.runtimeDriver,
    idAllocator,
    openInput: {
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
    config,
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
    config,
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
  const start = (text: string, senderThreadId?: ThreadId) =>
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
          createdBy: senderThreadId === undefined ? ("user" as const) : ("agent" as const),
          creationSource: senderThreadId === undefined ? ("web" as const) : ("mcp" as const),
          ...(senderThreadId === undefined ? {} : { senderThreadId }),
        },
        modelSelection,
        runtimePolicy,
      };
      const services = yield* getExodusTurnServices();
      const bound = bindExodusTurnSession(runtime, {
        services,
        snapshot,
        threadId,
        ...(options?.references === undefined ? {} : { references: options.references }),
        ...(options?.budget === undefined ? {} : { budget: options.budget }),
      });
      return yield* bound.startTurn(turn);
    });
  const settle = runtime.events.pipe(
    Stream.takeUntil((event) => event.type === "turn.terminal" || event.type === "turn.settled"),
    Stream.runCollect,
    Effect.map((events) => events.at(-1)),
  );
  const steer = Effect.fn("GuardedPiFixture.steer")(function* (
    providerTurnId: ProviderAdapterV2SteerInput["providerTurnId"],
    message: ProviderAdapterV2SteerInput["message"],
  ) {
    const services = yield* getExodusTurnServices();
    yield* deliverExodusTurn(
      services,
      snapshot,
      { threadId, runId, providerThread: thread, providerTurnId, message },
      runtime.steerTurn,
    );
  });
  return { config, runId, snapshot, runtime, thread, start, steer, settle };
});

export function guardedCommand(harness: Effect.Success<ReturnType<typeof makePiTestHarness>>) {
  const command = harness.launches.at(-1)?.command;
  if (command === undefined || !ChildProcess.isStandardCommand(command)) {
    throw new Error("Expected the actual guarded Pi launch command");
  }
  return command;
}
