import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { engineTable1Ddl } from "./v010/engine/engineTable1.ts";
import { engineTable2Ddl } from "./v010/engine/engineTable2.ts";
import { workspaceTable1Ddl } from "./v010/workspace/workspaceTable1.ts";
import { workspaceTable2Ddl } from "./v010/workspace/workspaceTable2.ts";
import { exodusTable1Ddl } from "./v010/product/exodusTable1.ts";
import { exodusTable2Ddl } from "./v010/product/exodusTable2.ts";
import { exodusTable3Ddl } from "./v010/product/exodusTable3.ts";
import { exodusTable4Ddl } from "./v010/product/exodusTable4.ts";
import { exodusTable5Ddl } from "./v010/product/exodusTable5.ts";
import { exodusTable6Ddl } from "./v010/product/exodusTable6.ts";
import { engineIndex1Ddl } from "./v010/engine/engineIndex1.ts";
import { engineIndex2Ddl } from "./v010/engine/engineIndex2.ts";
import { workspaceIndex1Ddl } from "./v010/workspace/workspaceIndex1.ts";
import { exodusIndex1Ddl } from "./v010/product/exodusIndex1.ts";
import { exodusIndex2Ddl, exodusTable7Ddl } from "./v010/product/exodusTable7.ts";
import { engineTrigger1Ddl } from "./v010/engine/engineTrigger1.ts";
import { exodusTrigger1Ddl } from "./v010/product/exodusTrigger1.ts";
import { exodusTrigger2Ddl } from "./v010/product/exodusTrigger2.ts";
import { exodusTrigger3Ddl } from "./v010/product/exodusTrigger3.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const group of [
    engineTable1Ddl,
    engineTable2Ddl,
    workspaceTable1Ddl,
    workspaceTable2Ddl,
    exodusTable1Ddl,
    exodusTable2Ddl,
    exodusTable3Ddl,
    exodusTable4Ddl,
    exodusTable5Ddl,
    exodusTable6Ddl,
    exodusTable7Ddl,
    engineIndex1Ddl,
    engineIndex2Ddl,
    workspaceIndex1Ddl,
    exodusIndex1Ddl,
    exodusIndex2Ddl,
    engineTrigger1Ddl,
    exodusTrigger1Ddl,
    exodusTrigger2Ddl,
    exodusTrigger3Ddl,
  ]) {
    for (const ddl of group) yield* sql.unsafe(ddl);
  }
  yield* sql`INSERT INTO orchestration_v2_projection_metadata (projection_name, schema_version, last_sequence, updated_at)
    VALUES ('thread-projections', 1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;
  yield* sql`INSERT INTO exodus_source_change_counter (id, next_seq) VALUES (1, 0)`;
  yield* sql`INSERT INTO sqlite_sequence (name, seq) VALUES ('exodus_observation_changes', 0)`;
  yield* sql`INSERT INTO exodus_local_subject VALUES ('user', lower(hex(randomblob(16))))`;
});
