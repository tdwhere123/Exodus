import type { ModelSelection, OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { normalizeModelMetricLabel } from "../../../../platform/observability/Attributes.ts";
import {
  providerTurnDuration,
  providerTurnsTotal,
  withMetrics,
} from "../../../../platform/observability/Metrics.ts";
import {
  ProviderAdapterInterruptTimeoutError,
  ProviderAdapterTurnStartError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2EventSubscription,
  ProviderAdapterV2SessionRuntime,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import type { ProviderRuntimePolicy } from "../../../provider/providerRuntimePolicy.ts";
import { observeSessionActivity as observeActivity } from "../IdleCompactionSession.ts";
import { type ProviderSessionEventSignal, providerThreadLoadKey } from "../liveSessionEntry.ts";
import { PROVIDER_INTERRUPT_TIMEOUT_MS, busyTurnKey } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionSubscribers } from "./sessionSubscribers.ts";
import type { makeIdleThreadUnload } from "./idleThreadUnload.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";
import type { makeProviderThreadAttachment } from "./providerThreadAttachment.ts";

export const makeProviderSessionRuntime = ({
  nextSubscriberId,
  resolveThreadIdleClass,
  subscriberReleaseCleanup,
  holdThreadLoaded,
  unloadForLinkedEnvironments,
  touchActivity,
  isProviderThreadLoaded,
  forgetProviderThreadLoaded,
  markProviderThreadLoaded,
  loadNatively,
  ensureThreadAttached,
  markBusy,
  markIdle,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  "nextSubscriberId" | "resolveThreadIdleClass"
> &
  Pick<ReturnType<typeof makeSessionSubscribers>, "subscriberReleaseCleanup"> &
  Pick<
    ReturnType<typeof makeIdleThreadUnload>,
    "holdThreadLoaded" | "unloadForLinkedEnvironments"
  > &
  Pick<Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>, "touchActivity"> &
  Pick<
    ReturnType<typeof makeProviderThreadAttachment>,
    | "isProviderThreadLoaded"
    | "forgetProviderThreadLoaded"
    | "markProviderThreadLoaded"
    | "loadNatively"
    | "ensureThreadAttached"
    | "markBusy"
    | "markIdle"
  >) => {
  const makeEventSubscription = Effect.fn("ProviderSessionManager.makeEventSubscription")(
    function* (
      subscribers: Ref.Ref<
        ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
      >,
    ): Effect.fn.Return<ProviderAdapterV2EventSubscription> {
      const queue = yield* Queue.unbounded<ProviderSessionEventSignal, Cause.Done>();
      const subscriberId = yield* Ref.getAndUpdate(nextSubscriberId, (value) => value + 1);
      yield* Ref.update(subscribers, (current) => new Map(current).set(subscriberId, queue));
      const close = Ref.modify(subscribers, (current) => {
        if (!current.has(subscriberId)) return [false, current] as const;
        const updated = new Map(current);
        updated.delete(subscriberId);
        return [true, updated] as const;
      }).pipe(
        Effect.flatMap((removed) =>
          removed
            ? Queue.clear(queue).pipe(Effect.andThen(Queue.end(queue)), Effect.asVoid)
            : Effect.void,
        ),
        // Detached so the consumer's run failure is not ordered behind release cleanup.
        Effect.andThen(
          Effect.suspend(() => {
            const cleanup = subscriberReleaseCleanup.get(queue);
            subscriberReleaseCleanup.delete(queue);
            return cleanup === undefined ? Effect.void : Effect.forkDetach(cleanup);
          }),
        ),
      );
      const events = Stream.fromQueue(queue).pipe(
        Stream.mapEffect((signal) =>
          signal.type === "event" ? Effect.succeed(signal.event) : Effect.failCause(signal.cause),
        ),
        Stream.ensuring(close),
      );
      return { events, close } satisfies ProviderAdapterV2EventSubscription;
    },
  );

  const decorateRuntime = (
    runtime: ProviderAdapterV2SessionRuntime,
    eventSubscribers: Ref.Ref<
      ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
    >,
  ): ProviderAdapterV2SessionRuntime => {
    const providerSessionId = runtime.providerSessionId;
    const subscribeEvents = makeEventSubscription(eventSubscribers);
    const attachObserved = (threadId: ThreadId) =>
      observeActivity(
        providerSessionId,
        ensureThreadAttached({
          providerSessionId,
          threadId,
          providerInstanceId: runtime.instanceId,
        }),
      );
    const touchAndRun = <A, E>(effect: Effect.Effect<A, E>) =>
      observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
        Effect.andThen(effect),
      );
    const turnMetrics = (operation: string, model?: string) =>
      withMetrics({
        counter: providerTurnsTotal,
        ...(operation === "send" ? { timer: providerTurnDuration } : {}),
        attributes: {
          provider: runtime.driver,
          operation,
          modelFamily: normalizeModelMetricLabel(model),
        },
      });
    const loadKeyFor = (
      providerThread: Parameters<
        ProviderAdapterV2SessionRuntime["resumeThread"]
      >[0]["providerThread"],
      selection?: {
        readonly modelSelection?: ModelSelection;
        readonly runtimePolicy?: ProviderRuntimePolicy;
      },
    ) =>
      providerThreadLoadKey({
        runtime,
        providerThread,
        ...(selection?.modelSelection === undefined
          ? {}
          : { modelSelection: selection.modelSelection }),
        ...(selection?.runtimePolicy === undefined
          ? {}
          : { runtimePolicy: selection.runtimePolicy }),
      });
    const recordLoadedThread = (
      threadId: ThreadId,
      result: {
        readonly loaded: OrchestrationV2ProviderThread;
        readonly linkedEnvironments: boolean | null | undefined;
      },
      selection?: Parameters<typeof loadKeyFor>[1],
    ) =>
      markProviderThreadLoaded({
        providerSessionId,
        threadId,
        providerThreadKey: loadKeyFor(result.loaded, selection),
        linkedEnvironments: result.linkedEnvironments,
      }).pipe(Effect.as(result.loaded));
    return {
      ...runtime,
      // Pi replaces its session snapshot as metadata changes.
      get providerSession() {
        return runtime.providerSession;
      },
      subscribeEvents,
      events: Stream.unwrap(
        subscribeEvents.pipe(Effect.map((subscription) => subscription.events)),
      ),
      ensureThread: (input) =>
        attachObserved(input.threadId).pipe(
          Effect.andThen(loadNatively(runtime.ensureThread(input))),
          Effect.flatMap((result) => recordLoadedThread(input.threadId, result, input)),
        ),
      resumeThread: (input) => {
        const threadId = input.threadId ?? input.providerThread.appThreadId;
        if (threadId === null || threadId === undefined) return runtime.resumeThread(input);
        const providerThreadKey = loadKeyFor(input.providerThread, input);
        return attachObserved(threadId).pipe(
          Effect.andThen(
            holdThreadLoaded({
              providerSessionId,
              threadId,
              providerThread: input.providerThread,
            }),
          ),
          Effect.andThen(
            unloadForLinkedEnvironments({
              providerSessionId,
              threadId,
              providerThread: input.providerThread,
            }),
          ),
          Effect.andThen(
            isProviderThreadLoaded({ providerSessionId, threadId, providerThreadKey }),
          ),
          Effect.flatMap((loaded) =>
            loaded
              ? Effect.succeed({ loaded: input.providerThread, linkedEnvironments: undefined })
              : loadNatively(runtime.resumeThread(input)),
          ),
          Effect.flatMap((result) => recordLoadedThread(threadId, result, input)),
        );
      },
      forkThread: (input) =>
        attachObserved(input.targetThreadId).pipe(
          Effect.andThen(loadNatively(runtime.forkThread(input))),
          Effect.flatMap((result) => recordLoadedThread(input.targetThreadId, result, input)),
        ),
      startTurn: (input) =>
        attachObserved(input.threadId).pipe(
          // Failed or stopped starts may omit turn.settled; clear their turns so sessions can idle.
          Effect.andThen(
            holdThreadLoaded({
              providerSessionId,
              threadId: input.threadId,
              providerThread: input.providerThread,
            }),
          ),
          Effect.andThen(resolveThreadIdleClass(input.threadId, undefined, input.appThread)),
          Effect.flatMap((idleClass) =>
            Effect.acquireUseRelease(
              markBusy(
                providerSessionId,
                busyTurnKey(input.providerThread.id, input.runOrdinal),
                runtime,
                input.threadId,
                idleClass,
              ).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
                    providerSessionId,
                    cause,
                  }).pipe(Effect.as(true)),
                ),
                // A release between attach and markBusy leaves nothing to mark: fail the
                // start instead of running it on a runtime being torn down.
                Effect.flatMap((marked) =>
                  marked
                    ? Effect.void
                    : Effect.fail(
                        new ProviderAdapterTurnStartError({
                          driver: runtime.driver,
                          threadId: input.threadId,
                          providerThreadId: input.providerThread.id,
                          runId: input.runId,
                          cause: "The provider session was released while the turn started.",
                        }),
                      ),
                ),
              ),
              () => runtime.startTurn(input).pipe(turnMetrics("send", input.modelSelection.model)),
              (_, exit) =>
                Exit.isFailure(exit)
                  ? observeActivity(
                      providerSessionId,
                      markIdle(providerSessionId, input.providerThread.id, input.runOrdinal),
                    ).pipe(
                      // A failed start can leave its native thread gone (Claude rejecting a
                      // resume), so the next start must ask the adapter to resume it again.
                      Effect.andThen(
                        forgetProviderThreadLoaded({
                          providerSessionId,
                          threadId: input.threadId,
                          runtime,
                        }),
                      ),
                    )
                  : Effect.void,
            ),
          ),
        ),
      steerTurn: (input) => touchAndRun(runtime.steerTurn(input).pipe(turnMetrics("steer"))),
      // A provider starved of memory can stop answering, so no caller may wait on it unbounded.
      interruptTurn: (input) =>
        touchAndRun(
          runtime.interruptTurn(input).pipe(
            Effect.timeoutOrElse({
              duration: PROVIDER_INTERRUPT_TIMEOUT_MS,
              orElse: () =>
                Effect.fail(
                  new ProviderAdapterInterruptTimeoutError({
                    driver: runtime.driver,
                    providerThreadId: input.providerThread.id,
                    providerTurnId: input.providerTurnId,
                    timeoutMs: PROVIDER_INTERRUPT_TIMEOUT_MS,
                  }),
                ),
            }),
            turnMetrics("interrupt"),
          ),
        ),
      respondToRuntimeRequest: (input) =>
        touchAndRun(
          runtime.respondToRuntimeRequest(input).pipe(turnMetrics("runtime-request-response")),
        ),
    };
  };

  return { decorateRuntime };
};
