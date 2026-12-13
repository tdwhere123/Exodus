import type { ServerConfig } from "@exodus/contracts/host";
import * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";

import { BundledApps } from "../../../host/settings/bundledApps.ts";
import {
  layerFromDescriptors,
  wrapLazyAppLayer,
  type BuiltInAppDescriptor,
  type BuiltInAppId,
} from "./BuiltInAppRegistry.ts";

type BundledDescriptor<Id extends BuiltInAppId = BuiltInAppId> = BuiltInAppDescriptor<Id> &
  NonNullable<ServerConfig["bundledApps"]>[number];

export const descriptorDocuments: BundledDescriptor<"documents"> = {
  id: "documents",
  access: ["attachments"],
  idleTtl: Duration.minutes(5),
  description: "Attachment & document text extraction",
  lazyLayer: wrapLazyAppLayer(() =>
    import("../../../content/attachment/DocumentText.ts").then((m) => m.layer),
  ),
};

export const descriptorSpeech: BundledDescriptor<"speech"> = {
  id: "speech",
  access: ["audio", "files", "network"],
  idleTtl: Duration.minutes(5),
  description: "Speech-to-text, cloud transcription, model store, and TTS synthesis",
  lazyLayer: wrapLazyAppLayer(async () => {
    const [layerTts, layerSpeechModelStore, layerSpeechService, layerCloudSpeech] =
      await Promise.all([
        import("../speech/ttsProfiles.ts").then((m) => m.layerTtsWithBotProfiles),
        import("../../../content/media/speech/engine/SpeechModelStore.ts").then((m) => m.layer),
        import("../../../content/media/speech/engine/SpeechService.ts").then((m) => m.layer),
        import("../../../content/media/speech/engine/CloudSpeech.ts").then((m) => m.layer),
      ]);
    const layerSpeech = layerSpeechService.pipe(Layer.provideMerge(layerSpeechModelStore));
    return Layer.mergeAll(layerTts, layerSpeech, layerCloudSpeech);
  }),
};

const descriptorDevice: BundledDescriptor<"device"> = {
  id: "device",
  access: ["devices", "network"],
  idleTtl: Duration.minutes(5),
  description: "Local and SSH device inspection & control",
  lazyLayer: wrapLazyAppLayer(() =>
    import("../../../workspace/device/service/DeviceHostRegistry.ts").then((m) => m.layer),
  ),
};

const descriptorTerminal: BundledDescriptor<"terminal"> = {
  id: "terminal",
  access: ["processes", "files"],
  idleTtl: Duration.minutes(10),
  description: "Interactive PTY terminal sessions",
  lazyLayer: wrapLazyAppLayer(async () => {
    const [makeTerminalLayer, layerPtyAdapter, terminalProviderEnvironment] = await Promise.all([
      import("../../../workspace/terminal/Manager.ts").then((m) => m.layer),
      import("../../../workspace/terminal/NodePtyAdapter.ts").then((m) => m.layer),
      import("../../drivers/providerTerminalEnvironment.ts").then(
        (m) => m.terminalProviderEnvironment,
      ),
    ]);
    return makeTerminalLayer(terminalProviderEnvironment).pipe(Layer.provide(layerPtyAdapter));
  }),
};

