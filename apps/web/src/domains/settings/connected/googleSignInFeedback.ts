export type GoogleSignInPhase =
  | "idle"
  | "loading"
  | "unavailable"
  | "waiting"
  | "cancelled"
  | "error";

export interface GoogleSignInFeedback {
  readonly phase: GoogleSignInPhase;
  readonly notice: string | null;
}

export function feedbackForProfileRead(input: {
  readonly failed: boolean;
  readonly signedIn: boolean;
  readonly clientIdConfigured: boolean;
  readonly checkFailed: string;
}): GoogleSignInFeedback {
  if (input.failed) return { phase: "error", notice: input.checkFailed };
  if (input.signedIn || input.clientIdConfigured) return { phase: "idle", notice: null };
  return { phase: "idle", notice: null };
}

export function feedbackForSignInStart(input: {
  readonly profileLoaded: boolean;
  readonly profileFailed: boolean;
  readonly clientIdConfigured: boolean;
  readonly checking: string;
  readonly checkFailed: string;
  readonly unavailable: string;
}): GoogleSignInFeedback {
  if (!input.profileLoaded && !input.profileFailed) {
    return { phase: "loading", notice: input.checking };
  }
  if (!input.profileLoaded) return { phase: "error", notice: input.checkFailed };
  if (!input.clientIdConfigured) return { phase: "unavailable", notice: input.unavailable };
  return { phase: "waiting", notice: null };
}

export function feedbackForSignInOutcome(input: {
  readonly ok: boolean;
  readonly reason?: "cancelled" | "unavailable" | "error" | undefined;
  readonly error?: string | undefined;
  readonly cancelled: string;
  readonly unavailable: string;
  readonly failed: string;
}): GoogleSignInFeedback {
  if (input.ok) return { phase: "waiting", notice: null };
  if (input.reason === "cancelled") {
    return { phase: "cancelled", notice: input.error ?? input.cancelled };
  }
  if (input.reason === "unavailable") {
    return { phase: "unavailable", notice: input.error ?? input.unavailable };
  }
  return { phase: "error", notice: input.error ?? input.failed };
}

export function feedbackForSignInTimeout(timedOut: string): GoogleSignInFeedback {
  return { phase: "cancelled", notice: timedOut };
}

/** A profile read that fails while the browser flow is still open. The wait stays open. */
export function feedbackForWaitPollFailure(checkFailed: string): GoogleSignInFeedback {
  return { phase: "waiting", notice: checkFailed };
}
