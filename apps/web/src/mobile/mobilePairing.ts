import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import {
  decodeExodusPairingKey,
  isExodusPairingKey,
  readPairingAppLink,
  resolveRemotePairingTarget,
} from "@exodus/shared/remote";

import { useGT } from "gt-react";

import { connectPairing } from "~/connection/onboarding";
import { useAtomCommand } from "~/rpc/atomHooks";

/** Accepts `exodus-pair-v1:...`, `exodus://pair`, or `http(s)://...` pairing URLs; returns null if invalid. */
export function normalizeMobilePairingLink(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  if (isExodusPairingKey(trimmed)) {
    return decodeExodusPairingKey(trimmed) !== null ? trimmed : null;
  }
  const wrapped = readPairingAppLink(trimmed);
  if (wrapped !== null) return wrapped;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Deep link arrival: returns the exodus://pair link to show on the pairing screen, or null
 * for links that are not pairing links. Nothing is paired until the user taps 连接.
 */
export function readMobilePairingDeepLink(appLink: string): string | null {
  const trimmed = appLink.trim();
  return readPairingAppLink(trimmed) === null ? null : trimmed;
}

/** Host label or origin the pairing key/link points at (never raw environmentId or fingerprint). */
export function describeMobilePairingHost(link: string): string | null {
  const pairingUrl = normalizeMobilePairingLink(link);
  if (pairingUrl === null) return null;
  if (isExodusPairingKey(pairingUrl)) {
    const decoded = decodeExodusPairingKey(pairingUrl);
    if (!decoded) return null;
    try {
      const origin = new URL(decoded.primaryUrl).origin;
      return decoded.label ? `${decoded.label}（${origin}）` : origin;
    } catch {
      return decoded.label ?? null;
    }
  }
  try {
    return new URL(resolveRemotePairingTarget({ pairingUrl }).httpBaseUrl).origin;
  } catch {
    return null;
  }
}

/** Pairs through the existing remote pairing command; resolves to an error message or null. */
export function useMobilePairingLink(): {
  readonly pairWithLink: (link: string) => Promise<string | null>;
} {
  const gt = useGT();
  const connectPairingEnvironment = useAtomCommand(connectPairing, { reportFailure: false });
  const pairWithLink = async (link: string): Promise<string | null> => {
    const pairingUrl = normalizeMobilePairingLink(link);
    if (pairingUrl === null) return gt("Invalid pairing key or link.");
    // connectPairing already owns single-flight registration across callers.
    const outcome = await connectPairingEnvironment({ pairingUrl });
    if (outcome._tag === "Failure") {
      // Interruption does not prove that host registration was rolled back.
      if (isAtomCommandInterrupted(outcome))
        return gt("Pairing result is unconfirmed. Check saved hosts before retrying.");
      const cause = squashAtomCommandFailure(outcome);
      return cause instanceof Error && cause.message.trim().length > 0
        ? cause.message
        : gt("Pairing failed.");
    }
    return null;
  };

  return { pairWithLink };
}
