import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import { DeviceHostId, DeviceId } from "../../workspace/device/device.ts";
import {
  CheckpointId,
  CheckpointScopeId,
  EnvironmentId,
  RunId,
  ThreadId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../identity/baseSchemas.ts";
import { IssueTrackerKind } from "../../workspace/source-control/issue/issue.ts";
import { AuthorizationDenyReason } from "../../access/authorization.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RoomId,
  Revision,
  SourceId,
  WorkItemId,
} from "../identity/ids.ts";
import { RichViewId } from "../../content/rich/identifiers.ts";
import { WorkItemStatus } from "../../work/item/work.ts";
import { ObservationInstant } from "../../observation/truth/sourceKind.ts";

const buildStrictObjectsAst = (
  baseAst: SchemaAST.Objects,
  checks: SchemaAST.Checks | undefined,
  noExcessProperties: SchemaAST.Check<Record<string, unknown>>,
) =>
  new SchemaAST.Objects(
    baseAst.propertySignatures,
    baseAst.indexSignatures,
    { ...baseAst.annotations, parseOptions: { onExcessProperty: "error" } },
    checks,
    baseAst.encoding,
    baseAst.context,
    [noExcessProperties],
  );

const strictNotificationStruct = <Fields extends Schema.Struct.Fields>(
  fields: Fields,
): Schema.Struct<Fields> => {
  const base = Schema.Struct(fields);
  const allowedKeys = new Set(Object.keys(fields));
  const noExcessProperties = Schema.makeFilter<Record<string, unknown>>(
    (input) => {
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return true;
      }
      const unexpected = Object.keys(input).filter((key) => !allowedKeys.has(key));
      if (unexpected.length === 0) return true;
      return unexpected.map((key) => ({
        path: [key],
        issue: `Unexpected excess property "${key}"`,
      }));
    },
    { expected: "object without excess properties" },
  );
  const ast = buildStrictObjectsAst(
    base.ast,
    base.ast.checks === undefined ? [noExcessProperties] : [...base.ast.checks, noExcessProperties],
    noExcessProperties,
  );
  const mapFields: Schema.Struct<Fields>["mapFields"] = ((f, options) => {
    const mapped = f(fields);
    const next = strictNotificationStruct(mapped);
    if (!options?.unsafePreserveChecks || base.ast.checks === undefined) {
      return next;
    }
    const nextNoExcess = next.ast.encodingChecks?.[0] ?? noExcessProperties;
    return Schema.make(
      buildStrictObjectsAst(next.ast, [...base.ast.checks, nextNoExcess], nextNoExcess),
      { fields: mapped, mapFields: next.mapFields },
    );
  }) as Schema.Struct<Fields>["mapFields"];
  return Schema.make<Schema.Struct<Fields>>(ast, { fields, mapFields });
};

const SafeProjectFilePath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(1024),
  Schema.makeFilter(
    (path) =>
      !/[:\\]/.test(path) &&
      !path.includes("\0") &&
      path.split("/").every((segment) => segment !== "" && !/[. ]$/.test(segment)),
    { expected: "a project-relative path without traversal" },
  ),
);

export const RESOURCE_REF_KINDS = [
  "conversation",
  "contacts",
  "bot-profile",
  "attention",
  "activity-feed",
  "background-work",
  "automation",
  "matter",
  "daily-files",
  "file",
  "diff",
  "git",
  "terminal",
  "preview",
  "artifact",
  "pr",
  "issue",
  "workflow",
  "device",
  "observation",
] as const;

export const ResourceRefKind = Schema.Literals(RESOURCE_REF_KINDS);
export type ResourceRefKind = typeof ResourceRefKind.Type;

export const ConversationPresentation = Schema.Literals(["timeline", "composer"]);
export type ConversationPresentation = typeof ConversationPresentation.Type;

export const ConversationResourceRef = strictNotificationStruct({
  kind: Schema.Literal("conversation"),
  conversationId: ConversationId,
  presentation: Schema.optionalKey(ConversationPresentation),
});
export type ConversationResourceRef = typeof ConversationResourceRef.Type;

export const ContactsResourceRef = strictNotificationStruct({
  kind: Schema.Literal("contacts"),
});
export type ContactsResourceRef = typeof ContactsResourceRef.Type;

export const BotProfileResourceRef = strictNotificationStruct({
  kind: Schema.Literal("bot-profile"),
  botId: BotId,
});
export type BotProfileResourceRef = typeof BotProfileResourceRef.Type;

export const AttentionResourceRef = strictNotificationStruct({
  kind: Schema.Literal("attention"),
});
export type AttentionResourceRef = typeof AttentionResourceRef.Type;

