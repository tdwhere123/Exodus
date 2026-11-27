import type { CommandPayloadFor } from "@exodus/contracts/protocol/command";
import {
  ObservationCommandDescriptors,
  ObservationSubscriptionCreateCommand,
  ObservationSubscriptionUpdateCommand,
  ObservationSubscriptionPauseCommand,
  ObservationSubscriptionResumeCommand,
  ObservationSubscriptionDeleteCommand,
} from "@exodus/contracts/observation";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const encodeCreateObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionCreateCommand].payload,
  { onExcessProperty: "error" },
);
const encodeUpdateObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionUpdateCommand].payload,
  { onExcessProperty: "error" },
);
const encodePauseObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionPauseCommand].payload,
  { onExcessProperty: "error" },
);
const encodeResumeObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionResumeCommand].payload,
  { onExcessProperty: "error" },
);
const encodeDeleteObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionDeleteCommand].payload,
  { onExcessProperty: "error" },
);

export const makeCreateObservationSubscriptionEnvelope = ({
  requestId,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionCreateCommand> & {
  readonly requestId: string;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionCreateCommand>({
    requestId,
    command: ObservationSubscriptionCreateCommand,
    payload: encodeCreateObservationSubscription(payload),
  });

export const makeUpdateObservationSubscriptionEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionUpdateCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionUpdateCommand>({
    requestId,
    expectedVersion,
    command: ObservationSubscriptionUpdateCommand,
    payload: encodeUpdateObservationSubscription(payload),
  });

export const makePauseObservationSubscriptionEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionPauseCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionPauseCommand>({
    requestId,
    expectedVersion,
    command: ObservationSubscriptionPauseCommand,
    payload: encodePauseObservationSubscription(payload),
  });

export const makeResumeObservationSubscriptionEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionResumeCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionResumeCommand>({
    requestId,
    expectedVersion,
    command: ObservationSubscriptionResumeCommand,
    payload: encodeResumeObservationSubscription(payload),
  });

export const makeDeleteObservationSubscriptionEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionDeleteCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionDeleteCommand>({
    requestId,
    expectedVersion,
    command: ObservationSubscriptionDeleteCommand,
    payload: encodeDeleteObservationSubscription(payload),
  });
