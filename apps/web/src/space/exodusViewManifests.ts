import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { msg } from "gt-react";
import type { ComponentType } from "react";

import {
  Bell,
  Bug,
  ChatCircle,
  Clock,
  DeviceMobile,
  File,
  FolderSimple,
  Eye,
  FlowArrow,
  GitBranch,
  GitDiff,
  GitPullRequest,
  Globe,
  Layout,
  ListChecks,
  Robot,
  TerminalWindow,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";
import { defaultSpaceStore, type SpaceStore } from "./spaceStore";
import {
  defineViewManifest,
  describeResourceTitle,
  type AnyViewManifest,
  type ViewProps,
} from "./viewRegistry";

export interface SpaceShellViewLoaders {
  readonly contacts: () => Promise<{ readonly default: ComponentType<ViewProps<"contacts">> }>;
  readonly conversation: () => Promise<{
    readonly default: ComponentType<ViewProps<"conversation">>;
  }>;
}

let registeredShellViewLoaders: SpaceShellViewLoaders | null = null;

export function registerShellViewLoaders(loaders: SpaceShellViewLoaders): void {
  registeredShellViewLoaders = loaders;
}

function loadRegisteredShellView<Kind extends keyof SpaceShellViewLoaders>(
  kind: Kind,
): ReturnType<SpaceShellViewLoaders[Kind]> {
  if (!registeredShellViewLoaders) {
    return Promise.reject(
      new Error(`Shell view loader "${kind}" was requested before shell views were registered.`),
    ) as ReturnType<SpaceShellViewLoaders[Kind]>;
  }
  return registeredShellViewLoaders[kind]() as ReturnType<SpaceShellViewLoaders[Kind]>;
}

export const EXODUS_VIEW_MANIFESTS: readonly AnyViewManifest[] = [
  defineViewManifest<"contacts">({
    kind: "contacts",
    domain: "relations",
    title: (_, translate) => translate(msg("Contacts")),
    icon: UsersThree,
    containers: ["navigation"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    singleton: true,
    defaultEnabled: true,
    disableable: false,
    load: () => loadRegisteredShellView("contacts"),
  }),
  defineViewManifest({
    kind: "bot-profile",
    domain: "relations",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: Robot,
    containers: ["resources", "activity"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    singleton: false,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/relations/companion/BotCompanionView"),
  }),
  defineViewManifest<"conversation">({
    kind: "conversation",
    domain: "conversation",
    title: (_, translate) => translate(msg("Conversation")),
    icon: ChatCircle,
    containers: ["activity", "resources"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    keepAlive: true,
    defaultEnabled: true,
    disableable: false,
    load: () => loadRegisteredShellView("conversation"),
  }),
  defineViewManifest({
    kind: "attention",
    domain: "work",
    title: (_, translate) => translate(msg("Attention")),
    icon: WarningCircle,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    singleton: true,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/attention/AttentionResourceView"),
  }),
  defineViewManifest({
    kind: "activity-feed",
    compactSize: { width: 328, height: 250 },
    domain: "work",
    title: (_, translate) => translate(msg("Activity")),
    icon: Bell,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/activity/ActivityFeedResourceView"),
  }),
  defineViewManifest({
    kind: "background-work",
    compactSize: { width: 328, height: 250 },
    domain: "work",
    title: (_, translate) => translate(msg("Background Work")),
    icon: ListChecks,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/background/BackgroundWorkResourceView"),
  }),
  defineViewManifest({
    kind: "automation",
    domain: "work",
    title: (_, translate) => translate(msg("Automations")),
    icon: Clock,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/automation/connected/AutomationResourceView"),
  }),
  defineViewManifest<"matter">({
    kind: "matter",
    domain: "work",
    title: (_, translate) => translate(msg("Matters")),
    icon: ListChecks,
    containers: ["resources", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 520, minPx: 320 },
    singleton: false,
    keepAlive: true,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/matter/MatterResourceView"),
  }),
  defineViewManifest<"daily-files">({
    kind: "daily-files",
    domain: "files",
    title: (_, translate) => translate(msg("Daily files")),
    icon: FolderSimple,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 640, minPx: 320 },
    singleton: false,
    keepAlive: true,
    defaultEnabled: true,
    disableable: true,
    load: async () => {
      const { DailyFilesView } = await import("~/domains/files/explorer/FilesResourceView");
      return { default: DailyFilesView };
    },
  }),
  defineViewManifest({
    kind: "file",
    domain: "files",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: File,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 620, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/files/explorer/FilesResourceView"),
  }),
  defineViewManifest({
    kind: "diff",
    domain: "git",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: GitDiff,
    containers: ["resources", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 640, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/git/connected/DiffResourceView"),
  }),
  defineViewManifest({
    kind: "git",
    domain: "git",
    title: (_, translate) => translate(msg("Git")),
    icon: GitBranch,
    containers: ["resources", "focus"],
    keepAlive: true,
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 640, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/git/connected/GitWorkbenchView"),
  }),
  defineViewManifest({
    kind: "terminal",
    domain: "environment",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: TerminalWindow,
    containers: ["resources", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    keepAlive: true,
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/terminal/TerminalResourceView"),
  }),
  defineViewManifest({
    kind: "preview",
    domain: "environment",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: Globe,
    containers: ["resources", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 640, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/preview/PreviewResourceView"),
  }),
  defineViewManifest({
    kind: "pr",
    domain: "environment",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: GitPullRequest,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 640, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/secondary/PullRequestResourceView"),
  }),
  defineViewManifest({
    kind: "issue",
    domain: "environment",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: Bug,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 580, minPx: 480 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/secondary/IssueResourceView"),
  }),
  defineViewManifest({
    kind: "workflow",
    domain: "environment",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: FlowArrow,
    containers: ["resources", "activity", "focus"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 620, minPx: 500 },
    defaultEnabled: false,
    disableable: true,
    load: () => import("~/domains/environment/secondary/WorkflowResourceView"),
  }),
  defineViewManifest({
    kind: "device",
    domain: "environment",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: DeviceMobile,
    containers: ["resources"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    defaultEnabled: false,
    disableable: true,
    widthHint: { preferredPx: 460, minPx: 320 },
    load: () => import("~/domains/environment/secondary/DeviceResourceView"),
  }),
  defineViewManifest<"artifact">({
    kind: "artifact",
    domain: "files",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: Layout,
    containers: ["resources"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 480, minPx: 320 },
    defaultEnabled: true,
    disableable: true,
    load: () =>
      import("~/domains/files/explorer/FilesResourceView").then((module) => ({
        default: module.ArtifactResourceView,
      })) as Promise<{ readonly default: ComponentType<ViewProps<"artifact">> }>,
  }),
  defineViewManifest<"observation">({
    kind: "observation",
    domain: "environment",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: Eye,
    containers: ["resources"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    widthHint: { preferredPx: 480, minPx: 320 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/observation/ObservationResourceView"),
  }),
];

export function registerExodusViewManifests(store: SpaceStore = defaultSpaceStore): void {
  const missing = EXODUS_VIEW_MANIFESTS.filter(
    (manifest) => store.registry.get(manifest.kind) === undefined,
  );
  if (missing.length > 0) {
    store.registry.registerAll(missing);
  }
}

registerExodusViewManifests(defaultSpaceStore);
