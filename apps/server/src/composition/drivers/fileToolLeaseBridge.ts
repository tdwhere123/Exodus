import { setFileToolPhaseListener } from "@exodus/provider-pi/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ResourceWriterLease from "../../workspace/files/leases/resourceWriterLease.ts";

/** Pi file tools do not go through WorkspaceFileSystem, so the lease hears them here. */
export const makeFileToolLeaseBridge = <E, R>(
  leases: Layer.Layer<ResourceWriterLease.ResourceWriterLease, E, R>,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* ResourceWriterLease.ResourceWriterLease;
      setFileToolPhaseListener(
        (note) => service.noteFileTool(note),
        (attempt) => service.releaseAttempt(attempt),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => setFileToolPhaseListener(undefined)));
    }),
  ).pipe(Layer.provide(leases));
