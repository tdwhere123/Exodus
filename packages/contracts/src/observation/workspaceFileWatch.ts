import { strictCommandStruct } from "../protocol/command/primitives.ts";
import { FileContentRevision } from "../workspace/files/collaboration.ts";
import { ProjectId, TrimmedNonEmptyString } from "../protocol/identity/baseSchemas.ts";
import { BotId, EntityVersion, ObservationSubscriptionId } from "../protocol/identity/ids.ts";
import * as Schema from "effect/Schema";

import { ObservationInstant } from "./truth/sourceKind.ts";

const GlobList = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(256))).check(
  Schema.isMaxLength(64),
);

/** Configuration shared by the existing workspace-file collector and the read-only preview. */
export const WorkspaceFileSubscriptionConfig = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  directory: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  includeGlobs: Schema.optionalKey(GlobList),
  excludeGlobs: Schema.optionalKey(GlobList),
  respectGitignore: Schema.optionalKey(Schema.Boolean),
  debounceMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 50, maximum: 5_000 })),
  ),
})
  .check(
    Schema.makeFilter(
      (config) => config.projectId !== undefined || config.directory !== undefined,
      { expected: "a projectId or a managed directory" },
    ),
  )
  .annotate({ parseOptions: { onExcessProperty: "error" } });
export type WorkspaceFileSubscriptionConfig = typeof WorkspaceFileSubscriptionConfig.Type;

export const WorkspaceFileWatchPreviewRequest = Schema.Struct({
  config: WorkspaceFileSubscriptionConfig,
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type WorkspaceFileWatchPreviewRequest = typeof WorkspaceFileWatchPreviewRequest.Type;

export const WorkspaceFileWatchPreviewResponse = Schema.Struct({
  verdict: Schema.Literals([
    "matches",
    "ignored",
    "excluded",
    "not_included",
    "path_unavailable",
    "directory_unavailable",
    "not_authorized",
    "policy_unavailable",
  ]),
});
export type WorkspaceFileWatchPreviewResponse = typeof WorkspaceFileWatchPreviewResponse.Type;

export const WorkspaceFileWatchStatusRequest = Schema.Struct({
  subscriptionId: ObservationSubscriptionId,
});
export type WorkspaceFileWatchStatusRequest = typeof WorkspaceFileWatchStatusRequest.Type;

export const WorkspaceFileWatchFailure = Schema.Literals([
  "invalid_config",
  "directory_unavailable",
  "not_authorized",
  "watch_unavailable",
  "baseline_failed",
]);
export type WorkspaceFileWatchFailure = typeof WorkspaceFileWatchFailure.Type;

const WorkspaceFileWatchMount = Schema.Literals(["recursive", "directory_only"]);
export type WorkspaceFileWatchMount = typeof WorkspaceFileWatchMount.Type;

const WorkspaceFileCoverage = Schema.Struct({
  coverageMode: Schema.Literals(["full_catchup", "latest_snapshot", "push_stream"]),
  coveredFromAt: Schema.NullOr(ObservationInstant),
  coveredThroughAt: Schema.NullOr(ObservationInstant),
  syncedAt: ObservationInstant,
  historyGap: Schema.NullOr(
    Schema.Struct({
      reason: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
      gapFromAt: Schema.NullOr(ObservationInstant),
      gapThroughAt: Schema.NullOr(ObservationInstant),
      detectedAt: ObservationInstant,
    }),
  ),
});

export const WorkspaceFileWatchStatusResponse = Schema.Struct({
  subscriptionVersion: Schema.NullOr(EntityVersion),
  state: Schema.Literals(["waiting", "watching", "failed", "paused", "unavailable"]),
  mount: Schema.NullOr(WorkspaceFileWatchMount),
  failure: Schema.NullOr(WorkspaceFileWatchFailure),
  coverage: Schema.NullOr(WorkspaceFileCoverage),
}).check(
  Schema.makeFilter(
    ({ subscriptionVersion, state, mount, failure }) =>
      (subscriptionVersion !== null || state === "unavailable") &&
      (state === "watching") === (mount !== null) &&
      (state === "failed") === (failure !== null),
    { expected: "a current, phase-consistent watcher receipt" },
  ),
);
export type WorkspaceFileWatchStatusResponse = typeof WorkspaceFileWatchStatusResponse.Type;

/** A single editor target, never a subscription or a client-supplied content snapshot. */
export const CurrentFileRequest = Schema.Struct({
  projectId: ProjectId,
  directory: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type CurrentFileRequest = typeof CurrentFileRequest.Type;

export const CurrentFileResponse = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("available"),
    modifiedAt: Schema.String,
    byteSize: Schema.Int,
  }),
  Schema.Struct({ state: Schema.Literals(["unavailable", "not_authorized"]) }),
]);
export type CurrentFileResponse = typeof CurrentFileResponse.Type;

const servicePin = strictCommandStruct({
  id: Schema.String.check(Schema.isBetweenLength(1, 128)),
  digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
});
// Single user request. No path, selection or diagnostic supplied as message text.
const editorSelection = strictCommandStruct({
  from: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  to: Schema.Int.check(Schema.isGreaterThan(0)),
}).check(
  Schema.makeFilter(({ from, to }) => to > from && to - from <= 4096, {
    expected: "an editor selection of 1 to 4096 UTF-16 code units",
  }),
);
const projectDisclosure = strictCommandStruct({
  ...CurrentFileRequest.fields,
  revision: FileContentRevision,
  includeName: Schema.Boolean,
  translateSelection: Schema.optionalKey(Schema.Literal(true)),
  extractor: Schema.optionalKey(servicePin),
  provider: Schema.optionalKey(servicePin),
  selection: Schema.optionalKey(editorSelection),
  diagnostics: Schema.Boolean,
}).check(
  Schema.makeFilter(
    (input) =>
      (input.selection !== undefined && (!input.provider || !!input.extractor)) ||
      (!input.extractor &&
        !input.provider &&
        !input.translateSelection &&
        (input.includeName || input.diagnostics)),
    {
      expected: "at least one explicitly selected material",
    },
  ),
);
export const EditorDisclosure = Schema.Union([
  projectDisclosure,
  strictCommandStruct({
    documentId: Schema.NonEmptyString,
    ownerBotId: BotId,
    replaceSelection: Schema.optionalKey(Schema.Literal(true)),
    revision: FileContentRevision,
    selection: editorSelection,
    includeName: Schema.Boolean,
    diagnostics: Schema.Literal(false),
  }),
]);
export type EditorDisclosure = typeof EditorDisclosure.Type;