export const ActivityFeedFilter = strictNotificationStruct({
  botId: Schema.optionalKey(BotId),
  projectId: Schema.optionalKey(ProjectId),
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  sourceKind: Schema.optionalKey(TrimmedNonEmptyString),
  botlessOnly: Schema.optionalKey(Schema.Boolean),
});
export type ActivityFeedFilter = typeof ActivityFeedFilter.Type;

export const ActivityFeedResourceRef = strictNotificationStruct({
  kind: Schema.Literal("activity-feed"),
  filter: ActivityFeedFilter,
});
export type ActivityFeedResourceRef = typeof ActivityFeedResourceRef.Type;

export const BackgroundWorkFilter = strictNotificationStruct({
  workItemId: Schema.optionalKey(WorkItemId),
  responsibleBotId: Schema.optionalKey(BotId),
  originConversationId: Schema.optionalKey(ConversationId),
  projectId: Schema.optionalKey(ProjectId),
  status: Schema.optionalKey(WorkItemStatus),
});
export type BackgroundWorkFilter = typeof BackgroundWorkFilter.Type;

export const BackgroundWorkResourceRef = strictNotificationStruct({
  kind: Schema.Literal("background-work"),
  filter: BackgroundWorkFilter,
});
export type BackgroundWorkResourceRef = typeof BackgroundWorkResourceRef.Type;

export const AutomationResourceRef = strictNotificationStruct({
  kind: Schema.Literal("automation"),
  ruleId: Schema.optionalKey(ObservationRuleId),
});
export type AutomationResourceRef = typeof AutomationResourceRef.Type;

export const FileResourceRef = strictNotificationStruct({
  kind: Schema.Literal("file"),
  projectId: ProjectId,
  path: SafeProjectFilePath,
  revealLine: Schema.optionalKey(PositiveInt),
});
export type FileResourceRef = typeof FileResourceRef.Type;

