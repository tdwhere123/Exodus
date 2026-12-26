import type {
  AgentRuntimeDriver,
  AgentRuntimeEvent,
  AgentRuntimeInteractionResponseInput,
  AgentRuntimeSession,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import { executionDispatchSelection } from "../../execution/binding/executionStart.ts";
import { ProviderAdapterRegistryV2 } from "../../execution/sessions/ProviderAdapterRegistry.ts";
import { VcsDriverRegistry } from "../../workspace/source-control/git/driver/VcsDriverRegistry.ts";
import { remoteDiffRef, startRemoteDiff } from "./artifacts/remoteWorkerDiff.ts";
import { LOCAL_TARGET_ENVIRONMENT, type WorkRuntimeRequestResponse } from "@exodus/contracts/work";
import { RemoteDispatchCapability } from "./remoteWorkerDriver.ts";
import {
  RemoteWorkerExecutor,
  type ExecutorReceipt,
  type RemoteWorkerAnswerInput,
  type RemoteWorkerExecutionScope,
  type RemoteWorkerExecutorShape,
} from "./remoteLease.ts";
import {
  admitRemotePiRun,
  persistRemotePiReceipt,
  prepareRemotePiWorkspace,
  readRemotePiGrant,
  readRemotePiReceipt,
} from "./remotePiAdmission.ts";

interface PendingInteraction {
  readonly requestId: string;
  readonly kind: "approval" | "question";
  readonly method: AgentRuntimeInteractionResponseInput["method"];
}

interface ActiveWorker {
  receipt: ExecutorReceipt;
  session?: AgentRuntimeSession | undefined;
  readonly pendingInteractions: Map<string, PendingInteraction>;
  readonly resolvedInteractions: Map<string, string>;
  fiber?: Fiber.Fiber<void>;
}

const canonicalResponseDigest = (response: WorkRuntimeRequestResponse): string => {
  if (response.kind === "approval") {
    return JSON.stringify(["approval", response.decision, response.feedback ?? null]);
  }
  const sortedAnswers = Object.keys(response.answers)
    .toSorted()
    .map((key) => [key, response.answers[key]]);
  return JSON.stringify(["user_input", sortedAnswers]);
};

const toNativeInteractionResponse = (
  pending: PendingInteraction,
  response: WorkRuntimeRequestResponse,
): AgentRuntimeInteractionResponseInput => {
  if (response.kind === "approval") {
    const decision =
      response.decision === "accept" || response.decision === "acceptForSession"
        ? "accept"
        : response.decision === "cancel"
          ? "cancel"
          : "decline";
    return {
      requestId: pending.requestId,
      method: pending.method,
      decision,
      confirmed: decision === "accept",
      cancelled: decision === "cancel",
      ...(response.feedback === undefined ? {} : { text: response.feedback }),
    };
  }
  return {
    requestId: pending.requestId,
    method: pending.method,
    answers: response.answers,
  };
};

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
    const kind = event.approvalKind ? "approval" : "question";
    const method: AgentRuntimeInteractionResponseInput["method"] =
      event.kind === "status_notice" ? "confirm" : event.kind;
    worker.pendingInteractions.set(event.requestId, {
      requestId: event.requestId,
      kind,
      method,
    });
    const nextReturns = worker.receipt.returns.filter((item) => item.returnId !== event.requestId);
    worker.receipt = {
      ...worker.receipt,
      returns: [
        ...nextReturns,
        {
          returnId: event.requestId,
          kind,
          audience: "user",
          prompt: event.message ?? event.title,
        },
      ],
    };
  } else if (event.type === "interaction.resolved") {
    worker.pendingInteractions.delete(event.requestId);
    worker.receipt = {
      ...worker.receipt,
      returns: worker.receipt.returns.filter((item) => item.returnId !== event.requestId),
    };
  } else if (event.type === "turn.settled") {
    worker.pendingInteractions.clear();
    worker.receipt = {
      ...worker.receipt,
      phase: event.outcome === "interrupted" ? "cancelled" : event.outcome,
      resultText: event.assistantText ?? worker.receipt.resultText,
      returns: [],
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
  readonly vcs: VcsDriverRegistry["Service"];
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
  const finishDiff = yield* startRemoteDiff(input.vcs, cwd).pipe(Effect.orElseSucceed(() => null));
  yield* scope.assertCurrent;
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
    toolCeiling: { allowedToolIds: scope.allowedToolIds },
    allowedSkills: [],
    executionIdentity: admitted.execution,
    mcpConfig: config,
  });
  const session = yield* driver.auth?.withAccess?.(opening) ?? opening;
  worker.session = session;
  yield* Effect.ensuring(
    Effect.gen(function* () {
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
        (event) =>
          Effect.gen(function* () {
            // A poll may settle the attempt once it sees a terminal phase. Publish it with its
            // artifact in one step, and never let a late capture overwrite cancellation.
            if (event.type === "turn.settled" && event.outcome !== "interrupted" && finishDiff) {
              const diff = yield* scope.assertCurrent.pipe(
                Effect.andThen(finishDiff),
                Effect.tap(() => scope.assertCurrent),
                Effect.orElseSucceed(() => null),
              );
              if (diff && worker.receipt.phase === "running") {
                worker.receipt = {
                  ...worker.receipt,
                  diff,
                  diffRef: remoteDiffRef(worker.receipt.runId, diff.patch),
                };
              }
            }
            applyEvent(worker, event);
          }),
      );
      if (worker.receipt.phase === "running") {
        worker.receipt = { ...worker.receipt, phase: "failed", returns: [] };
      }
    }),
    Effect.sync(() => {
      if (worker.session === session) worker.session = undefined;
      worker.pendingInteractions.clear();
    }),
  );
});

