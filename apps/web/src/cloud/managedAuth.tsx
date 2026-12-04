import { useClerk, useUser } from "@clerk/react";
import {
  createCloudAccountService,
  ManagedRelay,
  setManagedRelaySession,
} from "@exodus/client-runtime/host/connection";
import {
  reportAtomCommandResult,
  runAtomCommand,
  settleAsyncResult,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import * as Effect from "effect/Effect";
import { useEffect, type ReactNode } from "react";

import { environmentCatalog } from "../connection/catalog";
import { runtime } from "../connection/effectRuntime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { resolveClerkSignInProps } from "./clerk/authRedirect";
import { CloudAccountProvider, type CloudAccountContextValue } from "./clerk/cloudAccountContext";
import { resolveRelayClerkTokenOptions } from "./publicConfig";

export function deactivateManagedRelayAuthentication(): void {
  setManagedRelaySession(appAtomRegistry, null);
}

export function activateManagedRelayAuthentication(
  accountId: string,
  readClerkToken: () => Promise<string | null>,
): void {
  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken,
  });
}

type ClerkInstance = ReturnType<typeof useClerk>;

function clerkTokenReader(clerk: ClerkInstance): () => Promise<string | null> {
  return async () =>
    clerk.session ? await clerk.session.getToken(resolveRelayClerkTokenOptions()) : null;
}

// A failed route removal fails the switch, so the next account never activates over the old routes.
async function cleanUpManagedRelayAccount(): Promise<void> {
  const [removal, tokenReset] = await Promise.all([
    runAtomCommand(appAtomRegistry, environmentCatalog.removeRelayEnvironments, undefined, {
      reportFailure: false,
      reportDefect: false,
    }),
    settleAsyncResult(() =>
      runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      ),
    ),
  ]);
  reportAtomCommandResult(tokenReset, { label: "cloud account cleanup" });
  if (removal._tag !== "Success") throw squashAtomCommandFailure(removal);
}

const managedRelayAccountService = createCloudAccountService<ClerkInstance>({
  deactivate: deactivateManagedRelayAuthentication,
  detach: deactivateManagedRelayAuthentication,
  cleanUp: cleanUpManagedRelayAccount,
  activate: ({ source, accountId }) =>
    activateManagedRelayAuthentication(accountId, clerkTokenReader(source)),
});

export function ManagedRelayAuthProvider({ children }: { readonly children: ReactNode }) {
  // ClerkProvider creates the Clerk instance and owns its lifetime, so the
  // account service observes it for as long as this provider is mounted.
  const clerk = useClerk();
  const { isLoaded, isSignedIn, user } = useUser();
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- attaches the Clerk instance to the managed relay account service for the provider's lifetime
  useEffect(() => managedRelayAccountService.attach(clerk), [clerk]);

  const isElectron = typeof window !== "undefined" && Boolean(window.desktopBridge);
  const email =
    user?.primaryEmailAddress?.emailAddress ?? user?.emailAddresses?.[0]?.emailAddress ?? null;
  const displayName = user?.fullName?.trim() || user?.username?.trim() || null;
  const photoUrl = user?.imageUrl?.trim() || null;

  const accountValue: CloudAccountContextValue = {
    available: true,
    isLoaded,
    signedIn: Boolean(isSignedIn && user),
    email,
    displayName,
    photoUrl,
    signInWithGoogle: () => {
      const href = typeof window !== "undefined" ? window.location.href : "";
      clerk.openSignIn(resolveClerkSignInProps(href, isElectron));
    },
    signOut: async () => {
      await clerk.signOut();
    },
  };

  return <CloudAccountProvider value={accountValue}>{children}</CloudAccountProvider>;
}
