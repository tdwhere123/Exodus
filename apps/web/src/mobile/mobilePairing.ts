import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import { readPairingAppLink } from "@exodus/shared/remote";
import { useRef } from "react";

import { connectPairing } from "~/connection/onboarding";
import { useAtomCommand } from "~/rpc/atomHooks";

/**
 * Accepts either an existing exodus://pair app link or the pairing URL it wraps.
 * Returns null when the text is not a usable link.
 */
export function normalizeMobilePairingLink(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  const wrapped = readPairingAppLink(trimmed);
  if (wrapped !== null) return wrapped;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

/** Pairs through the existing remote pairing command; resolves to an error message or null. */
export function useMobilePairingLink(): {
  readonly pairWithLink: (link: string) => Promise<string | null>;
  readonly pairFromAppLink: (appLink: string) => Promise<void>;
} {
  const connectPairingEnvironment = useAtomCommand(connectPairing, { reportFailure: false });
  const pairedRef = useRef(new Set<string>());

  const pairWithLink = async (link: string): Promise<string | null> => {
    const pairingUrl = normalizeMobilePairingLink(link);
    if (pairingUrl === null) return "配对链接无效。";
    if (pairedRef.current.has(pairingUrl)) return null;
    const result = await connectPairingEnvironment({ pairingUrl });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return "配对已取消。";
      const cause = squashAtomCommandFailure(result);
      return cause instanceof Error && cause.message.trim().length > 0
        ? cause.message
        : "配对失败。";
    }
    pairedRef.current.add(pairingUrl);
    return null;
  };

  const pairFromAppLink = async (appLink: string): Promise<void> => {
    if (readPairingAppLink(appLink) === null) return;
    await pairWithLink(appLink);
  };

  return { pairWithLink, pairFromAppLink };
}
