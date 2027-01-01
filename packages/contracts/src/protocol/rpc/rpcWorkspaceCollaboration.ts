import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../../access/session/auth.ts";
import {
  DeviceControlInterrupted,
  DeviceError,
  DeviceHostAmbiguousError,
  DeviceOnOtherHostError,
} from "../../workspace/device/device.ts";
import {
  WORKSPACE_COLLAB_METHODS,
  DeviceControlSnapshot,
  DeviceControlTakeInput,
  DraftProposal,
  DraftProposalRejectedError,
  DraftProposalReviewInput,
  DraftProposalSnapshot,
  DraftProposalSubmitInput,
  DraftTaskReviewReadInput,
  DraftTaskReviewDecisionInput,
  DraftTaskReviewReceipt,
  DraftTaskReviewView,
  SpaceLayoutConflictError,
  SpaceLayoutDocument,
  SpaceLayoutPutInput,
  WriterLeaseSnapshot,
  WriterTakeoverInput,
  WriterTakeoverResult,
  WriterTakeoverStopError,
  WriterTakeoverUnavailableError,
} from "../../workspace/files/collaboration.ts";

const authorization = Schema.Union([EnvironmentAuthorizationError]);

export const workspaceCollaborationRpcs = [
  Rpc.make(WORKSPACE_COLLAB_METHODS.subscribeWriterLeases, {
    payload: Schema.Struct({}),
    success: WriterLeaseSnapshot,
    error: authorization,
    stream: true,
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.interruptTakeover, {
    payload: WriterTakeoverInput,
    success: WriterTakeoverResult,
    error: Schema.Union([
      WriterTakeoverUnavailableError,
      WriterTakeoverStopError,
      EnvironmentAuthorizationError,
    ]),
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.subscribeDraftProposals, {
    payload: Schema.Struct({}),
    success: DraftProposalSnapshot,
    error: authorization,
    stream: true,
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.readDraftTaskReview, {
    payload: DraftTaskReviewReadInput,
    success: DraftTaskReviewView,
    error: Schema.Union([DraftProposalRejectedError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.decideDraftTaskReview, {
    payload: DraftTaskReviewDecisionInput,
    success: DraftTaskReviewReceipt,
    error: Schema.Union([DraftProposalRejectedError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.submitDraftProposal, {
    payload: DraftProposalSubmitInput,
    success: DraftProposal,
    error: Schema.Union([DraftProposalRejectedError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.reviewDraftProposal, {
    payload: DraftProposalReviewInput,
    success: DraftProposal,
    error: Schema.Union([DraftProposalRejectedError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.subscribeSpaceLayout, {
    payload: Schema.Struct({}),
    success: SpaceLayoutDocument,
    error: authorization,
    stream: true,
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.readSpaceLayout, {
    payload: Schema.Struct({}),
    success: SpaceLayoutDocument,
    error: authorization,
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.putSpaceLayout, {
    payload: SpaceLayoutPutInput,
    success: SpaceLayoutDocument,
    error: Schema.Union([SpaceLayoutConflictError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.subscribeDeviceControl, {
    payload: Schema.Struct({}),
    success: DeviceControlSnapshot,
    error: authorization,
    stream: true,
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.takeDeviceControl, {
    payload: DeviceControlTakeInput,
    success: DeviceControlSnapshot,
    error: Schema.Union([
      DeviceControlInterrupted,
      DeviceError,
      DeviceHostAmbiguousError,
      DeviceOnOtherHostError,
      EnvironmentAuthorizationError,
    ]),
  }),
  Rpc.make(WORKSPACE_COLLAB_METHODS.releaseDeviceControl, {
    payload: DeviceControlTakeInput,
    success: DeviceControlSnapshot,
    error: Schema.Union([
      DeviceError,
      DeviceHostAmbiguousError,
      DeviceOnOtherHostError,
      EnvironmentAuthorizationError,
    ]),
  }),
] as const;
