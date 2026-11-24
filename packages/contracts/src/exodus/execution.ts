import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../identity/baseSchemas.ts";
import { PiModelSelection } from "./domain.ts";
import { BindingId, ConversationId, Revision } from "./ids.ts";

export const ExecutionSnapshotId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusExecutionSnapshotId"),
);
export type ExecutionSnapshotId = typeof ExecutionSnapshotId.Type;

export const ToolId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusToolId"));
export type ToolId = typeof ToolId.Type;
export const DEFAULT_NO_PROJECT_TOOL_IDS: readonly ToolId[] = [ToolId.make("tool_search")];

export const SkillId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusSkillId"));
export type SkillId = typeof SkillId.Type;

export const WorkspaceIdentity = Schema.Struct({
  cwdSource: Schema.Literals(["worktreePath", "projectRoot", "override"]),
  cwd: TrimmedNonEmptyString,
  trackedRoots: Schema.Array(TrimmedNonEmptyString),
  extraRoots: Schema.Array(TrimmedNonEmptyString),
});
export type WorkspaceIdentity = typeof WorkspaceIdentity.Type;

export const PersonaVersionRefs = Schema.Struct({
  publicBaselineVersion: Schema.NullOr(Revision),
  aboutMeVersion: Schema.NullOr(Revision),
  selfAgreementVersion: Schema.NullOr(Revision),
  selfHabitsVersion: Schema.NullOr(Revision),
});
export type PersonaVersionRefs = typeof PersonaVersionRefs.Type;

// Native Pi's inherited model and effort defaults can change between admission and start.
export const ExplicitPiModelSelection = Schema.Struct({
  ...PiModelSelection.fields,
  model: TrimmedNonEmptyString.check(
    Schema.makeFilter((model) => /^[^/\s]+\/\S+$/.test(model), {
      expected: "a concrete Pi provider/model",
    }),
  ),
  effort: Schema.Literals(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
});
export type ExplicitPiModelSelection = typeof ExplicitPiModelSelection.Type;

export const ExecutionSnapshot = Schema.Struct({
  snapshotId: ExecutionSnapshotId,
  bindingId: BindingId,
  bindingGeneration: PositiveInt,
  conversationId: ConversationId,
  projectId: Schema.NullOr(ProjectId),
  t3ThreadId: ThreadId,
  workspaceIdentity: WorkspaceIdentity,
  modelSelection: ExplicitPiModelSelection,
  allowedToolIds: Schema.Array(ToolId),
  toolPolicyRevision: Revision,
  allowedSkillIds: Schema.Array(SkillId),
  personaVersionRefs: PersonaVersionRefs,
  createdAt: IsoDateTime,
});
export type ExecutionSnapshot = typeof ExecutionSnapshot.Type;

export const ActualExecutionAdoption = Schema.Struct({
  snapshotId: ExecutionSnapshotId,
  runId: RunId,
  observedAt: IsoDateTime,
  modelSelection: Schema.NullOr(PiModelSelection),
  workspaceIdentity: Schema.NullOr(WorkspaceIdentity),
  multiRootDegraded: Schema.NullOr(Schema.Boolean),
  toolPolicyRevision: Schema.NullOr(Revision),
  // Null means unobserved. An empty array means Pi adopted no Skills.
  skillIds: Schema.NullOr(Schema.Array(SkillId)),
  unmappedSkills: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        path: Schema.String,
      }),
    ),
  ),
  discrepancies: Schema.Array(
    Schema.Literals([
      "model_unobserved",
      "model_mismatch",
      "workspace_unobserved",
      "workspace_mismatch",
      "workspace_resolution_unobserved",
      "multi_root_degraded",
      "tool_policy_unobserved",
      "tool_policy_mismatch",
      "skills_unobserved",
      "skills_mismatch",
    ]),
  ),
});
export type ActualExecutionAdoption = typeof ActualExecutionAdoption.Type;

export class StartValidationFailure extends Schema.TaggedError<
  StartValidationFailure,
  { readonly brand: unique symbol }
>()("StartValidationFailure", {
  snapshotId: ExecutionSnapshotId,
  reason: Schema.Literals([
    "thread_mismatch",
    "provider_unavailable",
    "workspace_unavailable",
    "workspace_mismatch",
    "multi_root_degraded",
  ]),
}) {
  override get message(): string {
    return `Frozen execution cannot start (${this.reason}).`;
  }
}
