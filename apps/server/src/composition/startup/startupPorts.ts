import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { HtmlPreviewBrowser } from "../../content/artifact/HtmlRender.ts";
import { probeHtmlBrowser } from "../../content/artifact/headlessChrome.ts";
import { HtmlProjectFiles } from "../../content/artifact/projectFiles.ts";
import {
  AssetFavicon,
  AssetTurnItems,
  AssetWorkspace,
} from "../../content/media/assetWorkspace.ts";
import { SpeechTextGeneration } from "../../content/media/speech/lexicon/postProcessing.ts";
import { ProjectionStoreV2 } from "../../execution/projection/ProjectionStore.ts";
import * as ProviderRegistry from "../../execution/provider/registry/ProviderRegistry.ts";
import * as TextGeneration from "../../execution/provider/text-generation/TextGeneration.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { resolveRootCliCommand } from "../../platform/lifecycle/invocation.ts";
import * as WorkspacePaths from "../../workspace/files/fs/WorkspacePaths.ts";
import * as PreviewBrowser from "../../workspace/preview/browser/PreviewBrowser.ts";
import * as PreviewBrowserHost from "../../workspace/preview/browser/PreviewBrowserHost.ts";
import * as ManagedProjectFolders from "../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectFaviconResolver from "../../workspace/project/store/ProjectFaviconResolver.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import { WorkspaceTextGeneration } from "../../workspace/source-control/forge/workspaceTextGeneration.ts";

export const layerWorkspaceTextGeneration = Layer.effect(
  WorkspaceTextGeneration,
  Effect.gen(function* () {
    const text = yield* TextGeneration.TextGeneration;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    return {
      getProviders: providers.getProviders,
      generateCommitMessage: text.generateCommitMessage,
      generatePrContent: text.generatePrContent,
      generateReviewGuide: text.generateReviewGuide,
    };
  }),
);

export const layerSpeechTextGeneration = Layer.effect(
  SpeechTextGeneration,
  Effect.gen(function* () {
    const text = yield* TextGeneration.TextGeneration;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    return {
      getProviders: providers.getProviders,
      generateTranscriptionPostProcessing: text.generateTranscriptionPostProcessing,
    };
  }),
);

export const layerAssetTurnItems = Layer.effect(
  AssetTurnItems,
  ProjectionStoreV2.pipe(Effect.map(({ getTurnItem }) => ({ getTurnItem }))),
);

export const layerAssetFavicon = Layer.effect(
  AssetFavicon,
  ProjectFaviconResolver.ProjectFaviconResolver,
);

export const layerAssetWorkspace = Layer.effect(
  AssetWorkspace,
  Effect.gen(function* () {
    const paths = yield* WorkspacePaths.WorkspacePaths;
    return {
      normalizeWorkspaceRoot: paths.normalizeWorkspaceRoot,
      resolveRelativePathWithinRoot: paths.resolveRelativePathWithinRoot,
    };
  }),
);

/** Bind workspace discovery to the existing isolated HTML renderer at the composition boundary. */
export const layerPreviewBrowser = Layer.effect(
  PreviewBrowser.PreviewBrowser,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const noSandbox = PreviewBrowserHost.sandboxDisabled(yield* HostProcess.Environment);
    const services = yield* Effect.context<Effect.Services<ReturnType<typeof probeHtmlBrowser>>>();
    return yield* PreviewBrowser.makePreviewBrowser({
      baseDir: config.baseDir,
      probe: (executable) =>
        probeHtmlBrowser({ executable, noSandbox }).pipe(
          Effect.provideContext(services),
          Effect.map(
            Option.match({ onNone: () => false, onSome: PreviewBrowser.supportsBrowserProduct }),
          ),
          Effect.orElseSucceed(() => false),
        ),
    });
  }),
);

export const layerHtmlPreviewBrowser = Layer.effect(
  HtmlPreviewBrowser,
  Effect.gen(function* () {
    const browser = yield* PreviewBrowser.PreviewBrowser;
    const config = yield* ServerConfig.ServerConfig;
    // Keep Chrome sandboxed unless explicitly disabled; sudo resets environment variables.
    const noSandbox = PreviewBrowserHost.sandboxDisabled(yield* HostProcess.Environment);
    const setupCommand = yield* resolveRootCliCommand(PreviewBrowserHost.SETUP_SUBCOMMAND, [
      "--base-dir",
      config.baseDir,
    ]);
    const services =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof PreviewBrowserHost.diagnoseLaunchFailure>>
      >();
    const diagnoseLaunchFailure = Effect.fn("HtmlPreviewBrowser.diagnoseLaunchFailure")(
      (input: { readonly executable: string; readonly output: string }) =>
        PreviewBrowserHost.diagnoseLaunchFailure({ ...input, setupCommand }).pipe(
          Effect.provideContext(services),
        ),
    );
    return {
      installed: browser.installed,
      executable: browser.installed.pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new PreviewBrowser.PreviewBrowserUnavailableError()),
            onSome: Effect.succeed,
          }),
        ),
      ),
      noSandbox,
      diagnoseLaunchFailure,
    };
  }),
);

export const layerHtmlProjectFiles = Layer.effect(
  HtmlProjectFiles,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const probedScratch = yield* folders.scratchRoot;
    return {
      scratchRoot: Option.getOrElse(probedScratch, () =>
        ManagedProjectFolders.scratchFolderRoot(config.baseDir, path),
      ),
      getProject: projects.get,
    };
  }),
);