const descriptorPreview: BundledDescriptor<"preview"> = {
  id: "preview",
  access: ["browser", "network"],
  idleTtl: Duration.minutes(5),
  description: "Local port discovery, browser preview, automation, and preview tunnel",
  lazyLayer: wrapLazyAppLayer(async () => {
    const [
      layerPortScanner,
      layerManager,
      layerBroker,
      layerPreviewBrowser,
      layerDesktopChannel,
      layerServerBrowserBase,
      layerPreviewTunnel,
    ] = await Promise.all([
      import("../../../workspace/preview/session/PortScanner.ts").then((m) => m.layer),
      import("../../../workspace/preview/session/Manager.ts").then((m) => m.layer),
      import("../../../workspace/preview/session/PreviewAutomationBroker.ts").then((m) => m.layer),
      import("../../../workspace/preview/browser/PreviewBrowser.ts").then((m) => m.layer),
      import("../../../workspace/preview/browser/DesktopBrowserChannel.ts").then((m) => m.layer),
      import("../../../workspace/preview/browser/ServerBrowser.ts").then((m) => m.layer),
      import("../../../transport/http/preview/PreviewTunnel.ts").then((m) => m.layer),
    ]);
    const layerServerBrowser = layerServerBrowserBase.pipe(
      Layer.provideMerge(layerManager),
      Layer.provideMerge(layerBroker),
      Layer.provideMerge(layerDesktopChannel),
      Layer.provideMerge(layerPreviewBrowser),
    );
    return Layer.mergeAll(layerPortScanner, layerPreviewTunnel, layerServerBrowser);
  }),
};

const descriptorWorkspaceFiles: BundledDescriptor<"workspace-files"> = {
  id: "workspace-files",
  access: ["files"],
  idleTtl: Duration.minutes(5),
  description: "Workspace directory indexing, content search, and bounded file I/O",
  lazyLayer: wrapLazyAppLayer(async () => {
    const [layerKnown, layerEntries, layerFs] = await Promise.all([
      import("../../../workspace/files/fs/KnownWorkspaces.ts").then((m) => m.layer),
      import("../../../workspace/files/fs/WorkspaceEntries.ts").then((m) => m.layer),
      import("../../../workspace/files/fs/WorkspaceFileSystem.ts").then((m) => m.layer),
    ]);
    return layerFs.pipe(Layer.provideMerge(layerKnown), Layer.provideMerge(layerEntries));
  }),
};

