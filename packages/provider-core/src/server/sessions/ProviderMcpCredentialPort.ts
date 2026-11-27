import type { ProviderInstanceId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { ExecutionRunIdentity, McpProviderSessionConfig } from "./mcpSession.ts";

export type McpCapability =
  | "preview"
  | "orchestration"
  | "worktree"
  | "device"
  | "pull-requests"
  | "issues"
  | "background-wait";

export interface McpCredentialRequest {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly execution?: ExecutionRunIdentity;
  readonly maintenanceOperationId?: string;
  /** Controls the default preview capability when no capability set is supplied. */
  readonly browserToolsAvailable?: boolean;
  readonly capabilities?: ReadonlySet<McpCapability>;
  readonly subagent?: boolean;
}

export class ProviderMcpCredentialPort extends Context.Service<
  ProviderMcpCredentialPort,
  {
    readonly issue: (request: McpCredentialRequest) => Effect.Effect<McpProviderSessionConfig>;
    readonly canReuse: (request: {
      readonly credential: Pick<
        McpProviderSessionConfig,
        "providerSessionId" | "authorizationHeader"
      >;
      readonly threadId: ThreadId;
      readonly providerInstanceId: ProviderInstanceId;
      readonly execution: ExecutionRunIdentity | undefined;
      readonly expectedCapabilities: ReadonlyMap<McpCapability, boolean>;
      readonly subagent: boolean;
    }) => Effect.Effect<boolean>;
    readonly touch: (threadId: ThreadId) => Effect.Effect<void>;
    readonly revokeProviderSession: (providerSessionId: string) => Effect.Effect<void>;
    readonly revokeThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly armMaintenance?: (
      providerSessionId: string,
      settledRunId: RunId,
      operationId: string,
    ) => Effect.Effect<boolean>;
    readonly revokeMaintenance?: (
      providerSessionId: string,
      operationId: string,
    ) => Effect.Effect<void>;
  }
>()("@exodus/provider-core/server/sessions/ProviderMcpCredentialPort") {}
