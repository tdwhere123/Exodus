import type { ModelSelection, TurnTokenUsage } from "@exodus/contracts/execution";
import type {
  ServerProvider,
  ServerProviderModel,
  ServerProviderSkill,
  ServerProviderSlashCommand,
  ServerProviderSubProvider,
  ServerProviderUpdateRequiredModel,
} from "@exodus/contracts/host";
import type * as Schema from "effect/Schema";

export interface AgentRuntimeSetModelInput {
  readonly modelSelection: ModelSelection;
  readonly persist?: boolean | undefined;
}

export interface AgentRuntimeSetModelResult {
  readonly modelSlug: string;
  readonly thinkingLevel?: string | undefined;
  readonly contextWindow?: number | undefined;
}

export interface AgentRuntimeCatalogInput {
  readonly cwd?: string | undefined;
}

export interface AgentRuntimeCatalogSnapshot {
  readonly provider: ServerProvider;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly subProviders?: ReadonlyArray<ServerProviderSubProvider> | undefined;
  readonly updateRequiredModels?: ReadonlyArray<ServerProviderUpdateRequiredModel> | undefined;
}

export interface AgentRuntimeCompleteTextInput {
  readonly cwd: string;
  readonly prompt: string;
  readonly systemPrompt?: string | undefined;
  readonly modelSelection: ModelSelection;
  readonly jsonSchema?: Schema.Top | undefined;
}

export interface AgentRuntimeCompleteTextResult {
  readonly text: string;
  /** Undefined when usage is unknown; unknown usage is never coerced to 0. */
  readonly tokenUsage?: TurnTokenUsage | undefined;
}