const descriptorSourceControl: BundledDescriptor<"source-control"> = {
  id: "source-control",
  access: ["files", "network", "processes"],
  idleTtl: Duration.minutes(10),
  description: "Git workflows, pull requests, issues, VCS status broadcasting, and review",
  lazyLayer: wrapLazyAppLayer(async () => {
    const [
      layerBuiltInDrivers,
      layerIssueTrackerRegistry,
      layerProviderRegistryBase,
      layerPullRequestProviderRegistryBase,
      layerPullRequestFilesViewed,
      layerPullRequestReadCache,
      layerPullRequestService,
      layerPullRequestReviewGuides,
      layerPullRequestReviewGuideService,
      layerIssueBindings,
      layerIssueService,
      layerIssueTrackerConnections,
      layerTextGeneration,
      layerGitManagerBase,
      layerGitWorkflowBase,
      vscStatusBroadcaster,
      layerRepositoryServiceBase,
      layerSignInBase,
      layerClonesBase,
      layerReview,
      layerVcsProvisioning,
    ] = await Promise.all([
      import("../../drivers/sourceControlBuiltInDrivers.ts").then((m) => m.layer),
      import("../../drivers/IssueTrackerRegistry.ts").then((m) => m.layer),
      import("../../../workspace/source-control/forge/SourceControlProviderRegistry.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/pull-request/core/PullRequestProviderRegistry.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/pull-request/review/PullRequestFilesViewed.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/pull-request/core/PullRequestReadCache.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/pull-request/core/PullRequestService.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/pull-request/review/PullRequestReviewGuides.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/pull-request/review/PullRequestReviewGuideService.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/issue/IssueTrackerBindings.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/issue/IssueService.ts").then((m) => m.layer),
      import("../../../workspace/source-control/issue/IssueTrackerConnections.ts").then(
        (m) => m.layer,
      ),
      import("../../../execution/provider/text-generation/TextGeneration.ts").then((m) => m.layer),
      import("../../../workspace/source-control/git/workflows/GitManager.ts").then((m) => m.layer),
      import("../../../workspace/source-control/git/workflows/GitWorkflowService.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/git/status/VcsStatusBroadcaster.ts"),
      import("../../../workspace/source-control/forge/SourceControlRepositoryService.ts").then(
        (m) => m.layer,
      ),
      import("../../../workspace/source-control/forge/SourceControlSignIn.ts").then((m) => m.layer),
      import("../../../workspace/project/clone/ProjectCloneTracker.ts").then((m) => m.layer),
      import("../../../workspace/source-control/review/ReviewService.ts").then((m) => m.layer),
      import("../../../workspace/source-control/git/worktrees/VcsProvisioningService.ts").then(
        (m) => m.layer,
      ),
    ]);

    const layerProviderRegistry = layerProviderRegistryBase.pipe(
      Layer.provideMerge(layerBuiltInDrivers),
    );
    const layerPullRequestProviderRegistry = layerPullRequestProviderRegistryBase.pipe(
      Layer.provide(layerBuiltInDrivers),
    );
    const layerPullRequests = layerPullRequestService.pipe(
      Layer.provide(layerPullRequestProviderRegistry),
      Layer.provide(layerPullRequestFilesViewed),
      Layer.provide(layerPullRequestReadCache),
      Layer.provideMerge(layerProviderRegistry),
    );
    const layerIssues = Layer.merge(layerIssueService, layerIssueTrackerConnections).pipe(
      Layer.provide(layerIssueBindings),
      Layer.provide(layerIssueTrackerRegistry),
      Layer.provideMerge(layerProviderRegistry),
    );
    const layerTextGen = layerTextGeneration.pipe(Layer.provide(layerProviderRegistry));
    const layerGitManager = layerGitManagerBase.pipe(
      Layer.provideMerge(layerPullRequests),
      Layer.provideMerge(layerProviderRegistry),
      Layer.provideMerge(layerTextGen),
    );
    const layerGitWorkflow = layerGitWorkflowBase.pipe(Layer.provideMerge(layerGitManager));
    const layerStatusBroadcaster = vscStatusBroadcaster.layer.pipe(
      Layer.provideMerge(layerGitWorkflow),
      Layer.provide(vscStatusBroadcaster.layerAutoPullPolicy),
    );
    const layerRepositoryService = layerRepositoryServiceBase.pipe(
      Layer.provideMerge(layerProviderRegistry),
    );
    const layerSignIn = layerSignInBase.pipe(Layer.provideMerge(layerProviderRegistry));
    const layerClones = layerClonesBase.pipe(Layer.provideMerge(layerRepositoryService));
    const layerReviewGuides = layerPullRequestReviewGuideService.pipe(
      Layer.provide(layerPullRequestReviewGuides),
      Layer.provideMerge(layerPullRequests),
    );

    return Layer.mergeAll(
      layerIssues,
      layerStatusBroadcaster,
      layerSignIn,
      layerClones,
      layerReview,
      layerVcsProvisioning,
      layerReviewGuides,
    );
  }),
};

export const descriptorWorkflow: BundledDescriptor<"workflow"> = {
  id: "workflow",
  access: ["triggers"],
  idleTtl: Duration.minutes(10),
  description: "Durable workflows, triggers, and definition loading",
  lazyLayer: wrapLazyAppLayer(async () => {
    const [layerWorkflowRuntime, layerWorkflowMilestoneFacts] = await Promise.all([
      import("../../../workflow/run/WorkflowRuntime.ts").then((m) => m.layer),
      import("../../../observation/fact-sink/workflowMilestoneFacts.ts").then((m) => m.layer),
    ]);
    return layerWorkflowRuntime.pipe(Layer.provide(layerWorkflowMilestoneFacts));
  }),
};

export const builtInAppDescriptors: ReadonlyArray<BundledDescriptor> = [
  descriptorDocuments,
  descriptorSpeech,
  descriptorDevice,
  descriptorTerminal,
  descriptorPreview,
  descriptorWorkspaceFiles,
  descriptorSourceControl,
  descriptorWorkflow,
];

export const layerBuiltInAppRegistry = Layer.merge(
  layerFromDescriptors(builtInAppDescriptors),
  Layer.succeed(
    BundledApps,
    builtInAppDescriptors.map(({ id, description, access }) => ({ id, description, access })),
  ),
);
