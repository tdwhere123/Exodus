import { OrchestrationDispatchCommandError } from "@exodus/contracts/execution";
import { ScheduledTaskError } from "@exodus/contracts/legacy-ade";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ScratchThreadPromotion from "../../legacy-ade/threads/ScratchThreadPromotion.ts";
import { LegacyCollaborationRpcExtension } from "../../transport/ws/handlers/collaborationHandlers.ts";
import { LegacyScratchThreadPromotionExtension } from "../../transport/ws/handlers/projectWorkspaceHandlers.ts";

const retiredScheduledTasksError = () =>
  Effect.fail(
    new ScheduledTaskError({
      message: "Native scheduled tasks have been retired. Use Exodus Automation instead.",
    }),
  );

// Phase-2 mobile still declares the legacy scheduled-task WS RPC group; answer with an empty
// read stream and explicit retirement errors without keeping native scheduled-task execution.
const layerLegacyCollaborationWsExtension = Layer.succeed(LegacyCollaborationRpcExtension, () =>
  Effect.succeed({
    [WS_METHODS.scheduledTasksSubscribe]: () => Stream.succeed({ tasks: [] }),
    [WS_METHODS.scheduledTasksUpsert]: retiredScheduledTasksError,
    [WS_METHODS.scheduledTasksSetEnabled]: retiredScheduledTasksError,
    [WS_METHODS.scheduledTasksDelete]: retiredScheduledTasksError,
    [WS_METHODS.scheduledTasksRunNow]: retiredScheduledTasksError,
    [WS_METHODS.scheduledTasksRotateWebhookToken]: retiredScheduledTasksError,
    [WS_METHODS.scheduledTasksListWebhookDeliveries]: retiredScheduledTasksError,
    [WS_METHODS.scheduledTasksGetWebhookDelivery]: retiredScheduledTasksError,
  }),
);

const layerLegacyScratchPromotionWsExtension = Layer.effect(
  LegacyScratchThreadPromotionExtension,
  Effect.gen(function* () {
    const scratchThreadPromotion = yield* ScratchThreadPromotion.ScratchThreadPromotion;
    return (input) =>
      scratchThreadPromotion
        .promote(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestrationDispatchCommandError({ message: cause.message, cause }),
          ),
        );
  }),
);

export const layerLegacyWsExtensions = Layer.merge(
  layerLegacyCollaborationWsExtension,
  layerLegacyScratchPromotionWsExtension,
);
