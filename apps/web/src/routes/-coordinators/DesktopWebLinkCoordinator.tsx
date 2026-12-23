import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import { resolveChangeRequestLinkTarget } from "@exodus/client-runtime/workspace/source-control/pull-request/change-request-links";
import { sourceControlClients } from "@exodus/client-runtime/workspace/source-control/forge/clients";
import { promptLinkAppPath } from "@exodus/shared/promptLinks";
import { readPairingAppLink, resolveRemotePairingTarget } from "@exodus/shared/remote";
import { useRouter } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { connectPairing } from "~/connection/onboarding";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { requestConfirmDialog } from "~/host/confirmDialog";
import { isLocalEnvironmentDisabled } from "~/host/localEnvironment";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { defaultSpaceStore } from "~/space/spaceStore";
import { readProjects } from "~/environments/entities";
import { usePrimaryEnvironment } from "~/environments/environments";
import { environmentServerConfigsAtom } from "~/environments/server";
import { allReachableShellsLiveAtom } from "~/environments/shell";
import { useAtomCommand } from "~/rpc/atomHooks";
import { toastManager } from "~/ui/layout/toast";
import { getDesktopBridge } from "~/platform/platformBridge";

const EXODUS_SCHEME_PATTERN = /^exodus(?:-[a-z]+)?:/i;

/** Resolves once every reachable environment has reported its projects or settled offline. */
const projectsSettled = (): Promise<void> =>
  Effect.runPromise(
    AtomRegistry.toStream(appAtomRegistry, allReachableShellsLiveAtom).pipe(
      Stream.filter((settled) => settled),
      Stream.runHead,
      Effect.asVoid,
    ),
  );

function openMatchingCommitInSpace(url: string): boolean {
  const projects = readProjects();
  for (const project of projects) {
    const identity = project.repositoryIdentity;
    if (!identity) continue;
    const parsedCommit = sourceControlClients.parseCommitUrl(url, identity.provider);
    if (
      parsedCommit === null ||
      identity.provider !== parsedCommit.definition.kind ||
      !parsedCommit.definition.isChangeRequestInRepository(identity, parsedCommit.link)
    ) {
      continue;
    }
    return defaultSpaceStore.openResourceInTemporaryLayer({
      kind: "diff",
      projectId: project.id,
      scope: { kind: "commit", commitSha: parsedCommit.link.sha },
    });
  }
  return false;
}

export function DesktopWebLinkCoordinator() {
  const router = useRouter();
  const gt = useGT();
  const primaryEnvironment = usePrimaryEnvironment();
  const openPullRequestsInApp = useClientSettings((settings) => settings.pullRequestLinksOpenInApp);
  const connectPairingEnvironment = useAtomCommand(connectPairing, { reportFailure: false });
  const queueRef = useRef(Promise.resolve());
  const pairedUrlsRef = useRef(new Set<string>());
  const webLinks = getDesktopBridge()?.webLinks;
  // A sync IPC read; the setting only changes across a relaunch.
  const [localEnvironmentDisabled] = useState(isLocalEnvironmentDisabled);
  // With Local environment disabled there is no primary to wait for, so links run against the
  // saved remote environments instead of waiting forever.
  const ready =
    webLinks !== undefined &&
    (localEnvironmentDisabled ||
      (primaryEnvironment?.connection.phase === "connected" &&
        primaryEnvironment.serverConfig !== null));

  const reportPairingFailure = (error: unknown) =>
    toastManager.add({
      type: "error",
      title: gt("Could not add backend"),
      description: thrownErrorMessage(error, m) ?? gt("Failed to add backend."),
      data: { actionLayout: "stacked-end" },
    });

  // Any page can open a pairing link, so the user confirms the host before its one-time token is spent.
  const pairFromLink = async (pairingUrl: string) => {
    // A repeated click would only ask again and then fail on the spent one-time token.
    if (pairedUrlsRef.current.has(pairingUrl)) return;
    // The origin keeps the scheme visible, so a plain HTTP backend is not mistaken for HTTPS.
    let origin: string;
    try {
      origin = new URL(resolveRemotePairingTarget({ pairingUrl }).httpBaseUrl).origin;
    } catch (error) {
      reportPairingFailure(error);
      return;
    }
    const confirmed =
      (await requestConfirmDialog(gt("Add the backend at {origin}?", { origin }))) ?? false;
    if (!confirmed) return;
    const result = await connectPairingEnvironment({ pairingUrl });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) reportPairingFailure(squashAtomCommandFailure(result));
      return;
    }
    pairedUrlsRef.current.add(pairingUrl);
    toastManager.add({
      type: "success",
      title: gt("Backend added"),
      description: gt("The environment is saved and will reconnect on app startup."),
    });
  };

  const openChangeRequestInSpace = (url: string): boolean => {
    if (!openPullRequestsInApp) return false;
    const serverConfigs = appAtomRegistry.get(environmentServerConfigsAtom);
    const target = resolveChangeRequestLinkTarget({
      url,
      projects: readProjects(),
      configLoaded: (environmentId) => serverConfigs.has(environmentId),
      environmentId: undefined,
      primaryEnvironmentId: primaryEnvironment?.environmentId ?? null,
      lendHostProject: false,
    });
    if (target !== null) {
      defaultSpaceStore.setViewKindEnabled("pr", true);
      defaultSpaceStore.openResourceInTemporaryLayer({
        kind: "pr",
        projectId: target.project.id,
        repository: target.repository,
        number: target.number,
        ...(target.host === undefined ? {} : { host: target.host }),
      });
      return true;
    }
    return openMatchingCommitInSpace(url);
  };

  const openLink = useEffectEvent(async (url: string) => {
    const pairingUrl = readPairingAppLink(url);
    if (pairingUrl !== null) {
      await pairFromLink(pairingUrl);
      return;
    }
    if (promptLinkAppPath(url) !== null || EXODUS_SCHEME_PATTERN.test(url)) {
      await router.navigate({ to: "/" });
      return;
    }
    if (openChangeRequestInSpace(url)) {
      await router.navigate({ to: "/" });
      return;
    }
    await router.navigate({ to: "/" });
  });

  const receiveLink = useEffectEvent((url: string) => {
    // A connected server publishes its config before its project snapshot, so a source control
    // link delivered at launch would miss its project. Hold those links until discovery settles;
    // an ordinary link never waits for it.
    const hold =
      openPullRequestsInApp &&
      (sourceControlClients.parseChangeRequestUrl(url) !== null ||
        sourceControlClients.parseCommitUrl(url) !== null)
        ? projectsSettled()
        : Promise.resolve();
    void hold.then(() => {
      queueRef.current = queueRef.current.then(() => openLink(url)).catch(() => undefined);
    });
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to desktop web link opens over the bridge and marks the renderer ready
  useEffect(() => {
    if (!ready || webLinks === undefined) return;
    let subscribed = true;
    const unsubscribe = webLinks.onOpen(receiveLink);
    queueMicrotask(() => {
      if (subscribed) void webLinks.setReady(true).catch(() => undefined);
    });
    return () => {
      subscribed = false;
      void webLinks.setReady(false).catch(() => undefined);
      unsubscribe();
    };
  }, [ready, webLinks]);

  return null;
}
