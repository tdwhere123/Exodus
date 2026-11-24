import type { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import type { BindingId } from "@t3tools/contracts/exodus";
import type * as Effect from "effect/Effect";

/**
 * Sent by MCP clients that cannot defer tools themselves. The T3 MCP server then
 * lists only a core set plus `tool_search`, which lists the rest on demand.
 */
export const MCP_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";

export interface ExecutionRunIdentity {
  readonly runId: RunId;
  readonly bindingId: BindingId;
  readonly bindingGeneration: number;
}

export const EXECUTION_BARRIER_PATH = "/mcp/execution-permit";
export const EXECUTION_BOOTSTRAP_PATH = "/mcp/execution-permit/bootstrap";
export const EXECUTION_CONTEXT_PATH = "/mcp/execution-context";
export const EXECUTION_CONTEXT_ACK_PATH = "/mcp/execution-context/ack";
export const EXECUTION_PERMIT_PHASE_HEADER = "t3-execution-phase";
export const EXECUTION_ASSEMBLIES_HEADER = "t3-execution-assemblies";

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  readonly execution?: ExecutionRunIdentity & {
    readonly barrierEndpoint: string;
    readonly barrierToken: string;
    readonly armContext?: (
      stablePrefix: string,
      assemblyId: string,
    ) => Effect.Effect<string | undefined>;
    readonly finishContext?: (deliveryId: string) => Effect.Effect<void>;
    readonly registerSteerContext?: (
      deliveryId: string,
      assemblyId: string,
    ) => Effect.Effect<boolean>;
    readonly finishSteerContext?: (deliveryId: string, assemblyId: string) => Effect.Effect<void>;
  };
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
