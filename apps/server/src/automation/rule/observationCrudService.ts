import {
  ObservationCrudCommands,
  forgeSourceKind,
  type ObservationCrudCommandTag,
} from "@exodus/contracts/observation";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as SqlClient from "effect/sql/SqlClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  CommandAdmission,
  type PreconditionError,
} from "../../execution/binding/CommandAdmission.ts";
import { NewsSource } from "../../observation/subscription/newsSource.ts";
import { ForgeSource, type ForgeBinding } from "../../observation/subscription/forgeSource.ts";
import { ScheduleDueHint } from "../../observation/subscription/ScheduleDueHint.ts";
import { notifyObservationCommitted } from "../../observation/truth/observationStore.ts";
import {
  createRule,
  denyPendingRuleDeliveriesInTx,
  revokeRule,
  setRuleStatus,
  updateRule,
} from "./automationRuleCrud.ts";
import {
  createSubscription,
  prepareSubscriptionTarget,
  deleteSubscription,
  setSubscriptionStatus,
  updateSubscription,
} from "../../observation/subscription/subscriptionCrud.ts";

export { ObservationCrudCommands, type ObservationCrudCommandTag };

const writeInTx = Effect.fn("ObservationCrud.write")(function* (
  envelope: CommandEnvelope<ObservationCrudCommandTag>,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
  binding: ForgeBinding | undefined,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  switch (envelope.command) {
    case "observation.subscription.create":
      return yield* createSubscription(envelope, now, registry, binding);
    case "observation.subscription.update":
      return yield* updateSubscription(envelope, now, registry, binding);
    case "observation.subscription.pause":
    case "observation.subscription.resume":
      return yield* setSubscriptionStatus(envelope, now, registry);
    case "observation.subscription.delete":
      return yield* deleteSubscription(envelope, now, denyPendingRuleDeliveriesInTx);
    case "automation.rule.create":
      return yield* createRule(envelope, now, registry);
    case "automation.rule.update":
      return yield* updateRule(envelope, now, registry);
    case "automation.rule.pause":
    case "automation.rule.resume":
      return yield* setRuleStatus(envelope, now, registry);
    case "automation.rule.revoke":
      return yield* revokeRule(envelope, now);
  }
});

const make = Effect.gen(function* () {
  const admission = yield* CommandAdmission;
  const scheduleDueHint = yield* ScheduleDueHint;
  const configuredNews = Option.getOrUndefined(yield* Effect.serviceOption(NewsSource));
  const configuredForge = Option.getOrUndefined(yield* Effect.serviceOption(ForgeSource));
  const configuredRegistry = Option.getOrUndefined(
    yield* Effect.serviceOption(EnvironmentSourceRegistry),
  );

  const dispatchCommandImpl = Effect.fn("ObservationCrud.dispatchCommand")(function* (
    envelope: CommandEnvelope<ObservationCrudCommandTag>,
  ) {
    const registry =
      Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry)) ??
      configuredRegistry;
    const prepare =
      (envelope.command === "observation.subscription.create" &&
        (envelope.payload.sourceKind === "external.news" ||
          forgeSourceKind(envelope.payload.sourceKind))) ||
      envelope.command === "observation.subscription.update" ||
      envelope.command === "observation.subscription.resume"
        ? prepareSubscriptionTarget(
            envelope,
            Option.getOrUndefined(yield* Effect.serviceOption(NewsSource)) ?? configuredNews,
            Option.getOrUndefined(yield* Effect.serviceOption(ForgeSource)) ?? configuredForge,
            registry,
          ).pipe(
            Effect.catchTags({
              SqlError: () => Effect.fail({ _tag: "internal_fault" } as const),
              SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const),
            }),
          )
        : undefined;
    // Business rejections need the same transactional receipt and replay as successful writes.
    // This slot belongs to one admission only. A replay skips both preparation and the write.
    let rejected: PreconditionError | undefined;
    let prepared: Effect.Success<ReturnType<typeof prepareSubscriptionTarget>>;
    const scheduler = (yield* ScheduleDueHint) ?? scheduleDueHint;
    return yield* admission.admit(
      envelope,
      Effect.gen(function* () {
        if (rejected) return yield* Effect.fail(rejected);
        if (prepared && !(yield* prepared.projectCurrent))
          return yield* Effect.fail({ _tag: "target_invalidated" } as const);
        const value = yield* writeInTx(envelope, registry, prepared?.binding).pipe(
          Effect.provideService(ScheduleDueHint, scheduler),
        );
        if ("rule" in value) {
          const sql = yield* SqlClient.SqlClient;
          yield* sql.afterCommit(notifyObservationCommitted);
        }
        return value;
      }).pipe(
        Effect.map((value) => ({ value, changes: [], effects: [] })),
        Effect.catchTags({
          SchemaError: (cause) =>
            Effect.logError("Observation CRUD row or projection failed validation", cause).pipe(
              Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const)),
            ),
        }),
      ),
      undefined,
      prepare &&
        ((commit) =>
          prepare.pipe(
            Effect.matchEffect({
              onFailure: (error) => {
                if (error._tag === "internal_fault") return Effect.fail(error);
                rejected = error;
                return commit;
              },
              onSuccess: (target) => {
                prepared = target;
                return commit;
              },
            }),
          )),
    );
  });

  function dispatchCommand<K extends ObservationCrudCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatchCommand(envelope: CommandEnvelope<ObservationCrudCommandTag>) {
    return dispatchCommandImpl(envelope);
  }
  return { dispatchCommand };
});

export class ObservationCrud extends Context.Service<
  ObservationCrud,
  Effect.Success<typeof make>
>()("@exodus/server/automation/rule/observationCrudService/ObservationCrud") {}

export const layerObservationCrud = Layer.effect(ObservationCrud, make);
