import {
  ExecutionAppThreadJson as ExecutionAppThreadJsonSchema,
  ExecutionCheckpointJson as ExecutionCheckpointJsonSchema,
  ExecutionCheckpointScopeJson as ExecutionCheckpointScopeJsonSchema,
  ExecutionContextHandoffJson as ExecutionContextHandoffJsonSchema,
  ExecutionContextTransferJson as ExecutionContextTransferJsonSchema,
  ExecutionConversationMessageJson as ExecutionConversationMessageJsonSchema,
  ExecutionNodeJson as ExecutionNodeJsonSchema,
  ExecutionProviderSessionJson as ExecutionProviderSessionJsonSchema,
  ExecutionProviderThreadJson as ExecutionProviderThreadJsonSchema,
  ExecutionProviderTurnJson as ExecutionProviderTurnJsonSchema,
  ExecutionRunAttemptJson as ExecutionRunAttemptJsonSchema,
  ExecutionRunJson as ExecutionRunJsonSchema,
  ExecutionRuntimeRequestJson as ExecutionRuntimeRequestJsonSchema,
  ExecutionSubagentJson as ExecutionSubagentJsonSchema,
  ExecutionTurnItemJson as ExecutionTurnItemJsonSchema,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ProjectionStoreReadError } from "./errors.ts";

export type PayloadRow = {
  readonly payload_json: string;
};

const ProjectionCheckpointContext = Schema.Struct({
  runs: Schema.Array(
    ExecutionRunJsonSchema.mapFields(({ id, ordinal, status }) => ({ id, ordinal, status })),
  ),
  checkpointScopes: Schema.Array(
    ExecutionCheckpointScopeJsonSchema.mapFields(({ id, runId, kind, cwd }) => ({
      id,
      runId,
      kind,
      cwd,
      // SQLite reads an absent JSON key as null.
      label: Schema.optionalKey(Schema.NullOr(Schema.String)),
      repositoryPath: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })),
  ),
  checkpoints: Schema.Array(
    ExecutionCheckpointJsonSchema.mapFields(
      ({ id, scopeId, runId, ordinalWithinScope, appRunOrdinal, status, ref }) => ({
        id: Schema.optionalKey(id),
        scopeId,
        runId,
        ordinalWithinScope,
        appRunOrdinal,
        status,
        ref,
      }),
    ),
  ),
});
export type ProjectionCheckpointContext = typeof ProjectionCheckpointContext.Type;
export const decodeCheckpointContext = Schema.decodeUnknownEffect(ProjectionCheckpointContext);

const RollbackTargetAttempts = Schema.Array(
  ExecutionRunAttemptJsonSchema.mapFields(({ id, providerTurnId }) => ({
    id,
    providerTurnId,
  })),
);
export type RollbackTargetAttempt = (typeof RollbackTargetAttempts.Type)[number];
export const decodeRollbackTargetAttempts = Schema.decodeUnknownEffect(RollbackTargetAttempts);

const PullRequestThread = ExecutionAppThreadJsonSchema.mapFields(
  ({
    id,
    projectId,
    lineage,
    createdAt,
    updatedAt,
    branch,
    worktreePath,
    archivedAt,
    settledOverride,
    settledAt,
    linkedPullRequest,
    branchPullRequest,
    pullRequests,
  }) => ({
    id,
    projectId,
    lineage,
    createdAt,
    updatedAt,
    branch,
    worktreePath,
    archivedAt,
    settledOverride,
    settledAt,
    linkedPullRequest,
    branchPullRequest,
    pullRequests,
  }),
);
export type PullRequestThread = typeof PullRequestThread.Type;
export const decodePullRequestThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PullRequestThread),
);

export const encodeTimelineSources = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ threadId: Schema.String, id: Schema.NullOr(Schema.String) })),
  ),
);

export const encodeIdList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

export const encodeThreadPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionAppThreadJsonSchema),
);
export const encodeThreadUpdatedAt = Schema.encodeEffect(
  ExecutionAppThreadJsonSchema.fields.updatedAt,
);
export const encodeRunAttemptPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionRunAttemptJsonSchema),
);
export const encodeNodePayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionNodeJsonSchema),
);
export const encodeSubagentPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionSubagentJsonSchema),
);
export const encodeProviderSessionPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionProviderSessionJsonSchema),
);
export const encodeProviderThreadPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionProviderThreadJsonSchema),
);
export const encodeProviderTurnPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionProviderTurnJsonSchema),
);
export const encodeTurnItemPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionTurnItemJsonSchema),
);
// The codec every *Json payload schema uses for timestamps, so index columns match payload_json.
export const encodeCheckpointScopePayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionCheckpointScopeJsonSchema),
);
export const encodeCheckpointPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionCheckpointJsonSchema),
);
export const encodeContextHandoffPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionContextHandoffJsonSchema),
);
export const encodeContextTransferPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionContextTransferJsonSchema),
);

export const decodeThreadPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionAppThreadJsonSchema),
);
export const decodeRunPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionRunJsonSchema),
);
export const decodeRunAttemptPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionRunAttemptJsonSchema),
);
export const decodeNodePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionNodeJsonSchema),
);
export const decodeSubagentPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionSubagentJsonSchema),
);
export const decodeProviderSessionPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionProviderSessionJsonSchema),
);
export const decodeProviderThreadPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionProviderThreadJsonSchema),
);
export const decodeProviderTurnPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionProviderTurnJsonSchema),
);
export const decodeRuntimeRequestPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionRuntimeRequestJsonSchema),
);
export const decodeMessagePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionConversationMessageJsonSchema),
);
export const decodeTurnItemPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionTurnItemJsonSchema),
);
export const decodeCheckpointScopePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionCheckpointScopeJsonSchema),
);
export const decodeCheckpointPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionCheckpointJsonSchema),
);
export const decodeContextHandoffPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionContextHandoffJsonSchema),
);
export const decodeContextTransferPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExecutionContextTransferJsonSchema),
);

export function parseEncodedPayload(json: string): Record<string, unknown> {
  return JSON.parse(json) as Record<string, unknown>;
}

export function stringField(payload: Record<string, unknown>, field: string): string {
  const value = payload[field];
  return typeof value === "string" ? value : String(value);
}

export function nullableStringField(
  payload: Record<string, unknown>,
  field: string,
): string | null {
  const value = payload[field];
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "string" ? value : String(value);
}

export function booleanInt(value: boolean): 0 | 1 {
  return value ? 1 : 0;
}

export function decodeNullableTimestamp(value: string | null): DateTime.Utc | null {
  return value === null ? null : DateTime.makeUnsafe(value);
}

export const decodeRows =
  <A, E>(decode: (json: string) => Effect.Effect<A, E>, threadId: ThreadId) =>
  (rows: ReadonlyArray<PayloadRow>): Effect.Effect<Array<A>, ProjectionStoreReadError> =>
    Effect.forEach(rows, (row) => decode(row.payload_json)).pipe(
      Effect.mapError(
        (cause) =>
          new ProjectionStoreReadError({
            threadId,
            cause,
          }),
      ),
    );
