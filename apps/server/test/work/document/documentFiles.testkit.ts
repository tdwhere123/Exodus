import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  ExternalLauncher,
  type LaunchEditorInput,
} from "../../../src/platform/process/externalLauncher.ts";
import * as KnownWorkspaces from "../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
export const documentFiles = (launches: LaunchEditorInput[] = [], projectRoot?: string) =>
  WorkspaceFileSystem.layer.pipe(
    Layer.provide(
      Layer.succeed(KnownWorkspaces.KnownWorkspaces, {
        contains: (path) => Effect.succeed(path === projectRoot),
        assertContains: (cwd) =>
          cwd === projectRoot
            ? Effect.void
            : Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd })),
      }),
    ),
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
    Layer.provideMerge(
      Layer.mock(ExternalLauncher)({
        launchEditor: (input) =>
          Effect.sync(() => {
            launches.push(input);
          }),
      }),
    ),
  );
