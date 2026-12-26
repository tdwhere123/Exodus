import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { BotId } from "../../protocol/identity/ids.ts";
import { DeviceHostId, DeviceId } from "../device/device.ts";

const Sha256Digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const MtimeNs = Schema.String.check(Schema.isPattern(/^[0-9]+$/));

export const FileContentRevision = Schema.Struct({
  digest: Sha256Digest,
  mtimeNs: MtimeNs,
  byteSize: NonNegativeInt,
});
export type FileContentRevision = typeof FileContentRevision.Type;

/** One file or managed document. The server, not the client, decides who holds it. */
export const WorkspaceResourceRef = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("workspace_file"),
    projectId: ProjectId,
    relativePath: Schema.NonEmptyString,
    cwd: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("managed_document"),
    documentId: Schema.NonEmptyString,
  }),
]);
export type WorkspaceResourceRef = typeof WorkspaceResourceRef.Type;

const writerAttempt = {
  threadId: ThreadId,
  runId: RunId,
  attemptId: RunAttemptId,
};

export const WriterLease = Schema.Struct({
  resourceKind: Schema.Literals(["workspace_file", "managed_document"]),
  projectId: Schema.optional(ProjectId),
  relativePath: Schema.optional(Schema.NonEmptyString),
  workspaceCwd: Schema.optional(TrimmedNonEmptyString),
  documentId: Schema.optional(Schema.NonEmptyString),
  phase: Schema.NonEmptyString,
  ...writerAttempt,
  writerKind: Schema.Literal("bot"),
});
export type WriterLease = typeof WriterLease.Type;

export const WriterLeaseSnapshot = Schema.Struct({
  leases: Schema.Array(WriterLease),
});
export type WriterLeaseSnapshot = typeof WriterLeaseSnapshot.Type;

export const WriterTakeoverInput = Schema.Struct({
  botId: BotId,
  resource: WorkspaceResourceRef,
  expectedWriter: Schema.Struct(writerAttempt),
});
export type WriterTakeoverInput = typeof WriterTakeoverInput.Type;

export const WriterTakeoverResult = Schema.Struct({
  released: Schema.Boolean,
  stoppedRunId: Schema.optional(RunId),
  exists: Schema.optional(Schema.Boolean),
  revision: Schema.optional(FileContentRevision),
});
export type WriterTakeoverResult = typeof WriterTakeoverResult.Type;

export class WriterTakeoverUnavailableError extends Schema.TaggedError<WriterTakeoverUnavailableError>()(
  "WriterTakeoverUnavailableError",
  { message: TrimmedNonEmptyString },
) {}

export class WriterTakeoverStopError extends Schema.TaggedError<WriterTakeoverStopError>()(
  "WriterTakeoverStopError",
  { message: TrimmedNonEmptyString },
) {}

export const DraftProposalStatus = Schema.Literals([
  "pending",
  "applying",
  "applied",
  "rejected",
  "stale",
]);
export type DraftProposalStatus = typeof DraftProposalStatus.Type;