const failRunningWorker = (worker: ActiveWorker) => {
  if (worker.receipt.phase === "running") {
    worker.receipt = { ...worker.receipt, phase: "failed", returns: [] };
  }
};

const releaseWorker = (workers: Map<string, ActiveWorker>, key: string, worker: ActiveWorker) => {
  if (workers.get(key) === worker) {
    workers.delete(key);
  }
};

const persistAndRelease = (
  workers: Map<string, ActiveWorker>,
  context: Context.Context<Effect.Services<ReturnType<typeof persistRemotePiReceipt>>>,
  key: string,
  worker: ActiveWorker,
) =>
  Effect.suspend(() => persistRemotePiReceipt(key, worker.receipt)).pipe(
    Effect.provide(context),
    Effect.tap(() =>
      Effect.sync(() => {
        if (worker.receipt.phase !== "running") releaseWorker(workers, key, worker);
      }),
    ),
  );

const readActiveOrStoredReceipt = Effect.fn("RemotePiExecutor.read")(function* (
  workers: Map<string, ActiveWorker>,
  context: Context.Context<Effect.Services<ReturnType<typeof persistRemotePiReceipt>>>,
  key: string,
) {
  const worker = workers.get(key);
  if (worker) {
    if (worker.receipt.phase !== "running") {
      yield* persistAndRelease(workers, context, key, worker).pipe(
        Effect.catchCause((cause) =>
          // A terminal lease can reproduce ordinary fields, but only the durable native
          // receipt holds the patch. Keep it retryable until those bytes are committed.
          worker.receipt.diff
            ? Effect.fail("unavailable" as const)
            : Effect.logWarning("Failed to persist remote Pi worker receipt on read", cause),
        ),
      );
    }
    return worker.receipt;
  }
  return yield* readRemotePiReceipt(key).pipe(
    Effect.provide(context),
    Effect.mapError(() => "unavailable" as const),
  );
});

const answerActiveWorker = Effect.fn("RemotePiExecutor.answerActive")(function* (
  workers: Map<string, ActiveWorker>,
  input: RemoteWorkerAnswerInput,
) {
  const worker = workers.get(input.receiptKey);
  if (!worker || worker.receipt.phase !== "running" || worker.receipt.runId !== input.runId) {
    return yield* Effect.fail("denied" as const);
  }
  const digest = canonicalResponseDigest(input.response);
  const priorDigest = worker.resolvedInteractions.get(input.returnId);
  if (priorDigest !== undefined) {
    if (priorDigest === digest) {
      return { receipt: worker.receipt, alreadyResolved: true };
    }
    return yield* Effect.fail("denied" as const);
  }
  const pending = worker.pendingInteractions.get(input.returnId);
  const session = worker.session;
  if (!pending || !session) return yield* Effect.fail("denied" as const);
  if ((pending.kind === "approval") !== (input.response.kind === "approval")) {
    return yield* Effect.fail("denied" as const);
  }
  yield* session
    .respondToInteraction(toNativeInteractionResponse(pending, input.response))
    .pipe(Effect.mapError(() => "unavailable" as const));
  worker.resolvedInteractions.set(input.returnId, digest);
  worker.pendingInteractions.delete(input.returnId);
  worker.receipt = {
    ...worker.receipt,
    returns: worker.receipt.returns.filter((item) => item.returnId !== input.returnId),
  };
  return { receipt: worker.receipt, alreadyResolved: false };
});

