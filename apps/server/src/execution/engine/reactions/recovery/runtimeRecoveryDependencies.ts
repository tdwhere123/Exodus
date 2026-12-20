import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as EffectOutbox from "../../../outbox/EffectOutbox.ts";
import * as EventSink from "../../commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProjectionStore from "../../projection/ProjectionStore.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";

export const captureRuntimeRecoveryDependencies = Effect.fnUntraced(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const outbox = yield* EffectOutbox.ExecutionOutbox;
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  return { settings, projections, eventSink, ids, outbox, sql };
});
