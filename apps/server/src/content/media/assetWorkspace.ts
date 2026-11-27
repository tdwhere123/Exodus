import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import type { ThreadId, TurnItemId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";

export class AssetTurnItems extends Context.Service<
  AssetTurnItems,
  {
    readonly getTurnItem: (input: { readonly threadId: ThreadId; readonly itemId: TurnItemId }) =>
      Effect.Effect<OrchestrationV2TurnItem | null, Error>;
  }
>()("@exodus/server/content/media/assetWorkspace/AssetTurnItems") {}

export class AssetFavicon extends Context.Service<
  AssetFavicon,
  {
    readonly invalidate: (cwd: string) => Effect.Effect<void>;
    readonly resolvePath: (cwd: string, faviconPath?: string) => Effect.Effect<string | null, Error>;
  }
>()("@exodus/server/content/media/assetWorkspace/AssetFavicon") {}

export class AssetWorkspace extends Context.Service<
  AssetWorkspace,
  {
    readonly normalizeWorkspaceRoot: (cwd: string) => Effect.Effect<string, Error>;
    readonly resolveRelativePathWithinRoot: (input: { readonly workspaceRoot: string; readonly relativePath: string }) =>
      Effect.Effect<{ readonly absolutePath: string; readonly relativePath: string }, Error & { readonly _tag: "WorkspacePathOutsideRootError" }>;
    readonly optionOnNotFound: <A, R>(effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
      Effect.Effect<Option.Option<A>, PlatformError.PlatformError, R>;
  }
>()("@exodus/server/content/media/assetWorkspace") {}
