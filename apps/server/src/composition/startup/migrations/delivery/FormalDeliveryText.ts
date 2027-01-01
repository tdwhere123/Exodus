import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Only explicitly delivered, verified, bounded text may be retained with its
  // immutable restricted Work source. Existing references remain unchanged.
  yield* sql`ALTER TABLE exodus_source_refs ADD COLUMN retained_text TEXT
    CHECK (retained_text IS NULL OR (
      owner_kind = 'restricted_work' AND native_kind = 'work_artifact'
      AND owner_id = native_scope_id AND publication_status = 'committed'
      AND deleted_at IS NULL AND revision = 1 AND instr(retained_text, char(0)) = 0
      AND octet_length(retained_text) <= 1048576
      AND json_extract(metadata_json, '$.location.kind') IS 'project_relative'
      AND json_extract(metadata_json, '$.byteSize') IS octet_length(retained_text)
    ))`;
});
