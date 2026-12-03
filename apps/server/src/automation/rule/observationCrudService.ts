import {
  ObservationCrudCommands,
  type ObservationCrudCommandTag,
} from "@exodus/contracts/observation";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { ScheduleDueHint } from "../../observation/subscription/ScheduleDueHint.ts";
import { ObservationPollDueHint } from "../../platform/clock/SchedulerDueHints.ts";
import { notifyObservationCommitted } from "../../observation/truth/observationStore.ts";
import {
  createRule,
  denyPendingRuleDeliveriesInTx,
  revokeRule,
  setRuleStatus,
  updateRule,
} from "./automationRuleCrud.ts";
import { canonicalObservationSourceKind } from "../../observation/subscription/sourceKindSupport.ts";
import {
  createSubscription,
  deleteSubscription,
  setSubscriptionStatus,
  updateSubscription,
} from "../../observation/subscription/subscriptionCrud.ts";

export { ObservationCrudCommands, type ObservationCrudCommandTag };

const writeInTx = Effect.fn("ObservationCrud.write")(function* (
  envelope: CommandEnvelope<ObservationCrudCommandTag>,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  switch (envelope.command) {
    case "observation.subscription.create":
      return yield* createSubscription(envelope, now, registry);
    case "observation.subscription.update":
      return yield* updateSubscription(envelope, now, registry);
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
  const configuredRegistry = Option.getOrUndefined(
    yield* Effect.serviceOption(EnvironmentSourceRegistry),
  );

  const dispatchCommandImpl = Effect.fn("ObservationCrud.dispatchCommand")(function* (
    envelope: CommandEnvelope<ObservationCrudCommandTag>,
  ) {
    const registry =
      Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry)) ??
      configuredRegistry;
    const receipt = yield* admission.admit(
      envelope,
      writeInTx(envelope, registry).pipe(
        Effect.map((value) => ({ value, changes: [], effects: [] })),
        Effect.catchTags({
          SchemaError: (cause) =>
            Effect.logError("Observation CRUD row or projection failed validation", cause).pipe(
              Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const)),
            ),
        }),
      ),
    );
    if (receipt.outcome.kind === "success") {
      const value = receipt.outcome.value;
      const pollHint = yield* ObservationPollDueHint;
      if (pollHint !== undefined) yield* pollHint.invalidate;
      if (
        (envelope.command === "observation.subscription.create" ||
          envelope.command === "observation.subscription.update" ||
          envelope.command === "observation.subscription.resume") &&
        typeof value === "object" &&
        value !== null &&
        "subscription" in value &&
        typeof value.subscription === "object" &&
        value.subscription !== null &&
        "sourceKind" in value.subscription &&
        typeof value.subscription.sourceKind === "string" &&
        canonicalObservationSourceKind(value.subscription.sourceKind) ===
          BUILTIN_OBSERVATION_SOURCE_KINDS.schedule
      ) {
        const hint = (yield* ScheduleDueHint) ?? scheduleDueHint;
        if (hint !== undefined) yield* hint.invalidate;
      }
      yield* notifyObservationCommitted;
    }
    return receipt;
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
