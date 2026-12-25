import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import type { ResourceRefKind, ResourceRefOf } from "@exodus/contracts/protocol/resource-ref";
import { msg } from "gt-react";
import type { ComponentType } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { defaultSpaceStore, type SpaceStore } from "./spaceStore";
import {
  defineViewManifest,
  RESOURCE_VIEW_METADATA,
  type AnyViewManifest,
  type ViewManifest,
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

function defineExodusManifest<K extends ResourceRefKind>(
  spec: Omit<
    ViewManifest<K>,
    | "icon"
    | "kindLabel"
    | "category"
    | "categoryOrder"
    | "requiresProject"
    | "workbenchToggleOrder"
    | "describeSubtitle"
    | "describeSummary"
    | "createDefaultResource"
    | "tabGroupingPolicy"
    | "splitAction"
    | "confirmClose"
    | "title"
    | "identityKey"
    | "persistenceKey"
  > & {
    readonly title?: (ref: ResourceRefOf<K>, translate: MessageResolver) => string;
  },
): ViewManifest<K> {
  const metadata = RESOURCE_VIEW_METADATA[spec.kind];
  const manifest: ViewManifest<K> = {
    ...spec,
    icon: metadata.icon,
    kindLabel: metadata.kindLabel,
    ...(metadata.category !== undefined ? { category: metadata.category } : {}),
    ...(metadata.categoryOrder !== undefined ? { categoryOrder: metadata.categoryOrder } : {}),
    ...(metadata.requiresProject !== undefined
      ? { requiresProject: metadata.requiresProject }
      : {}),
    ...(metadata.workbenchToggleOrder !== undefined
      ? { workbenchToggleOrder: metadata.workbenchToggleOrder }
      : {}),
    ...(metadata.describeSubtitle !== undefined
      ? { describeSubtitle: metadata.describeSubtitle }
      : {}),
    ...(metadata.describeSummary !== undefined
      ? { describeSummary: metadata.describeSummary }
      : {}),
    ...(metadata.createDefaultResource !== undefined
      ? { createDefaultResource: metadata.createDefaultResource }
      : {}),
    ...(metadata.tabGroupingPolicy !== undefined
      ? { tabGroupingPolicy: metadata.tabGroupingPolicy }
      : {}),
    ...(metadata.splitAction !== undefined ? { splitAction: metadata.splitAction } : {}),
    ...(metadata.confirmClose !== undefined ? { confirmClose: metadata.confirmClose } : {}),
    title: spec.title ?? metadata.describeTitle,
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
  };
  return defineViewManifest<K>(manifest);
}

export const EXODUS_VIEW_MANIFESTS: readonly AnyViewManifest[] = [
  defineExodusManifest<"contacts">({
    kind: "contacts",
    domain: "relations",
    containers: ["navigation"],
    singleton: true,
    defaultEnabled: true,
    disableable: false,
    load: () => loadRegisteredShellView("contacts"),
  }),
  defineExodusManifest<"bot-profile">({
    kind: "bot-profile",
    domain: "relations",
    containers: ["resources", "activity"],
    singleton: false,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/relations/companion/BotCompanionView"),
  }),
  defineExodusManifest<"conversation">({
    kind: "conversation",
    domain: "conversation",
    title: (_, translate) => translate(msg("Conversation")),
    containers: ["activity", "resources"],
    keepAlive: true,
    defaultEnabled: true,
    disableable: false,
    load: () => loadRegisteredShellView("conversation"),
  }),
  defineExodusManifest<"attention">({
    kind: "attention",
    domain: "work",
    title: (_, translate) => translate(msg("Attention")),
    containers: ["resources", "activity", "focus"],
    singleton: true,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/attention/AttentionResourceView"),
  }),
  defineExodusManifest<"activity-feed">({
    kind: "activity-feed",
    compactSize: { width: 328, height: 250 },
    domain: "work",
    title: (_, translate) => translate(msg("Activity")),
    containers: ["resources", "activity", "focus"],
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/activity/ActivityFeedResourceView"),
  }),
  defineExodusManifest<"background-work">({
    kind: "background-work",
    compactSize: { width: 328, height: 250 },
    domain: "work",
    title: (_, translate) => translate(msg("Background Work")),
    containers: ["resources", "activity", "focus"],
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/background/BackgroundWorkResourceView"),
  }),
  defineExodusManifest<"automation">({
    kind: "automation",
    domain: "work",
    title: (_, translate) => translate(msg("Automations")),
    containers: ["resources", "activity", "focus"],
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/automation/connected/AutomationResourceView"),
  }),
  defineExodusManifest<"matter">({
    kind: "matter",
    domain: "work",
    containers: ["resources", "focus"],
    widthHint: { preferredPx: 520, minPx: 320 },
    singleton: false,
    keepAlive: true,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/work/matter/MatterResourceView"),
  }),
  defineExodusManifest<"daily-files">({
    kind: "daily-files",
    domain: "files",
    containers: ["resources", "activity", "focus"],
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
  defineExodusManifest<"file">({
    kind: "file",
    domain: "files",
    containers: ["resources", "activity", "focus"],
    widthHint: { preferredPx: 620, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/files/explorer/FilesResourceView"),
  }),
  defineExodusManifest<"diff">({
    kind: "diff",
    domain: "git",
    containers: ["resources", "focus"],
    widthHint: { preferredPx: 640, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/git/connected/DiffResourceView"),
  }),
  defineExodusManifest<"git">({
    kind: "git",
    domain: "git",
    title: (_, translate) => translate(msg("Git")),
    containers: ["resources", "focus"],
    keepAlive: true,
    widthHint: { preferredPx: 640, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/git/connected/GitWorkbenchView"),
  }),
  defineExodusManifest<"terminal">({
    kind: "terminal",
    domain: "environment",
    containers: ["resources", "focus"],
    keepAlive: true,
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/terminal/TerminalResourceView"),
  }),
  defineExodusManifest<"preview">({
    kind: "preview",
    domain: "environment",
    containers: ["resources", "focus"],
    widthHint: { preferredPx: 640, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/preview/PreviewResourceView"),
  }),
  defineExodusManifest<"pr">({
    kind: "pr",
    domain: "environment",
    containers: ["resources", "activity", "focus"],
    widthHint: { preferredPx: 640, minPx: 520 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/secondary/PullRequestResourceView"),
  }),
  defineExodusManifest<"issue">({
    kind: "issue",
    domain: "environment",
    containers: ["resources", "activity", "focus"],
    widthHint: { preferredPx: 580, minPx: 480 },
    defaultEnabled: true,
    disableable: true,
    load: () => import("~/domains/environment/secondary/IssueResourceView"),
  }),
  defineExodusManifest<"workflow">({
    kind: "workflow",
    domain: "environment",
    containers: ["resources", "activity", "focus"],
    widthHint: { preferredPx: 620, minPx: 500 },
    defaultEnabled: false,
    disableable: true,
    load: () => import("~/domains/environment/secondary/WorkflowResourceView"),
  }),
  defineExodusManifest<"device">({
    kind: "device",
    domain: "environment",
    containers: ["resources"],
    defaultEnabled: false,
    disableable: true,
    widthHint: { preferredPx: 460, minPx: 320 },
    load: () => import("~/domains/environment/secondary/DeviceResourceView"),
  }),
  defineExodusManifest<"artifact">({
    kind: "artifact",
    domain: "files",
    containers: ["resources"],
    widthHint: { preferredPx: 480, minPx: 320 },
    defaultEnabled: true,
    disableable: true,
    load: () =>
      import("~/domains/files/explorer/FilesResourceView").then((module) => ({
        default: module.ArtifactResourceView,
      })) as Promise<{ readonly default: ComponentType<ViewProps<"artifact">> }>,
  }),
  defineExodusManifest<"observation">({
    kind: "observation",
    domain: "environment",
    containers: ["resources"],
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
