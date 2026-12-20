import { ProviderInteractionMode, RuntimeMode } from "@exodus/contracts/execution";
import * as Schema from "effect/Schema";

/** The folders of a multi-folder thread besides `cwd`. Single-folder threads omit it. */
const ProviderAdapterV2RuntimeWorkspace = Schema.Struct({
  folders: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      path: Schema.String,
      isGitRepository: Schema.Boolean,
    }),
  ),
  /** Folder paths outside `cwd`. Runtimes grant them as writable roots where supported. */
  extraRoots: Schema.Array(Schema.String),
});

export const ProviderRuntimePolicy = Schema.Struct({
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  cwd: Schema.NullOr(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  /**
   * The administrator's ceiling, when a managed policy sets one. `runtimeMode` is already under
   * it; runtimes use it to refuse native mode choices made beside Exodus's own.
   */
  maxRuntimeMode: Schema.optional(RuntimeMode),
  workspace: Schema.optional(ProviderAdapterV2RuntimeWorkspace),
});
export type ProviderRuntimePolicy = typeof ProviderRuntimePolicy.Type;
