import { useAtomValue } from "@effect/atom-react";
import {
  linkableMachines,
  offersLinkedEnvironments,
  type LinkableMachine,
  type LinkRequestItem,
} from "@exodus/client-runtime/host/connection";
import type { AuthMcpClientAccess } from "@exodus/contracts/access";
import type { PeerLinkRequestAnswerInput, PeerLinkSummary } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";

import { mintPeerPairingCode } from "~/environments/access";
import {
  peerLinksEnvironment,
  useEnvironments,
  useRetainedRelayEnvironments,
} from "~/environments/environments";
import { serverEnvironment } from "~/environments/server";
import { useAtomCommand } from "~/rpc/atomHooks";

import {
  TimelineLinkRequestCard,
  type LinkRequestAnswerOutcome,
  type MintPairingCodeOutcome,
} from "./TimelineLinkRequestCard";

const EMPTY_MACHINES: ReadonlyArray<LinkableMachine> = [];
const EMPTY_LINKS: ReadonlyArray<PeerLinkSummary> = [];
const nullServerConfigAtom = Atom.make(null);
const idleLinksAtom = Atom.make(
  AsyncResult.initial<{ readonly links: ReadonlyArray<PeerLinkSummary> }>(),
);

export function ConnectedTimelineLinkRequestCard({
  item,
  environmentId,
  visibility = "local",
}: {
  readonly item: LinkRequestItem;
  readonly environmentId: EnvironmentId | null;
  readonly visibility?: "local" | "inherited" | "synthetic" | undefined;
}) {
  const serverConfig = useAtomValue(
    environmentId === null
      ? nullServerConfigAtom
      : serverEnvironment.configValueAtom(environmentId),
  );
  const linkedEnvironmentsOffered = offersLinkedEnvironments(serverConfig);
  const shouldLoadMachines =
    environmentId !== null &&
    visibility === "local" &&
    item.linkStatus === "pending" &&
    linkedEnvironmentsOffered;

  const { environments } = useEnvironments();
  const connect = useRetainedRelayEnvironments();
  const linksResult = useAtomValue(
    shouldLoadMachines ? peerLinksEnvironment.list({ environmentId, input: {} }) : idleLinksAtom,
  );
  const answerCommand = useAtomCommand(peerLinksEnvironment.answerRequest, {
    reportFailure: false,
    reportDefect: false,
  });
  const mintCommand = useAtomCommand(mintPeerPairingCode, {
    reportFailure: false,
    reportDefect: false,
  });

  const links = AsyncResult.isSuccess(linksResult) ? linksResult.value.links : EMPTY_LINKS;
  const machines = shouldLoadMachines
    ? linkableMachines({ environments, threadEnvironmentId: environmentId, links, connect })
    : EMPTY_MACHINES;

  const handleMintPairingCode =
    environmentId === null
      ? undefined
      : async (
          targetEnvironmentId: EnvironmentId,
          access: AuthMcpClientAccess,
        ): Promise<MintPairingCodeOutcome> => {
          const result = await mintCommand({ environmentId: targetEnvironmentId, input: access });
          return result._tag === "Failure"
            ? { ok: false, failure: Cause.squash(result.cause) }
            : { ok: true, credential: result.value };
        };

  const handleAnswer =
    environmentId === null
      ? undefined
      : async (input: PeerLinkRequestAnswerInput): Promise<LinkRequestAnswerOutcome> => {
          const result = await answerCommand({ environmentId, input });
          return result._tag === "Failure"
            ? { ok: false, failure: Cause.squash(result.cause) }
            : { ok: true };
        };

  return (
    <TimelineLinkRequestCard
      item={item}
      visibility={visibility}
      linkedEnvironmentsOffered={linkedEnvironmentsOffered}
      machines={machines}
      onMintPairingCode={handleMintPairingCode}
      onAnswer={handleAnswer}
    />
  );
}
