import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { ServerConfig } from "../../platform/config/ServerConfig.ts";
import type { AuthenticatedSession } from "../../protocol/auth/EnvironmentAuthTag.ts";
import { isRemoteReachableHost } from "./sessionCookie.ts";

export type LocalDesktopOwnerEnvironment = Pick<ServerConfig["Service"], "mode" | "host">;

export const isLocalDesktopOwnerHost = (config: LocalDesktopOwnerEnvironment): boolean =>
  config.mode === "desktop" && config.host !== undefined && !isRemoteReachableHost(config.host);

const desktopOwnerScopes = [
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
] as const;

/** A verified WS session identifies the row to recheck inside the caller's transaction. */
export const isLiveLocalDesktopOwnerSession = Effect.fn("Auth.isLiveLocalDesktopOwnerSession")(
  function* (
    config: LocalDesktopOwnerEnvironment,
    session: AuthenticatedSession | undefined,
    now: string,
  ) {
    if (
      !isLocalDesktopOwnerHost(config) ||
      session === undefined ||
      session.method !== "bearer-access-token" ||
      session.subject !== "desktop-bootstrap" ||
      !desktopOwnerScopes.every((scope) => session.scopes.includes(scope))
    )
      return false;

    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql`
      SELECT 1 FROM auth_sessions
      WHERE session_id = ${session.sessionId} AND desktop_bootstrap_attested = 1
        AND method = 'bearer-access-token' AND subject = 'desktop-bootstrap'
        AND proof_key_thumbprint IS NULL AND revoked_at IS NULL AND expires_at > ${now}
        AND (SELECT COUNT(DISTINCT value) FROM json_each(scopes)
          WHERE value IN ${sql.in(desktopOwnerScopes)}) = ${desktopOwnerScopes.length}
    `;
    return row !== undefined;
  },
);
