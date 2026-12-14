import type { EnvironmentPresentation } from "@exodus/client-runtime/host/connection";
import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopEnvironmentBootstrap,
  type ExecutionEnvironmentDescriptor,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import {
  desktopLocalConnectionId,
  isDesktopLocalConnectionTarget,
} from "~/connection/desktopLocal";
import { environmentPresentations } from "~/environments/environments";
import type { InboxHostPlatform } from "../inboxTypes";

type InboxHostSource = {
  readonly entry: Pick<EnvironmentPresentation["entry"], "target" | "profile">;
  readonly connection: Pick<EnvironmentPresentation["connection"], "phase">;
  readonly serverConfig: {
    readonly environment: Pick<ExecutionEnvironmentDescriptor, "environmentId" | "platform">;
  } | null;
};

function sameEndpoint(left: string, right: string | null): boolean {
  if (right === null) return false;
  try {
    return new URL(left).href === new URL(right).href;
  } catch {
    return false;
  }
}

function isResolvedWsl(
  entry: InboxHostSource["entry"],
  readLocalBackends: () => readonly DesktopEnvironmentBootstrap[],
): boolean {
  const target = entry.target;
  const profile = Option.getOrNull(entry.profile);
  const route =
    target._tag === "PrimaryConnectionTarget"
      ? target
      : isDesktopLocalConnectionTarget(target) &&
          profile?._tag === "BearerConnectionProfile" &&
          profile.environmentId === target.environmentId &&
          profile.connectionId === target.connectionId
        ? profile
        : null;
  if (route === null) return false;
  try {
    return readLocalBackends().some((backend) => {
      const sameBackend =
        target._tag === "PrimaryConnectionTarget"
          ? backend.id === PRIMARY_LOCAL_ENVIRONMENT_ID
          : isDesktopLocalConnectionTarget(target) &&
            target.connectionId === desktopLocalConnectionId(backend.id);
      return Boolean(
        sameBackend &&
        backend.runningDistro?.trim() &&
        sameEndpoint(route.httpBaseUrl, backend.httpBaseUrl) &&
        sameEndpoint(route.wsBaseUrl, backend.wsBaseUrl),
      );
    });
  } catch {
    // A missing or unavailable Desktop bridge does not contradict the server's Linux descriptor.
    return false;
  }
}

export function resolveInboxHostPlatform(
  environmentId: EnvironmentId,
  environment: InboxHostSource | null,
  readLocalBackends: () => readonly DesktopEnvironmentBootstrap[],
): InboxHostPlatform | null {
  const descriptor = environment?.serverConfig?.environment;
  if (
    environment?.connection.phase !== "connected" ||
    descriptor?.environmentId !== environmentId ||
    environment.entry.target.environmentId !== environmentId ||
    descriptor.platform.os === "unknown"
  ) {
    return null;
  }
  const { os } = descriptor.platform;
  return os === "linux" && isResolvedWsl(environment.entry, readLocalBackends) ? "wsl" : os;
}

const idlePlatform = Atom.make<InboxHostPlatform | null>(null);
const hostPlatform = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    resolveInboxHostPlatform(
      environmentId,
      get(environmentPresentations.presentationAtom(environmentId)),
      () =>
        typeof window === "undefined"
          ? []
          : (window.desktopBridge?.getLocalEnvironmentBootstraps() ?? []),
    ),
  ).pipe(Atom.setIdleTTL(0)),
);

export function useInboxHostPlatform(environmentId: EnvironmentId | null) {
  return useAtomValue(environmentId === null ? idlePlatform : hostPlatform(environmentId));
}
