import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";

/** The standalone journey runner seeds only after the production baseline commits. */
export const createJourneyDatabase = (filename: string) =>
  runMigrations().pipe(Effect.provide(NodeSqliteClient.layer({ filename })), Effect.runPromise);
