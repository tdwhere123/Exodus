import type { InternalFault } from "@exodus/contracts/protocol/command";
import type {
  ExternalMcpChange,
  ExternalMcpOAuthRequest,
  ExternalMcpOAuthResponse,
  ExternalMcpChanged,
  ExternalMcpListResponse,
  ExternalMcpRejected,
} from "@exodus/contracts/protocol/mcp";
import { EXODUS_EXTERNAL_MCP_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ExternalMcpRegistry } from "../../../access/external-mcp/registry.ts";

export const makeExternalMcpHandlers = Effect.fn("ws.handlers.externalMcp")(function* () {
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(ExternalMcpRegistry));
  const missing = Effect.fail({ _tag: "internal_fault" } as const);
  return {
    [EXODUS_EXTERNAL_MCP_METHODS.list]: (): Effect.Effect<
      typeof ExternalMcpListResponse.Type,
      InternalFault | ExternalMcpRejected
    > => registry?.list() ?? missing,
    [EXODUS_EXTERNAL_MCP_METHODS.oauth]: (
      input: ExternalMcpOAuthRequest,
    ): Effect.Effect<ExternalMcpOAuthResponse, InternalFault | ExternalMcpRejected> =>
      registry?.oauth(input) ?? missing,
    [EXODUS_EXTERNAL_MCP_METHODS.change]: (
      input: ExternalMcpChange,
    ): Effect.Effect<ExternalMcpChanged, InternalFault | ExternalMcpRejected> =>
      registry?.change(input) ?? missing,
  };
});
