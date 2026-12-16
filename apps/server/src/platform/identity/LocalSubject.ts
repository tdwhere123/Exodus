import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Only the singleton created by the data-root migration can name the local owner.
export const readLocalSubjectId = Effect.fn("LocalSubject.read")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [owner] = yield* sql<{
    id: string;
  }>`SELECT subject_id AS id FROM exodus_local_subject WHERE owner='user'`;
  if (!owner?.id) return yield* Effect.die("Missing local owner after migration");
  return owner.id;
});
