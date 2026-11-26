import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { ProviderRuntimeRecoveryService } from "../../orchestration-v2/reactions/ProviderRuntimeRecoveryService.ts";
import { LifecycleService } from "../lifecycle/lifecycleService.ts";
import { RoomRecoveryService } from "../rooms/recovery/roomRecoveryService.ts";
import { unknownNativeEffectReason } from "./nativeEffectRecovery.ts";
import { reconcileObservationSubscriptionsOnStartup } from "./observationRecovery.ts";
import { blockedUnknownEffectReason, StartupBarrierRegistry } from "./startupBarriers.ts";
import { reconcileWorkOnStartup } from "./workRecovery.ts";

const phaseOrder = [
  "barriers",
  "provider_and_observation",
  "domain_reconciliation",
  "ready_for_dispatch",
] as const;

const recover = Effect.fnUntraced(function* () {
  const barriers = yield* StartupBarrierRegistry;
  const provider = yield* ProviderRuntimeRecoveryService;
  const room = yield* RoomRecoveryService;
  const lifecycle = yield* LifecycleService;
  const sql = yield* SqlClient.SqlClient;
  const startedAt = yield* DateTime.now;
  const barrierReport = yield* barriers.loadBarriers();
  const barriersAt = yield* DateTime.now;
  const nativeRecovery = yield* provider.recover;
  const observationRecovery = yield* reconcileObservationSubscriptionsOnStartup(
    DateTime.formatIso(startedAt),
  );
  const observationsAt = yield* DateTime.now;
  const roomRecovery = yield* room.reconcile({ processLost: true });
  const workRecovery = yield* reconcileWorkOnStartup();
  const deletionJobs = yield* lifecycle.resumeIncompleteDeletionJobs();
  const domainAt = yield* DateTime.now;
  const [held] = yield* sql<{ count: number }>`
    SELECT
      (SELECT count(*) FROM orchestration_v2_effect_outbox effect
       WHERE effect.status = 'cancelled'
         AND effect.last_error IN (${unknownNativeEffectReason}, ${blockedUnknownEffectReason})
         AND NOT (effect.effect_type = 'exodus.native.dispatch' AND EXISTS (
           SELECT 1 FROM exodus_recipient_deliveries delivery
           JOIN exodus_execution_bindings binding ON binding.binding_id = delivery.binding_id
           WHERE delivery.status = 'unknown' AND binding.thread_id = effect.thread_id
             AND delivery.command_id = json_extract(effect.payload_json, '$.message.messageId')
         )))
      + (SELECT count(*) FROM exodus_recipient_deliveries WHERE status = 'unknown') AS count
  `;
  const readyAt = yield* DateTime.now;
  const elapsed = (start: DateTime.Utc, end: DateTime.Utc) =>
    DateTime.toEpochMillis(end) - DateTime.toEpochMillis(start);

  return {
    phaseOrder,
    phaseTimingsMs: {
      barriers: elapsed(startedAt, barriersAt),
      provider_and_observation: elapsed(barriersAt, observationsAt),
      domain_reconciliation: elapsed(observationsAt, domainAt),
      ready_for_dispatch: elapsed(domainAt, readyAt),
    },
    barriers: barrierReport,
    nativeRecovery,
    observationRecovery,
    roomRecovery,
    workRecovery,
    unknownEffectsHeld: held?.count ?? 0,
    deletionJobs: deletionJobs.map(({ job }) => ({
      botId: job.botId,
      jobId: job.jobId,
      status: job.status,
    })),
  };
});

type Recovery = ReturnType<typeof recover>;
type ExodusStartupRecoveryReport = Effect.Success<Recovery>;

export class ExodusRecoveryService extends Context.Service<
  ExodusRecoveryService,
  {
    readonly recoverOnStartup: () => Effect.Effect<
      ExodusStartupRecoveryReport,
      Effect.Error<Recovery>
    >;
  }
>()("@exodus/server/exodus/recovery/exodusRecoveryService") {}

export const layer = Layer.effect(
  ExodusRecoveryService,
  Effect.gen(function* () {
    const context = yield* Effect.context<Effect.Services<Recovery>>();
    return ExodusRecoveryService.of({
      recoverOnStartup: Effect.fn("ExodusRecoveryService.recoverOnStartup")(() =>
        recover().pipe(Effect.provideContext(context)),
      ),
    });
  }),
);
