import { AuthDiagnosticsReadScope, AuthEnvironmentMaintainScope } from "@exodus/contracts/access";
import type { ServerProcessDiagnosticsResult } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import { verifyHumanOperatePrincipal } from "../../../access/session/HumanPrincipal.ts";
import { isRemoteReachableHost } from "../../../access/session/sessionCookie.ts";
import type { ServerConfig } from "../../../platform/config/ServerConfig.ts";
import type { AuthenticatedSession } from "../../../protocol/auth/EnvironmentAuthTag.ts";
import type { ProcessDiagnostics } from "../../../host/diagnostics/ProcessDiagnostics.ts";

export function canReadLocalPiOwnerMetrics(
  config: Pick<ServerConfig["Service"], "mode" | "host">,
  session: AuthenticatedSession,
): boolean {
  return (
    config.mode === "desktop" &&
    config.host !== undefined &&
    !isRemoteReachableHost(config.host) &&
    session.method === "bearer-access-token" &&
    session.subject === "desktop-bootstrap" &&
    session.scopes.includes(AuthDiagnosticsReadScope) &&
    session.scopes.includes(AuthEnvironmentMaintainScope) &&
    verifyHumanOperatePrincipal(session) !== undefined
  );
}

/** Does not change the generic diagnostics result or start private sampling for other callers. */
export const includeLocalPiOwnerDiagnostics = Effect.fn("LocalPiOwnerDiagnostics.read")(function* (
  config: Pick<ServerConfig["Service"], "mode" | "host">,
  session: AuthenticatedSession,
  diagnostics: Pick<ProcessDiagnostics["Service"], "read" | "readLocalPiRoots">,
): Effect.fn.Return<ServerProcessDiagnosticsResult> {
  const generic = yield* diagnostics.read;
  if (!canReadLocalPiOwnerMetrics(config, session)) return generic;
  const localPiRoots = yield* diagnostics.readLocalPiRoots;
  return localPiRoots.length === 0 ? generic : { ...generic, localPiRoots };
});
