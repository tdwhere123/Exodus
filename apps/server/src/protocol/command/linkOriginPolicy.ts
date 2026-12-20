import {
  linkOriginIsFenced,
  type ExecutionLinkOrigin,
  type ExecutionThreadShell,
} from "@exodus/contracts/execution";

import type { McpInvocationScope } from "./McpInvocationContext.ts";

type LinkCaller = {
  readonly scope: Pick<McpInvocationScope, "client">;
  readonly caller: Pick<ExecutionThreadShell, "linkOrigin"> | undefined;
};

/** The link a caller acts for: its own session, or the link that started its thread. */
export const callerLinkOrigin = ({ caller, scope }: LinkCaller): ExecutionLinkOrigin | undefined =>
  caller?.linkOrigin ??
  (scope.client?.linked === true
    ? {
        sessionId: scope.client.sessionId,
        label: scope.client.label,
        access: scope.client.access,
      }
    : undefined);

/** The link that fences a caller, if any: one paired below full access. */
export const fencingLinkOrigin = (caller: LinkCaller) => {
  const origin = callerLinkOrigin(caller);
  return origin !== undefined && linkOriginIsFenced(origin) ? origin : undefined;
};
