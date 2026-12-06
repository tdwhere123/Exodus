import {
  SpaceLayoutConflictError,
  SpaceLayoutDocument,
  type SpaceLayoutPutInput,
} from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../../platform/identity/ServerEnvironmentTag.ts";

const emptyDocument = (): SpaceLayoutDocument => ({ revision: 0, layout: {}, viewOverrides: {} });

const StoredLayoutJson = Schema.fromJsonString(
  Schema.Struct({
    layout: Schema.Record(Schema.String, Schema.Unknown),
    viewOverrides: Schema.Record(Schema.String, Schema.Boolean),
  }),
);
const decodeStoredLayout = Schema.decodeUnknownEffect(StoredLayoutJson);
const encodeStoredLayout = Schema.encodeSync(StoredLayoutJson);
const decodeDocument = Schema.decodeUnknownEffect(SpaceLayoutDocument);

export class SpaceLayoutStore extends Context.Service<
  SpaceLayoutStore,
  {
    readonly read: () => Effect.Effect<SpaceLayoutDocument>;
    readonly subscribe: () => Stream.Stream<SpaceLayoutDocument>;
    readonly put: (
      input: SpaceLayoutPutInput,
    ) => Effect.Effect<SpaceLayoutDocument, SpaceLayoutConflictError>;
  }
>()("@exodus/server/host/settings/spaceLayout/SpaceLayoutStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const scopeKey = yield* environment.getEnvironmentId;
  const changes = yield* PubSub.unbounded<SpaceLayoutDocument>();

  const readRow = Effect.gen(function* () {
    const [row] = yield* sql<{ revision: number; documentJson: string }>`
      SELECT revision, document_json AS documentJson
      FROM exodus_space_layout
      WHERE scope_key = ${scopeKey}
    `;
    if (row === undefined) return emptyDocument();
    const stored = yield* decodeStoredLayout(row.documentJson).pipe(Effect.orDie);
    return yield* decodeDocument({
      revision: row.revision,
      layout: stored.layout,
      viewOverrides: stored.viewOverrides,
    }).pipe(Effect.orDie);
  });

  const read = Effect.fn("SpaceLayoutStore.read")(function* () {
    return yield* Effect.orDie(readRow);
  });

  const put = Effect.fn("SpaceLayoutStore.put")(function* (input: SpaceLayoutPutInput) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const documentJson = encodeStoredLayout({
      layout: input.layout,
      viewOverrides: input.viewOverrides,
    });
    const stored = yield* Effect.orDie(
      sql.withTransaction(
        Effect.gen(function* () {
          const revisions =
            input.expectedRevision === 0
              ? yield* sql<{ revision: number }>`
                  INSERT INTO exodus_space_layout (scope_key, revision, document_json, updated_at)
                  SELECT ${scopeKey}, 1, ${documentJson}, ${now}
                  WHERE NOT EXISTS (SELECT 1 FROM exodus_space_layout WHERE scope_key = ${scopeKey})
                  RETURNING revision
                `
              : yield* sql<{ revision: number }>`
                  UPDATE exodus_space_layout
                  SET revision = revision + 1, document_json = ${documentJson}, updated_at = ${now}
                  WHERE scope_key = ${scopeKey} AND revision = ${input.expectedRevision}
                  RETURNING revision
                `;
          // Pair the response with the CAS result before another writer can
          // advance the row. An OK receipt must not acknowledge their layout.
          return { conflict: revisions.length === 0, document: yield* readRow };
        }),
      ),
    );
    if (stored.conflict) return yield* new SpaceLayoutConflictError({ latest: stored.document });
    yield* PubSub.publish(changes, stored.document);
    return stored.document;
  });

  return SpaceLayoutStore.of({
    read,
    put,
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          return Stream.concat(
            Stream.make(yield* Effect.orDie(readRow)),
            Stream.fromSubscription(subscription),
          );
        }),
      ).pipe(Stream.scoped),
  });
});

export const layer = Layer.effect(SpaceLayoutStore, make);
