import type {
  AgentRuntimeEvent,
  AgentRuntimeDriver,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import { executionDispatchSelection } from "../../execution/binding/executionStart.ts";
import { ProviderAdapterRegistryV2 } from "../../execution/sessions/ProviderAdapterRegistry.ts";
import { LOCAL_TARGET_ENVIRONMENT } from "@exodus/contracts/work";
import { RemoteDispatchCapability } from "./remoteWorkerDriver.ts";
import {
  RemoteWorkerExecutor,
  type ExecutorReceipt,
  type RemoteWorkerExecutorShape,
  type RemoteWorkerExecutionScope,
} from "./remoteLease.ts";
import {
  admitRemotePiRun,
  persistRemotePiReceipt,
  prepareRemotePiWorkspace,
  readRemotePiGrant,
  readRemotePiReceipt,
} from "./remotePiAdmission.ts";

interface ActiveWorker {
  receipt: ExecutorReceipt;
  fiber?: Fiber.Fiber<void>;
}

const newWorkerReceipt = (workspacePath: string, projectRoot: string): ExecutorReceipt => ({
  phase: "running",
  threadId: `remote-thread:${uuidV4Unsafe()}`,
  bindingId: `remote-binding:${uuidV4Unsafe()}`,
  runId: `remote-run:${uuidV4Unsafe()}`,
  workspacePath,
  projectRoot,
  resultText: null,
  diffRef: null,
  commitRef: null,
  usage: null,
  returns: [],
});

const applyEvent = (worker: ActiveWorker, event: AgentRuntimeEvent) => {
  if (worker.receipt.phase !== "running") return;
  if (event.type === "content.updated" && event.phase === "completed" && event.kind === "text") {
    worker.receipt = { ...worker.receipt, resultText: event.text };
  } else if (event.type === "interaction.requested" && event.requiresResponse) {
    worker.receipt = {
      ...worker.receipt,
      returns: [
        ...worker.receipt.returns,
        {
          returnId: event.requestId,
          kind: event.approvalKind ? "approval" : "question",
          audience: "user",
          prompt: event.message ?? event.title,
        },
      ],
    };
  } else if (event.type === "interaction.resolved") {
    worker.receipt = {
      ...worker.receipt,
      returns: worker.receipt.returns.filter((item) => item.returnId !== event.requestId),
    };
  } else if (event.type === "turn.settled") {
    worker.receipt = {
      ...worker.receipt,
      phase: event.outcome === "interrupted" ? "cancelled" : event.outcome,
      resultText: event.assistantText ?? worker.receipt.resultText,
      usage: event.tokenUsage
        ? {
            inputTokens: event.tokenUsage.inputTokens ?? null,
            outputTokens: event.tokenUsage.outputTokens ?? null,
            costUnits: null,
          }
        : null,
    };
  }
};

const runRemotePiTurn = Effect.fn("RemotePiExecutor.runTurn")(function* (input: {
  readonly driver: AgentRuntimeDriver;
  readonly admitted: Effect.Success<ReturnType<typeof admitRemotePiRun>>;
  readonly grant: Effect.Success<ReturnType<typeof readRemotePiGrant>>;
  readonly scope: RemoteWorkerExecutionScope;
  readonly config: McpProviderSessionConfig;
  readonly worker: ActiveWorker;
  readonly prompt: string;
}) {
  const { driver, admitted, grant, scope, config, worker, prompt } = input;
  yield* scope.assertCurrent;
  if (grant.profile.access === "read-only") return yield* Effect.fail("denied" as const);
  const cwd = worker.receipt.workspacePath;
  const opening = driver.openSession({
    sessionId: config.providerSessionId,
    threadId: admitted.threadId,
    instanceId: driver.instanceId,
    environmentId: config.environmentId,
    cwd,
    modelSelection: executionDispatchSelection(admitted.snapshot.modelSelection),
    runtimeMode: grant.profile.access,
    interactionMode: "default",
    ephemeral: true,
    projectId: admitted.snapshot.projectId,
    workspacePolicy: { rootCwd: cwd, cwd, writableRoots: [cwd] },
    toolCeiling: { allowedToolIds: scope.allowedToolIds },
    allowedSkills: [],
    executionIdentity: admitted.execution,
    mcpConfig: config,
  });
  const session = yield* driver.auth?.withAccess?.(opening) ?? opening;
  yield* scope.assertCurrent;
  yield* session.startTurn({
    turnId: worker.receipt.runId,
    prompt,
    contextAssembly: {
      assemblyId: `inbound-peer-worker:${worker.receipt.runId}`,
      stablePrefix: "You are executing a delegated Worker task in the granted project.",
      currentRequest: prompt,
    },
  });
  yield* Stream.runForEach(
    session.events.pipe(Stream.takeUntil((event) => event.type === "turn.settled")),
    (event) => Effect.sync(() => applyEvent(worker, event)),
  );
  if (worker.receipt.phase === "running") worker.receipt = { ...worker.receipt, phase: "failed" };
});

/** Sessions and their process finalizers are owned by the receiver layer's scope. */
const makeProductionRemoteWorkerExecutor = Effect.fn("RemotePiExecutor.make")(function* () {
  const lifetime = yield* Effect.scope;
  const registry = yield* ProviderAdapterRegistryV2;
  const credentials = yield* ProviderMcpCredentialPort.ProviderMcpCredentialPort;
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof admitRemotePiRun>>
    | Effect.Services<ReturnType<typeof prepareRemotePiWorkspace>>
  >();
  const workers = new Map<string, ActiveWorker>();
  const mutex = yield* Semaphore.make(1);

  const read = Effect.fn("RemotePiExecutor.read")(function* (key: string) {
    return (
      workers.get(key)?.receipt ??
      (yield* readRemotePiReceipt(key).pipe(
        Effect.provide(context),
        Effect.mapError(() => "unavailable" as const),
      ))
    );
  });

  const accept: RemoteWorkerExecutorShape["accept"] = Effect.fn("RemotePiExecutor.accept")(
    function* (input, scope) {
      return yield* mutex.withPermits(1)(
        Effect.gen(function* () {
          const existing = yield* read(input.receiptKey);
          if (existing) return existing;
          const tools = Object.freeze([...scope.allowedToolIds]);
          const frozenScope = { ...scope, allowedToolIds: tools };
          const grant = yield* readRemotePiGrant(input, frozenScope);
          const entry = yield* registry.get(grant.profile.modelSelection.instanceId);
          if (!entry.enabled || entry.driver !== "pi" || !entry.runtimeDriver) {
            return yield* Effect.fail("unavailable" as const);
          }
          const driver = entry.runtimeDriver;
          const cwd = yield* prepareRemotePiWorkspace(input, frozenScope);
          const worker: ActiveWorker = {
            receipt: newWorkerReceipt(cwd, scope.projectRoot),
          };
          // Admission rechecks the frozen grant in the same transaction as the durable run.
          const admitted = yield* admitRemotePiRun(input, frozenScope, worker.receipt);
          workers.set(input.receiptKey, worker);
          const config = yield* credentials.issue({
            threadId: admitted.threadId,
            providerInstanceId: admitted.snapshot.modelSelection.instanceId,
            execution: admitted.execution,
            capabilities: new Set(),
            subagent: true,
          });
          const run = Effect.scoped(
            runRemotePiTurn({
              driver,
              admitted,
              grant,
              scope: frozenScope,
              config,
              worker,
              prompt: input.prompt,
            }),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Remote Pi worker turn failed", cause).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    if (worker.receipt.phase === "running")
                      worker.receipt = { ...worker.receipt, phase: "failed" };
                  }),
                ),
              ),
            ),
            Effect.ensuring(credentials.revokeProviderSession(config.providerSessionId)),
            Effect.ensuring(
              Effect.suspend(() => persistRemotePiReceipt(input.receiptKey, worker.receipt)).pipe(
                Effect.provide(context),
                Effect.orDie,
              ),
            ),
          );
          worker.fiber = yield* run.pipe(Effect.forkIn(lifetime));
          return worker.receipt;
        }).pipe(
          Effect.provide(context),
          Effect.mapError((error) =>
            error === "denied" ? ("denied" as const) : ("unavailable" as const),
          ),
        ),
      );
    },
  );

  const stop = Effect.fn("RemotePiExecutor.stop")(function* (key: string) {
    const worker = workers.get(key);
    if (!worker) {
      const receipt = yield* read(key);
      return receipt ?? (yield* Effect.fail("unknown" as const));
    }
    if (worker.receipt.phase !== "running") return worker.receipt;
    // Mark before interrupt: late native events cannot turn cancellation into completion.
    worker.receipt = { ...worker.receipt, phase: "cancelled" };
    if (worker.fiber) yield* Fiber.interrupt(worker.fiber);
    yield* persistRemotePiReceipt(key, worker.receipt).pipe(
      Effect.provide(context),
      Effect.mapError(() => "unavailable" as const),
    );
    return worker.receipt;
  });
  return { accept, read, stop } satisfies RemoteWorkerExecutorShape;
});

export const layerProductionRemoteWorkerExecutor = Layer.effect(
  RemoteWorkerExecutor,
  makeProductionRemoteWorkerExecutor(),
);

/** Outbound support is explicit; registered hosts still need their live host and peer grants. */
const layerProductionRemoteDispatchCapability = Layer.succeed(RemoteDispatchCapability, {
  allows: (environmentId) => environmentId !== LOCAL_TARGET_ENVIRONMENT && environmentId.length > 0,
});

export const layerProductionRemoteWorker = Layer.merge(
  layerProductionRemoteWorkerExecutor,
  layerProductionRemoteDispatchCapability,
);
