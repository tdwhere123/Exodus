import * as Schema from "effect/Schema";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import { ThreadId, TrimmedNonEmptyString } from "../../../protocol/identity/baseSchemas.ts";
import {
  ExecutionShellHttpSnapshot,
  ExecutionShellResumable,
  ExecutionThreadBoundedSnapshot,
  ExecutionThreadHistoryPage,
  ExecutionThreadTranscript,
} from "../../../execution/projection/threadProjection.ts";
import { Project, ProjectMutation, ProjectSnapshot } from "../../../workspace/project/project.ts";
import {
  PullRequestDiffInput,
  PullRequestDiffResult,
  PullRequestOperationError,
  PullRequestUnavailableError,
} from "../../../workspace/source-control/pull-request/pullRequestQueries.ts";
import {
  EnvironmentAuthInvalidError,
  EnvironmentAuthenticatedAuth,
  EnvironmentInternalError,
  EnvironmentExecutionSnapshotErrors,
  EnvironmentExecutionThreadHistoryErrors,
  EnvironmentExecutionThreadSnapshotErrors,
  EnvironmentProjectMutationErrors,
  EnvironmentProjectSnapshotErrors,
  EnvironmentRequestInvalidError,
  EnvironmentScopeRequiredError,
  OptionalBearerHeaders,
  ExecutionProtocolHeaders,
} from "./errors.ts";

const EnvironmentExecutionThreadSnapshotParams = Schema.Struct({
  threadId: ThreadId,
});

export const EnvironmentExecutionShellSnapshotQuery = Schema.Struct({
  omitIdleSubagents: Schema.optionalKey(Schema.String),
  omitOlderSettled: Schema.optionalKey(Schema.String),
  /**
   * The cursor of rows the client holds, loaded with the same omissions. The server answers
   * `resumable` instead of a snapshot when the socket can replay from it.
   */
  resumeFrom: Schema.optionalKey(Schema.String),
});

export const EnvironmentExecutionThreadBoundedSnapshotQuery = Schema.Struct({
  deferWork: Schema.optionalKey(Schema.String),
  compactTurnItems: Schema.optionalKey(Schema.String),
  dedupeBodies: Schema.optionalKey(Schema.String),
  compactIds: Schema.optionalKey(Schema.String),
});

export const EnvironmentExecutionThreadHistoryQuery = Schema.Struct({
  cursor: TrimmedNonEmptyString,
  throughEntryId: Schema.optional(TrimmedNonEmptyString),
  view: Schema.optional(Schema.Literals(["conversation", "activity", "work"])),
  deferWork: Schema.optionalKey(Schema.String),
  compactIds: Schema.optionalKey(Schema.String),
});

export class EnvironmentExecutionHttpApi extends HttpApiGroup.make("execution")
  .add(
    HttpApiEndpoint.get("shellSnapshot", "/api/execution/shell", {
      headers: ExecutionProtocolHeaders,
      query: EnvironmentExecutionShellSnapshotQuery,
      success: [ExecutionShellHttpSnapshot, ExecutionShellResumable],
      error: EnvironmentExecutionSnapshotErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("threadTranscript", "/api/execution/threads/:threadId/transcript", {
      headers: ExecutionProtocolHeaders,
      params: EnvironmentExecutionThreadSnapshotParams,
      success: ExecutionThreadTranscript,
      error: [EnvironmentRequestInvalidError, ...EnvironmentExecutionThreadSnapshotErrors],
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("threadBoundedSnapshot", "/api/execution/threads/:threadId/bounded", {
      headers: ExecutionProtocolHeaders,
      params: EnvironmentExecutionThreadSnapshotParams,
      query: EnvironmentExecutionThreadBoundedSnapshotQuery,
      success: ExecutionThreadBoundedSnapshot,
      error: EnvironmentExecutionThreadSnapshotErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("threadHistoryPage", "/api/execution/threads/:threadId/history", {
      headers: ExecutionProtocolHeaders,
      params: EnvironmentExecutionThreadSnapshotParams,
      query: EnvironmentExecutionThreadHistoryQuery,
      success: ExecutionThreadHistoryPage,
      error: EnvironmentExecutionThreadHistoryErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  ) {}

export class EnvironmentProjectsHttpApi extends HttpApiGroup.make("projects")
  .add(
    HttpApiEndpoint.get("snapshot", "/api/projects", {
      headers: OptionalBearerHeaders,
      success: ProjectSnapshot,
      error: EnvironmentProjectSnapshotErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("mutate", "/api/projects/mutate", {
      headers: OptionalBearerHeaders,
      payload: ProjectMutation,
      success: Project,
      error: EnvironmentProjectMutationErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  ) {}

export class EnvironmentPullRequestsHttpApi extends HttpApiGroup.make("pullRequests").add(
  HttpApiEndpoint.post("diff", "/api/pull-requests/diff", {
    headers: OptionalBearerHeaders,
    payload: PullRequestDiffInput,
    success: PullRequestDiffResult,
    error: [
      PullRequestUnavailableError,
      PullRequestOperationError,
      EnvironmentAuthInvalidError,
      EnvironmentScopeRequiredError,
      EnvironmentInternalError,
    ],
  }).middleware(EnvironmentAuthenticatedAuth),
) {}
