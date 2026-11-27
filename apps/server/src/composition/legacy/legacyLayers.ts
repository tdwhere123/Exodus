import {
  PullRequestWatchFactWriteError,
  PullRequestWatchPort,
  type PullRequestWatchPortShape,
} from "../../execution/engine/policy/pullRequestWatchPort.ts";
import { readPullRequestWatchBinding, verifyAndRecordWakeAuthorization } from "../../legacy-ade/pull-request-watch/PullRequestWakeAuthorization.ts";
import { combinePullRequestWatchWakes } from "../../legacy-ade/pull-request-watch/pullRequestWatch.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../../access/secrets/ServerSecretStore.ts";
import * as ResourceCleanupService from "../../execution/engine/reactions/ResourceCleanupService.ts";
import {
  CLOUD_ENDPOINT_RUNTIME_CONFIG,
  decodeRuntimeConfig,
  RELAY_URL_SECRET,
} from "../../host/connection/relay/config/config.ts";
import * as PullRequestWatchReactor from "../../legacy-ade/pull-request-watch/PullRequestWatchReactor.ts";
import { writePullRequestWatchFactsInTx } from "../../legacy-ade/pull-request-watch/pullRequestWatchDelivery.ts";
import { PullRequestWatchFactBatch } from "../../legacy-ade/pull-request-watch/pullRequestWatchFacts.ts";
import * as PullRequestWatchService from "../../legacy-ade/pull-request-watch/PullRequestWatchService.ts";
import * as ScheduledTaskService from "../../legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";
import * as RelayDeliveryProof from "../../legacy-ade/scheduled-tasks/webhook/RelayDeliveryProof.ts";
import * as ScratchThreadPromotion from "../../legacy-ade/threads/ScratchThreadPromotion.ts";
import * as OrchestrationEventStore from "../../platform/sqlite/OrchestrationEventStore.ts";
import * as RuntimeLayer from "../runtime/runtimeLayer.ts";

export const layerPullRequestWatchFactCommit = Layer.effect(
  PullRequestWatchPort,
  Effect.map(
    OrchestrationEventStore.OrchestrationEventStore,
    ({ notifyExodusCommitted }): PullRequestWatchPortShape => ({
      classifyTarget: Effect.fn("PullRequestWatchPort.classifyTarget")((sql, threadId) =>
        readPullRequestWatchBinding(sql, threadId).pipe(
          Effect.map((binding): "native" | "exodus" =>
            binding === undefined ? "native" : "exodus",
          ),
        ),
      ),
      authorizeWake: Effect.fn("PullRequestWatchPort.authorizeWake")((input) =>
        verifyAndRecordWakeAuthorization({ ...input, authorization: input.authorization }).pipe(
          Effect.map((decision): "native" | "exodus" | "suppressed" =>
            decision.allowed ? decision.subject : "suppressed",
          ),
        ),
      ),
      combineWakes: combinePullRequestWatchWakes,
      readFactBatch: PullRequestWatchFactBatch,
      writeFacts: Effect.fn("PullRequestWatchPort.writeFacts")((events, batch) =>
        writePullRequestWatchFactsInTx(events, batch, notifyExodusCommitted).pipe(
          Effect.catchTags({
            ObservationWriteConflict: (error) =>
              Effect.fail(new PullRequestWatchFactWriteError({ message: error.message })),
          }),
        ),
      ),
    }),
  ),
).pipe(Layer.provide(RuntimeLayer.layerEventInfrastructure));

export const layerScheduledTaskWebhookOrigin = Layer.effect(
  ScheduledTaskService.ScheduledTaskWebhookOrigin,
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    return Effect.gen(function* () {
      const [relayUrl, tunnelConfig] = yield* Effect.all([
        secrets.get(RELAY_URL_SECRET),
        secrets.get(CLOUD_ENDPOINT_RUNTIME_CONFIG),
      ]).pipe(Effect.orElseSucceed(() => [Option.none(), Option.none()] as const));
      if (Option.isNone(relayUrl) || Option.isNone(tunnelConfig)) {
        return { relayHookBaseUrl: null };
      }
      const config = decodeRuntimeConfig(new TextDecoder().decode(tunnelConfig.value));
      return {
        relayHookBaseUrl: ScheduledTaskService.relayHookBaseUrl({
          relayUrl: new TextDecoder().decode(relayUrl.value),
          tunnelName: Option.isSome(config) ? config.value.tunnelName : undefined,
        }),
      };
    });
  }),
);

export const layerScheduledTaskProvided = ScheduledTaskService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      RuntimeLayer.layerThreadLaunchProvided,
      RuntimeLayer.layerThreadManagementProvided,
      RuntimeLayer.layerSecretRequestsProvided,
      RuntimeLayer.layerObservationExecutionAdmission,
    ),
  ),
  RuntimeLayer.withRuntimeInfrastructure,
);

export const layerScratchThreadPromotionProvided = ScratchThreadPromotion.layer.pipe(
  Layer.provide(
    Layer.merge(RuntimeLayer.layerThreadManagementProvided, layerScheduledTaskProvided).pipe(
      Layer.provideMerge(RuntimeLayer.layerProjectService),
    ),
  ),
  RuntimeLayer.withRuntimeInfrastructure,
);

export const layerScheduledTaskCleanup = Layer.effect(
  ResourceCleanupService.ScheduledTaskCleanup,
  Effect.map(ScheduledTaskService.ScheduledTaskService, (scheduledTasks) =>
    Effect.fn("ResourceCleanupService.cleanupScheduledTasks")((threadId) =>
      scheduledTasks.deleteForThread(threadId).pipe(
        Effect.mapError((cause) =>
          new ResourceCleanupService.ResourceCleanupError({
            operation: "scheduled-tasks",
            threadId,
            cause,
          }),
        ),
      ),
    ),
  ),
);

export const layerResourceCleanupProvided = ResourceCleanupService.layer.pipe(
  Layer.provide(layerScheduledTaskCleanup.pipe(Layer.provide(layerScheduledTaskProvided))),
);

export const layerPullRequestWatch = PullRequestWatchService.layer;

export const layerPullRequestWatchReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    const service = yield* PullRequestWatchReactor.PullRequestWatchReactor;
    yield* service.start();
  }),
).pipe(Layer.provide(PullRequestWatchReactor.layer));

export const layerRelayDeliveryProof = RelayDeliveryProof.layer;

export const layerProductionWithLegacy = RuntimeLayer.layerProduction.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerResourceCleanupProvided,
      layerScheduledTaskProvided,
      layerScratchThreadPromotionProvided,
    ),
  ),
  Layer.provideMerge(layerPullRequestWatchFactCommit),
  Layer.provide(layerScheduledTaskWebhookOrigin),
);
