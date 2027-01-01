import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  type DeviceControlTakeInput,
  type DraftProposalReviewInput,
  type DraftProposalSubmitInput,
  type DraftTaskReviewReadInput,
  type DraftTaskReviewDecisionInput,
  type SpaceLayoutPutInput,
  type WriterTakeoverInput,
  WriterTakeoverUnavailableError,
} from "@exodus/contracts/workspace";
import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { rpcAuthorizationError } from "../../../access/policy/PolicyEngine.ts";
import { WORKSPACE_COLLAB_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import * as SpaceLayoutStore from "../../../host/settings/spaceLayout.ts";
import * as DeviceService from "../../../workspace/device/service/DeviceService.ts";
import * as DraftProposalStore from "../../../workspace/files/leases/draftProposalStore.ts";
import { WorkspaceFileSystem } from "../../../workspace/files/fs/WorkspaceFileSystem.ts";
import { ServerEnvironment } from "../../../platform/identity/ServerEnvironmentTag.ts";
import { decideDraftTaskReview } from "../../../conversation/main/file-task-review/draftTaskReviewDecision.ts";
import {
  currentStopWriterRun,
  ResourceWriterLease,
} from "../../../workspace/files/leases/resourceWriterLease.ts";

const lookup = Effect.fn("WorkspaceCollaboration.lookup")(function* <Identifier, Shape>(
  tag: Context.Key<Identifier, Shape>,
) {
  const services = yield* Effect.context<never>();
  const found = Context.getOption(services as Context.Context<Identifier>, tag);
  if (Option.isNone(found)) {
    return yield* Effect.die(`Missing workspace collaboration service ${tag.key}`);
  }
  return found.value;
});

const changes = <Identifier, Shape, A>(
  tag: Context.Key<Identifier, Shape>,
  stream: (service: Shape) => Stream.Stream<A>,
) => Stream.unwrap(Effect.map(lookup(tag), stream));

export const makeWorkspaceCollaborationHandlers = (deps: {
  readonly currentSession: EnvironmentAuth.AuthenticatedSession;
}) => ({
  [WORKSPACE_COLLAB_METHODS.subscribeWriterLeases]: () =>
    changes(ResourceWriterLease, (leases) => leases.subscribe()),
  [WORKSPACE_COLLAB_METHODS.interruptTakeover]: Effect.fn(
    "WorkspaceCollaboration.interruptTakeover",
  )(function* (input: WriterTakeoverInput) {
    const principal = verifyHumanOperatePrincipal(deps.currentSession);
    if (principal === undefined) {
      return yield* new WriterTakeoverUnavailableError({
        message: "Stopping an active writer requires permission to operate conversations.",
      });
    }
    const leases = yield* lookup(ResourceWriterLease);
    const stop = currentStopWriterRun();
    return yield* leases.interrupt(
      input,
      stop === undefined ? undefined : (target) => stop(target, principal),
    );
  }),
  [WORKSPACE_COLLAB_METHODS.subscribeDraftProposals]: () =>
    changes(DraftProposalStore.DraftProposalStore, (drafts) => drafts.subscribe()).pipe(
      Stream.map(({ proposals }) => ({ proposals })),
    ),
  [WORKSPACE_COLLAB_METHODS.readDraftTaskReview]: Effect.fn(
    "WorkspaceCollaboration.readDraftTaskReview",
  )(function* (input: DraftTaskReviewReadInput) {
    const principal = verifyHumanReadPrincipal(deps.currentSession);
    if (!principal) return yield* rpcAuthorizationError(AuthOrchestrationReadScope);
    if (!principal.scopes.includes(AuthFilesystemReadScope))
      return yield* rpcAuthorizationError(AuthFilesystemReadScope);
    const drafts = yield* lookup(DraftProposalStore.DraftProposalStore);
    return yield* drafts.readTaskReview(input.reviewId);
  }),
  [WORKSPACE_COLLAB_METHODS.decideDraftTaskReview]: Effect.fn(
    "WorkspaceCollaboration.decideDraftTaskReview",
  )(function* (input: DraftTaskReviewDecisionInput) {
    const principal = verifyHumanOperatePrincipal(deps.currentSession);
    if (principal === undefined) return yield* rpcAuthorizationError(AuthOrchestrationOperateScope);
    if (!deps.currentSession.scopes.includes(AuthFilesystemWriteScope))
      return yield* rpcAuthorizationError(AuthFilesystemWriteScope);
    const sql = yield* lookup(SqlClient.SqlClient);
    const drafts = yield* lookup(DraftProposalStore.DraftProposalStore);
    const files = yield* lookup(WorkspaceFileSystem);
    const leases = yield* lookup(ResourceWriterLease);
    const environment = yield* lookup(ServerEnvironment);
    const fs = yield* lookup(FileSystem.FileSystem);
    const path = yield* lookup(Path.Path);
    return yield* decideDraftTaskReview(input, principal).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(DraftProposalStore.DraftProposalStore, drafts),
      Effect.provideService(WorkspaceFileSystem, files),
      Effect.provideService(ResourceWriterLease, leases),
      Effect.provideService(ServerEnvironment, environment),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
  }),
  [WORKSPACE_COLLAB_METHODS.submitDraftProposal]: (input: DraftProposalSubmitInput) =>
    Effect.flatMap(lookup(DraftProposalStore.DraftProposalStore), (drafts) => drafts.submit(input)),
  [WORKSPACE_COLLAB_METHODS.reviewDraftProposal]: Effect.fn(
    "WorkspaceCollaboration.reviewDraftProposal",
  )(function* (input: DraftProposalReviewInput) {
    if (verifyHumanOperatePrincipal(deps.currentSession) === undefined)
      return yield* rpcAuthorizationError(AuthOrchestrationOperateScope);
    const drafts = yield* lookup(DraftProposalStore.DraftProposalStore);
    return yield* drafts.review(input);
  }),
  [WORKSPACE_COLLAB_METHODS.subscribeSpaceLayout]: () =>
    changes(SpaceLayoutStore.SpaceLayoutStore, (layouts) => layouts.subscribe()),
  [WORKSPACE_COLLAB_METHODS.readSpaceLayout]: () =>
    Effect.flatMap(lookup(SpaceLayoutStore.SpaceLayoutStore), (layouts) => layouts.read()),
  [WORKSPACE_COLLAB_METHODS.putSpaceLayout]: (input: SpaceLayoutPutInput) =>
    Effect.flatMap(lookup(SpaceLayoutStore.SpaceLayoutStore), (layouts) => layouts.put(input)),
  [WORKSPACE_COLLAB_METHODS.subscribeDeviceControl]: () =>
    changes(DeviceService.DeviceService, (devices) => devices.controlChanges()),
  [WORKSPACE_COLLAB_METHODS.takeDeviceControl]: (input: DeviceControlTakeInput) =>
    Effect.flatMap(lookup(DeviceService.DeviceService), (devices) =>
      devices.takeControl({ ...input, viewerId: deps.currentSession.sessionId }),
    ),
  [WORKSPACE_COLLAB_METHODS.releaseDeviceControl]: (input: DeviceControlTakeInput) =>
    Effect.flatMap(lookup(DeviceService.DeviceService), (devices) =>
      devices.releaseControl({ ...input, viewerId: deps.currentSession.sessionId }),
    ),
});
