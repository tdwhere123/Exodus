import { AuthOrchestrationReadScope, type AuthSessionState } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AsyncResult, Atom } from "effect/reactivity";
import type { useBrowserVoiceControl } from "~/domains/interaction/voice/useBrowserVoiceControl";

// Benchmark the UI without a microphone, not without the voice controller contract.
export const unavailableBenchmarkVoice = {
  control: {
    status: "unavailable",
    unavailableTooltip: "Microphone unavailable in benchmark",
    onStart: () => {},
    onStop: () => {},
    onCancel: () => {},
  },
  stopForRun: () => {},
} satisfies ReturnType<typeof useBrowserVoiceControl>;

// This benchmark serves memory-backed rows for its one synthetic host. Model a
// read-only browser session for that host, not live discovery or a global grant.
const auth: AuthSessionState["auth"] = {
  policy: "loopback-browser",
  bootstrapMethods: [],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "benchmark-only",
};
const signedOut = Atom.make(AsyncResult.success<AuthSessionState>({ authenticated: false, auth }));
const signedIn = Atom.make(
  AsyncResult.success<AuthSessionState>({
    authenticated: true,
    auth,
    scopes: [AuthOrchestrationReadScope],
    permissions: [AuthOrchestrationReadScope],
  }),
);
export const benchmarkSessionFor = (expectedHost: EnvironmentId, currentHost: EnvironmentId) =>
  expectedHost === currentHost ? signedIn : signedOut;
