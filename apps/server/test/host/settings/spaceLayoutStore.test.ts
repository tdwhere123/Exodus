import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SpaceLayout from "../../../src/host/settings/spaceLayout.ts";
import * as ServerEnvironment from "../../../src/platform/identity/ServerEnvironmentTag.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

const environment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(EnvironmentId.make("env-layout-commit")),
  getDescriptor: Effect.die("unused"),
});

const persistence = Layer.mergeAll(SqlitePersistence.layerMemory, environment).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("acknowledges the committed layout, not a newer writer's layout", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const latestLayout = { layout: { width: 500 }, viewOverrides: {} };
    // Another window can read revision 1 and commit revision 2 before the first
    // window receives the response for revision 1.
    const racingSql = new Proxy(sql, {
      get(target, property, receiver) {
        if (property !== "withTransaction") return Reflect.get(target, property, receiver);
        const withTransaction: typeof sql.withTransaction = (effect) =>
          sql.withTransaction(effect).pipe(
            Effect.tap(() =>
              sql`UPDATE exodus_space_layout
                  SET revision = 2, document_json = ${JSON.stringify(latestLayout)}
                  WHERE scope_key = ${"env-layout-commit"} AND revision = 1`.pipe(Effect.orDie),
            ),
          );
        return withTransaction;
      },
    });
    const layouts = yield* SpaceLayout.SpaceLayoutStore.pipe(
      Effect.provide(SpaceLayout.layer),
      Effect.provideService(SqlClient.SqlClient, racingSql),
    );
    expect(
      yield* layouts.put({ expectedRevision: 0, layout: { width: 420 }, viewOverrides: {} }),
    ).toEqual({ revision: 1, layout: { width: 420 }, viewOverrides: {} });
    expect(yield* layouts.read()).toEqual({ revision: 2, ...latestLayout });
  }).pipe(Effect.provide(persistence)),
);
