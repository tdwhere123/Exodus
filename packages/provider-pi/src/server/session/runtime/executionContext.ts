import * as Effect from "effect/Effect";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import { type PiSessionCore } from "./sessionCore.ts";

export function makePiExecutionContext(
  core: Pick<PiSessionCore, "credential" | "execution" | "protocolError">,
) {
  const { protocolError } = core;
  let contextDeliveryId: string | undefined;
  const steerAssemblyIds = new Set<string>();
  const finishExodusSteer = Effect.fn("PiAdapter.finishExodusSteer")(function* (
    assemblyId: string | undefined,
    deliveryId = contextDeliveryId,
  ) {
    if (assemblyId === undefined || !steerAssemblyIds.delete(assemblyId)) return;
    if (deliveryId !== undefined) {
      yield* core.credential?.finishSteerContext?.(deliveryId, assemblyId) ?? Effect.void;
    }
  }, Effect.uninterruptible);
  const finishExodusContext = Effect.fn("PiAdapter.finishExodusContext")(function* () {
    const deliveryId = contextDeliveryId;
    contextDeliveryId = undefined;
    if (deliveryId === undefined) return;
    yield* core.credential?.finishContext?.(deliveryId) ?? Effect.void;
    yield* Effect.forEach(steerAssemblyIds, (id) => finishExodusSteer(id, deliveryId), {
      discard: true,
    });
  }, Effect.uninterruptible);
  const armExodusContext = Effect.fn("PiAdapter.armExodusContext")(function* (
    assembled: ProviderAdapter.ProviderAdapterV2AssembledContext | undefined,
  ) {
    if (assembled === undefined) {
      if (core.execution !== undefined)
        return yield* protocolError("Protected Pi turns require assembled Run context");
      return;
    }
    contextDeliveryId = yield* (
      core.credential?.armContext?.(assembled.stablePrefix, assembled.assemblyId) ??
        Effect.undefined
    );
    if (contextDeliveryId === undefined) {
      return yield* protocolError("Pi cannot register context for this Run");
    }
  });

  const registerExodusSteer = Effect.fn("PiAdapter.registerExodusSteer")(function* (
    assembled: ProviderAdapter.ProviderAdapterV2AssembledContext | undefined,
  ) {
    if (core.execution === undefined) return;
    if (
      assembled === undefined ||
      contextDeliveryId === undefined ||
      !(yield* (
        core.credential?.registerSteerContext?.(contextDeliveryId, assembled.assemblyId) ??
          Effect.succeed(false)
      ))
    ) {
      return yield* protocolError("Pi cannot register steer context for this Run");
    }
    steerAssemblyIds.add(assembled.assemblyId);
  });

  return { armExodusContext, registerExodusSteer, finishExodusContext, finishExodusSteer };
}
