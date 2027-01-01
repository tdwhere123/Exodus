import { EditorDisclosure } from "../../observation/workspaceFileWatch.ts";
import { ExternalMcpTask } from "../../protocol/mcp/externalMcp.ts";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  AuthSessionId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { RuntimeMode } from "../provider/providerPolicy.ts";
import { PiModelSelection } from "../../protocol/identity/domain.ts";
import {
  AutomationGrantId,
  BindingId,
  BotId,
  ConversationId,
  ObservationDeliveryId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "../../protocol/identity/ids.ts";
import { PersonaVersionRefs } from "../../bot/persona/persona.ts";
import { SourceOwner, SourceRevisionRef } from "../../source/catalog/sources.ts";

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

export { PersonaVersionRefs };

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

export const ExecutionEvidenceProvenance = Schema.Literals([
  "requested",
  "resolved",
  "host_enforced",
  "provider_observed",
  "unknown",
]);
export type ExecutionEvidenceProvenance = typeof ExecutionEvidenceProvenance.Type;

export const ExecutionContainmentLevel = Schema.Literals([
  "cgroup",
  "host_cooperative",
  "uncontained",
  "unknown",
]);
export type ExecutionContainmentLevel = typeof ExecutionContainmentLevel.Type;

export const ExecutionOriginRef = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("bot"), botId: BotId }),
  Schema.Struct({ kind: Schema.Literal("automation"), deliveryId: ObservationDeliveryId }),
  Schema.Struct({
    kind: Schema.Literal("workflow_step"),
    runId: TrimmedNonEmptyString,
    stepName: TrimmedNonEmptyString,
  }),
]);
export type ExecutionOriginRef = typeof ExecutionOriginRef.Type;

export const ExecutionRuntimeCeiling = Schema.Struct({
  maxRuntimeMode: RuntimeMode,
  allowNetwork: Schema.optionalKey(Schema.Boolean),
  maxExecutionMs: Schema.optionalKey(PositiveInt),
  maxMemoryBytes: Schema.optionalKey(PositiveInt),
});
export type ExecutionRuntimeCeiling = typeof ExecutionRuntimeCeiling.Type;

export const ExecutionDisclosureRef = Schema.Struct({
  disclosureId: SourceDisclosureId,
  sourceId: Schema.NullOr(SourceId),
  sourceRevision: Schema.NullOr(Revision),
  subscriptionId: Schema.NullOr(TrimmedNonEmptyString),
  expiresAt: Schema.NullOr(IsoDateTime),
  revision: Revision,
}).check(
  Schema.makeFilter(
    ({ sourceId, sourceRevision, subscriptionId }) =>
      (sourceId !== null) === (sourceRevision !== null) &&
      (sourceId !== null) !== (subscriptionId !== null),
    { expected: "exactly one disclosure selector" },
  ),
);
export type ExecutionDisclosureRef = typeof ExecutionDisclosureRef.Type;

export const ExecutionAutomationGrantRef = Schema.Struct({
  grantId: AutomationGrantId,
  grantRevision: Revision,
  actionVersion: PositiveInt,
  causalRootId: TrimmedNonEmptyString,
  causalParentId: Schema.NullOr(TrimmedNonEmptyString),
  causalDepth: NonNegativeInt,
  runtimeCeiling: ExecutionRuntimeCeiling,
});
export type ExecutionAutomationGrantRef = typeof ExecutionAutomationGrantRef.Type;

// Receiver-owned admission evidence, never supplied by the peer's prompt or tool arguments.
const InboundPeerWorkerExecutionOwner = Schema.Struct({
  kind: Schema.Literal("inbound_peer_worker"),
  peerSessionId: AuthSessionId,
  delegatedAlias: TrimmedNonEmptyString,
  projectId: ProjectId,
  grantId: TrimmedNonEmptyString,
  grantRevision: PositiveInt,
  effectiveToolIds: Schema.Array(ToolId),
});

export const PublicFeedRequestFields = {
  feedUrl: TrimmedNonEmptyString,
  grantRevision: PositiveInt,
};