/** Sessions and their process finalizers are owned by the receiver layer's scope. */
const makeProductionRemoteWorkerExecutor = Effect.fn("RemotePiExecutor.make")(function* () {
  const lifetime = yield* Effect.scope;
  const registry = yield* ProviderAdapterRegistryV2;
  const vcs = yield* VcsDriverRegistry;
  const credentials = yield* ProviderMcpCredentialPort.ProviderMcpCredentialPort;
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof admitRemotePiRun>>
    | Effect.Services<ReturnType<typeof prepareRemotePiWorkspace>>
  >();
  const workers = new Map<string, ActiveWorker>();
  const mutex = yield* Semaphore.make(1);

  const read = (key: string) => readActiveOrStoredReceipt(workers, context, key);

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
            pendingInteractions: new Map(),
            resolvedInteractions: new Map(),
          };
          // Admission rechecks the frozen grant in the same transaction as the durable run.
          const admitted = yield* admitRemotePiRun(input, frozenScope, worker.receipt);
          const config = yield* credentials.issue({
            threadId: admitted.threadId,
            providerInstanceId: admitted.snapshot.modelSelection.instanceId,
            execution: admitted.execution,
            capabilities: new Set(),
            subagent: true,
          });
          workers.set(input.receiptKey, worker);
          const run = Effect.scoped(
            runRemotePiTurn({
              vcs,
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
                Effect.andThen(Effect.sync(() => failRunningWorker(worker))),
              ),
            ),
            Effect.ensuring(credentials.revokeProviderSession(config.providerSessionId)),
            Effect.ensuring(
              persistAndRelease(workers, context, input.receiptKey, worker).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Failed to persist remote Pi worker receipt", cause),
                ),
              ),
            ),
          );
          const accepted = worker.receipt;
          worker.fiber = yield* run.pipe(Effect.forkIn(lifetime));
          return accepted;
        }).pipe(
          Effect.provide(context),
          Effect.mapError((error) =>
            error === "denied" ? ("denied" as const) : ("unavailable" as const),
          ),
        ),
      );
    },
  );

  const answer = Effect.fn("RemotePiExecutor.answer")(function* (input: RemoteWorkerAnswerInput) {
    const answered = yield* mutex.withPermits(1)(answerActiveWorker(workers, input));
    // The native session can finish while acknowledging an interaction.
    if (answered.receipt.diff && !(yield* read(input.receiptKey)))
      return yield* Effect.fail("unavailable" as const);
    return answered;
  });

  const stop = Effect.fn("RemotePiExecutor.stop")(function* (key: string) {
    const worker = workers.get(key);
    if (!worker) {
      const receipt = yield* read(key);
      return receipt ?? (yield* Effect.fail("unknown" as const));
    }
    if (worker.receipt.phase !== "running") {
      yield* persistAndRelease(workers, context, key, worker).pipe(
        Effect.mapError(() => "unavailable" as const),
      );
      return worker.receipt;
    }
    // Mark before interrupt: late native events cannot turn cancellation into completion.
    worker.receipt = { ...worker.receipt, phase: "cancelled", returns: [] };
    worker.pendingInteractions.clear();
    if (worker.fiber) yield* Fiber.interrupt(worker.fiber);
    yield* persistAndRelease(workers, context, key, worker).pipe(
      Effect.mapError(() => "unavailable" as const),
    );
    return worker.receipt;
  });
  return { accept, read, stop, answer } satisfies RemoteWorkerExecutorShape;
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
