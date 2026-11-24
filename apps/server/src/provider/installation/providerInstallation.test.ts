import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as ProviderInstallation from "./providerInstallation.ts";

const instanceId = ProviderInstanceId.make("pi");

it.layer(ProviderInstallation.layer)("ProviderInstallation", (it) => {
  it.effect("rejects managed install start", () =>
    Effect.gen(function* () {
      const installation = yield* ProviderInstallation.ProviderInstallation;
      const error = yield* installation.start({ instanceId }).pipe(Effect.flip);
      assert.instanceOf(error, ProviderSetupError);
      assert.equal(error.operation, "install");
      assert.equal(
        error.detail,
        "Managed installation is not available for this provider instance.",
      );
    }),
  );

  it.effect("rejects managed install cancel, subscribe, and remove", () =>
    Effect.gen(function* () {
      const installation = yield* ProviderInstallation.ProviderInstallation;
      const cancel = yield* installation
        .cancel({ instanceId, operationId: "install-1" })
        .pipe(Effect.flip);
      const subscribe = yield* Stream.runCollect(installation.subscribe({ instanceId })).pipe(
        Effect.flip,
      );
      const remove = yield* installation.remove({ instanceId }).pipe(Effect.flip);
      assert.instanceOf(cancel, ProviderSetupError);
      assert.instanceOf(subscribe, ProviderSetupError);
      assert.instanceOf(remove, ProviderSetupError);
    }),
  );
});
