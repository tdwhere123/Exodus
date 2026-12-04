import {
  type DeviceControlTakeInput,
  type DraftProposalReviewInput,
  type DraftProposalSubmitInput,
  type SpaceLayoutPutInput,
  type WriterTakeoverInput,
} from "@exodus/contracts/workspace";
import { WORKSPACE_COLLAB_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import * as SpaceLayoutStore from "../../../host/settings/spaceLayout.ts";
import * as DeviceService from "../../../workspace/device/service/DeviceService.ts";
import * as DraftProposalStore from "../../../workspace/files/leases/draftProposalStore.ts";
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
  [WORKSPACE_COLLAB_METHODS.interruptTakeover]: (input: WriterTakeoverInput) =>
    Effect.flatMap(lookup(ResourceWriterLease), (leases) =>
      leases.interrupt(input, currentStopWriterRun()),
    ),
  [WORKSPACE_COLLAB_METHODS.subscribeDraftProposals]: () =>
    changes(DraftProposalStore.DraftProposalStore, (drafts) => drafts.subscribe()),
  [WORKSPACE_COLLAB_METHODS.submitDraftProposal]: (input: DraftProposalSubmitInput) =>
    Effect.flatMap(lookup(DraftProposalStore.DraftProposalStore), (drafts) => drafts.submit(input)),
  [WORKSPACE_COLLAB_METHODS.reviewDraftProposal]: (input: DraftProposalReviewInput) =>
    Effect.flatMap(lookup(DraftProposalStore.DraftProposalStore), (drafts) => drafts.review(input)),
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