export const DraftProposal = Schema.Struct({
  proposalId: Schema.NonEmptyString,
  resource: WorkspaceResourceRef,
  baseDigest: Sha256Digest,
  patch: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  authorKind: Schema.Literals(["bot", "user"]),
  authorBotId: Schema.optional(BotId),
  authorLabel: TrimmedNonEmptyString,
  status: DraftProposalStatus,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type DraftProposal = typeof DraftProposal.Type;

export const DraftProposalSnapshot = Schema.Struct({
  proposals: Schema.Array(DraftProposal),
});
export type DraftProposalSnapshot = typeof DraftProposalSnapshot.Type;

export const DraftProposalSubmitInput = Schema.Struct({
  resource: WorkspaceResourceRef,
  baseDigest: Sha256Digest,
  patch: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  authorKind: Schema.Literals(["bot", "user"]),
  authorBotId: Schema.optional(BotId),
  authorLabel: TrimmedNonEmptyString,
});
export type DraftProposalSubmitInput = typeof DraftProposalSubmitInput.Type;

export const DraftProposalReviewInput = Schema.Struct({
  proposalId: Schema.NonEmptyString,
  decision: Schema.Literals(["apply", "reject"]),
});
export type DraftProposalReviewInput = typeof DraftProposalReviewInput.Type;

export class DraftProposalRejectedError extends Schema.TaggedError<DraftProposalRejectedError>()(
  "DraftProposalRejectedError",
  {
    proposalId: Schema.optional(Schema.NonEmptyString),
    reason: Schema.Literals([
      "missing_body",
      "not_found",
      "not_pending",
      "patch_only",
      "stale",
      "unsupported",
      "write_failed",
    ]),
    message: TrimmedNonEmptyString,
  },
) {
  // @effect-diagnostics-next-line overriddenSchemaConstructor:off
  constructor(props: {
    readonly proposalId?: string;
    readonly reason: DraftProposalRejectedError["reason"];
    readonly message?: string;
  }) {
    super({
      ...props,
      message:
        props.message ??
        (props.reason === "stale"
          ? "The draft is based on a file revision that has changed."
          : `The draft could not be ${props.reason === "not_found" ? "found" : "applied"}.`),
    } as any);
  }
}

export const SpaceLayoutDocument = Schema.Struct({
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  layout: Schema.Record(Schema.String, Schema.Unknown),
  viewOverrides: Schema.Record(Schema.String, Schema.Boolean),
});
export type SpaceLayoutDocument = typeof SpaceLayoutDocument.Type;

export const SpaceLayoutPutInput = Schema.Struct({
  expectedRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  layout: Schema.Record(Schema.String, Schema.Unknown),
  viewOverrides: Schema.Record(Schema.String, Schema.Boolean),
});
export type SpaceLayoutPutInput = typeof SpaceLayoutPutInput.Type;

export class SpaceLayoutConflictError extends Schema.TaggedError<SpaceLayoutConflictError>()(
  "SpaceLayoutConflictError",
  { latest: SpaceLayoutDocument },
) {
  override get message(): string {
    return `Space layout revision ${this.latest.revision} is newer than the write.`;
  }
}

export const DeviceControlEntry = Schema.Struct({
  deviceId: DeviceId,
  hostId: Schema.optional(DeviceHostId),
  controllerId: Schema.NullOr(Schema.String),
  epoch: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** Set on this device until its launcher close is confirmed. Other devices stay unchanged. */
  handoff: Schema.optional(Schema.Literals(["pending"])),
});
export type DeviceControlEntry = typeof DeviceControlEntry.Type;

export const DeviceControlSnapshot = Schema.Struct({
  devices: Schema.Array(DeviceControlEntry),
  /** Set when human control was recorded but in-flight agent work is not confirmed finished. */
  handoff: Schema.optional(Schema.Literals(["pending"])),
});
export type DeviceControlSnapshot = typeof DeviceControlSnapshot.Type;

export const DeviceControlTakeInput = Schema.Struct({
  deviceId: DeviceId,
  hostId: Schema.optional(DeviceHostId),
});
export type DeviceControlTakeInput = typeof DeviceControlTakeInput.Type;

export const WORKSPACE_COLLAB_METHODS = {
  subscribeWriterLeases: "workspace.writerLeases.subscribe",
  interruptTakeover: "workspace.writerLease.interruptTakeover",
  subscribeDraftProposals: "workspace.draftProposals.subscribe",
  submitDraftProposal: "workspace.draftProposal.submit",
  reviewDraftProposal: "workspace.draftProposal.review",
  subscribeSpaceLayout: "workspace.spaceLayout.subscribe",
  readSpaceLayout: "workspace.spaceLayout.read",
  putSpaceLayout: "workspace.spaceLayout.put",
  subscribeDeviceControl: "device.control.subscribe",
  takeDeviceControl: "device.takeControl",
  releaseDeviceControl: "device.releaseControl",
} as const;