export const ExecutionSnapshot = Schema.Struct({
  // The private matter and its constraints stay in the owner's work records.
  matterWorkMessageId: Schema.optionalKey(MessageId),
  publicFeedRequest: Schema.optionalKey(
    Schema.Struct({ ...PublicFeedRequestFields, botId: BotId, messageId: MessageId }),
  ),
  inboundPeerWorker: Schema.optionalKey(InboundPeerWorkerExecutionOwner),
  documentDraft: Schema.optionalKey(Schema.Literal(true)),
  // User-selected single-message restriction; not an authority to apply any proposed edit.
  fileTaskReview: Schema.optionalKey(
    Schema.Struct({
      messageId: MessageId,
      grantRevision: Revision,
      rootIdentity: Schema.Struct({
        device: Schema.String,
        inode: Schema.NonEmptyString,
        birthtime: Schema.NullOr(Schema.Number),
      }),
    }),
  ),
  editorDisclosure: Schema.optionalKey(
    Schema.Struct({
      target: EditorDisclosure,
      botId: BotId,
      messageId: MessageId,
      grantRevision: Schema.NullOr(Revision),
    }),
  ),
  snapshotId: ExecutionSnapshotId,
  bindingId: BindingId,
  bindingGeneration: PositiveInt,
  conversationId: Schema.NullOr(ConversationId),
  projectId: Schema.NullOr(ProjectId),
  t3ThreadId: ThreadId,
  workspaceIdentity: WorkspaceIdentity,
  modelSelection: ExplicitPiModelSelection,
  allowedToolIds: Schema.Array(ToolId),
  externalMcp: Schema.optionalKey(ExternalMcpTask),
  toolPolicyRevision: Revision,
  allowedSkillIds: Schema.Array(SkillId),
  managedSkillVersions: Schema.optionalKey(Schema.Record(Schema.String, PositiveInt)),
  personaVersionRefs: PersonaVersionRefs,
  origin: Schema.optionalKey(Schema.NullOr(ExecutionOriginRef)),
  disclosures: Schema.optionalKey(Schema.Array(ExecutionDisclosureRef)),
  sourceDependencies: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  automationGrant: Schema.optionalKey(Schema.NullOr(ExecutionAutomationGrantRef)),
  toolCeilingRevision: Schema.optionalKey(Schema.NullOr(Revision)),
  runtimeCeiling: Schema.optionalKey(Schema.NullOr(ExecutionRuntimeCeiling)),
  audience: Schema.optionalKey(Schema.NullOr(SourceOwner)),
  createdAt: IsoDateTime,
}).check(
  Schema.makeFilter(
    ({ conversationId, origin, audience, inboundPeerWorker, projectId }) =>
      inboundPeerWorker !== undefined
        ? conversationId === null && projectId === inboundPeerWorker.projectId
        : conversationId !== null ||
          (origin !== undefined &&
            origin !== null &&
            (origin.kind === "automation" || origin.kind === "workflow_step") &&
            audience !== undefined &&
            audience !== null),
    {
      expected:
        "a detached Worker origin and audience, or an inbound peer owner bound to its project",
    },
  ),
);
export type ExecutionSnapshot = typeof ExecutionSnapshot.Type;

export const ExecutionAdoptionProvenance = Schema.Struct({
  modelSelection: ExecutionEvidenceProvenance,
  workspaceIdentity: ExecutionEvidenceProvenance,
  multiRootDegraded: ExecutionEvidenceProvenance,
  toolPolicyRevision: ExecutionEvidenceProvenance,
  skills: ExecutionEvidenceProvenance,
  runtimeContainment: ExecutionEvidenceProvenance,
});
export type ExecutionAdoptionProvenance = typeof ExecutionAdoptionProvenance.Type;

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
  runtimeContainment: Schema.optionalKey(Schema.NullOr(ExecutionContainmentLevel)),
  provenance: ExecutionAdoptionProvenance,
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
      "containment_unobserved",
      "containment_mismatch",
    ]),
  ),
}).check(
  Schema.makeFilter(
    (adoption) =>
      (adoption.modelSelection === null) === (adoption.provenance.modelSelection === "unknown") &&
      (adoption.workspaceIdentity === null) ===
        (adoption.provenance.workspaceIdentity === "unknown") &&
      (adoption.multiRootDegraded === null) ===
        (adoption.provenance.multiRootDegraded === "unknown") &&
      (adoption.toolPolicyRevision === null) ===
        (adoption.provenance.toolPolicyRevision === "unknown") &&
      (adoption.skillIds === null) === (adoption.provenance.skills === "unknown") &&
      ((adoption.runtimeContainment ?? null) === null) ===
        (adoption.provenance.runtimeContainment === "unknown"),
    { expected: "provenance matched to each observed or unobserved adoption field" },
  ),
);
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
