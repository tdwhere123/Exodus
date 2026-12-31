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
import { useRef } from "react";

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
  const connectPairingEnvironment = useAtomCommand(connectPairing, { reportFailure: false });
  const pairedRef = useRef(new Set<string>());

  const pairWithLink = async (link: string): Promise<string | null> => {
    const pairingUrl = normalizeMobilePairingLink(link);
    if (pairingUrl === null) return "配对密钥或链接无效。";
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

  return { pairWithLink };
}