export const DiffScope = Schema.Union([
  strictNotificationStruct({ kind: Schema.Literal("working_tree") }),
  strictNotificationStruct({
    kind: Schema.Literal("branch_range"),
    baseRef: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  strictNotificationStruct({
    kind: Schema.Literal("commit"),
    commitSha: TrimmedNonEmptyString,
    path: Schema.optionalKey(SafeProjectFilePath),
  }),
  // A timeline item's position is not a turn ordinal. Keep the original binding and let
  // the Host locate this run and its immediate baseline in one checkpoint projection.
  strictNotificationStruct({
    kind: Schema.Literal("turn"),
    environmentId: EnvironmentId,
    conversationId: ConversationId,
    bindingId: BindingId,
    bindingGeneration: PositiveInt,
    threadId: ThreadId,
    runId: RunId,
    checkpoint: Schema.NullOr(
      strictNotificationStruct({ id: CheckpointId, scopeId: CheckpointScopeId }),
    ),
    path: Schema.optionalKey(SafeProjectFilePath),
  }),
  strictNotificationStruct({
    kind: Schema.Literal("turn_range"),
    conversationId: ConversationId,
    fromTurnCount: NonNegativeInt,
    toTurnCount: NonNegativeInt,
  }).check(
    Schema.makeFilter((range) => range.fromTurnCount <= range.toTurnCount, {
      expected: "ordered diff turn range bounds",
    }),
  ),
]);
export type DiffScope = typeof DiffScope.Type;

export const DiffResourceRef = strictNotificationStruct({
  kind: Schema.Literal("diff"),
  projectId: ProjectId,
  scope: DiffScope,
});
export type DiffResourceRef = typeof DiffResourceRef.Type;

export const GitResourceRef = strictNotificationStruct({
  kind: Schema.Literal("git"),
  projectId: ProjectId,
});
export type GitResourceRef = typeof GitResourceRef.Type;

export const TerminalResourceRef = strictNotificationStruct({
  kind: Schema.Literal("terminal"),
  terminalId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type TerminalResourceRef = typeof TerminalResourceRef.Type;

export const PreviewResourceRef = strictNotificationStruct({
  kind: Schema.Literal("preview"),
  sessionId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type PreviewResourceRef = typeof PreviewResourceRef.Type;

export const ArtifactResourceRef = strictNotificationStruct({
  kind: Schema.Literal("artifact"),
  artifactId: TrimmedNonEmptyString,
  sourceId: Schema.optionalKey(SourceId),
  revision: Schema.optionalKey(Revision),
  viewId: Schema.optionalKey(RichViewId),
  workItemId: Schema.optionalKey(WorkItemId),
});
export type ArtifactResourceRef = typeof ArtifactResourceRef.Type;

export const PrResourceRef = strictNotificationStruct({
  kind: Schema.Literal("pr"),
  projectId: ProjectId,
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  host: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PrResourceRef = typeof PrResourceRef.Type;

export const IssueResourceRef = strictNotificationStruct({
  kind: Schema.Literal("issue"),
  projectId: ProjectId,
  tracker: IssueTrackerKind,
  scope: TrimmedNonEmptyString,
  key: TrimmedNonEmptyString,
  host: Schema.optionalKey(TrimmedNonEmptyString),
});
export type IssueResourceRef = typeof IssueResourceRef.Type;

export const WorkflowResourceRef = strictNotificationStruct({
  kind: Schema.Literal("workflow"),
  runId: TrimmedNonEmptyString,
  workflow: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkflowResourceRef = typeof WorkflowResourceRef.Type;

export const DeviceResourceRef = strictNotificationStruct({
  kind: Schema.Literal("device"),
  hostId: DeviceHostId,
  deviceId: DeviceId,
});
export type DeviceResourceRef = typeof DeviceResourceRef.Type;

export const ObservationResourceRef = strictNotificationStruct({
  kind: Schema.Literal("observation"),
  subscriptionId: ObservationSubscriptionId,
  eventId: Schema.optionalKey(ObservationEventId),
  sourceId: Schema.optionalKey(SourceId),
  sourceRevision: Schema.optionalKey(Revision),
});
export type ObservationResourceRef = typeof ObservationResourceRef.Type;

export const ResourceRef = Schema.Union([
  ConversationResourceRef,
  ContactsResourceRef,
  BotProfileResourceRef,
  AttentionResourceRef,
  ActivityFeedResourceRef,
  BackgroundWorkResourceRef,
  AutomationResourceRef,
  strictNotificationStruct({
    kind: Schema.Literal("matter"),
    matterId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  strictNotificationStruct({
    kind: Schema.Literal("daily-files"),
    botId: Schema.optionalKey(BotId),
  }),
  FileResourceRef,
  DiffResourceRef,
  GitResourceRef,
  TerminalResourceRef,
  PreviewResourceRef,
  ArtifactResourceRef,
  PrResourceRef,
  IssueResourceRef,
  WorkflowResourceRef,
  DeviceResourceRef,
  ObservationResourceRef,
]);
export type ResourceRef = typeof ResourceRef.Type;
export type ResourceRefOf<K extends ResourceRefKind> = Extract<ResourceRef, { readonly kind: K }>;

export const ResourceRefDenyReason = Schema.Union([
  AuthorizationDenyReason,
  Schema.Literal("not_found"),
  Schema.Literal("unsupported_resource_kind"),
]);
export type ResourceRefDenyReason = typeof ResourceRefDenyReason.Type;

export const ResourceRefRoute = strictNotificationStruct({
  resource: ResourceRef,
  conversationId: Schema.optionalKey(ConversationId),
  roomId: Schema.optionalKey(RoomId),
  workItemId: Schema.optionalKey(WorkItemId),
  sourceId: Schema.optionalKey(SourceId),
  revision: Schema.optionalKey(Revision),
  observationEvent: Schema.optionalKey(
    strictNotificationStruct({
      eventId: ObservationEventId,
      occurredAt: ObservationInstant,
      summaryTitle: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    }),
  ),
  viewId: Schema.optionalKey(RichViewId),
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  ruleId: Schema.optionalKey(ObservationRuleId),
  botId: Schema.optionalKey(BotId),
  bindingId: Schema.optionalKey(BindingId),
  projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
});
export type ResourceRefRoute = typeof ResourceRefRoute.Type;

export const DeepLinkRoute = ResourceRefRoute;
export type DeepLinkRoute = ResourceRefRoute;

export const ResourceRefResolution = Schema.Union([
  strictNotificationStruct({
    status: Schema.Literal("allowed"),
    route: ResourceRefRoute,
  }),
  strictNotificationStruct({
    status: Schema.Literal("denied"),
    reason: ResourceRefDenyReason,
  }),
]);
export type ResourceRefResolution = typeof ResourceRefResolution.Type;

export const DeepLinkResolution = ResourceRefResolution;
export type DeepLinkResolution = ResourceRefResolution;

export const MilestoneDeepLinkOpenRequest = strictNotificationStruct({
  target: ResourceRef,
  includeObservationEvent: Schema.optionalKey(Schema.Literal(true)),
});
export type MilestoneDeepLinkOpenRequest = typeof MilestoneDeepLinkOpenRequest.Type;
