import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type {
  IssueResourceRef,
  PrResourceRef,
  ResourceRef,
  ResourceRefKind,
  ResourceRefOf,
} from "@exodus/contracts/protocol/resource-ref";
import { IssueTrackerKind } from "@exodus/contracts/workspace";
import { terminalNumber } from "@exodus/shared/terminalLabels";
import { msg } from "gt-react";
import type { ComponentType } from "react";

import type { MessageResolver } from "~/i18n/messages";
import {
  Bell,
  Bug,
  ChatCircle,
  Clock,
  DeviceMobile,
  Eye,
  File,
  FolderSimple,
  FlowArrow,
  GitBranch,
  GitDiff,
  GitPullRequest,
  Globe,
  type Icon,
  Layout,
  ListChecks,
  Robot,
  TerminalWindow,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";
import {
  clampResourcesWidth,
  type LayoutNode,
  PANEL_SEPARATOR_WIDTH_PX,
  type ContainerKind,
  getActivePaneView,
  resourcePanes,
  type ResourcesSlotLayout,
  type ResourcesWidthKey,
  RESOURCES_DEFAULT_WIDTH_PX,
  RESOURCES_MIN_WIDTH_PX,
  type ViewRef,
} from "./spaceLayout";

export type { ContainerKind } from "./spaceLayout";

export type CapabilityDomain =
  | "relations"
  | "conversation"
  | "interaction"
  | "work"
  | "files"
  | "editing"
  | "git"
  | "environment"
  | "settings";

export function allowsViewContainer(
  view: Pick<ViewRef, "resource">,
  container: ContainerKind,
  registry?: Pick<ViewRegistry, "get">,
): boolean {
  return registry?.get(view.resource.kind)?.containers.includes(container) ?? true;
}

export interface ViewWidthHint {
  readonly preferredPx?: number;
  readonly minPx?: number;
  readonly maxPx?: number;
}

export interface ViewProps<K extends ResourceRefKind = ResourceRefKind> {
  readonly resource: ResourceRefOf<K>;
  readonly tabs?: readonly ViewRef[] | undefined;
  readonly container: ContainerKind;
  readonly visible: boolean;
  readonly onFloat?: () => void;
  readonly compact?: { readonly expand: () => void } | undefined;
}

export interface ViewManifest<K extends ResourceRefKind = ResourceRefKind> {
  readonly kind: K;
  readonly domain: CapabilityDomain;
  readonly title: (ref: ResourceRefOf<K>, translate: MessageResolver) => string;
  readonly icon: Icon;
  readonly containers: readonly ContainerKind[];
  readonly identityKey: (ref: ResourceRefOf<K>) => string;
  readonly persistenceKey: (ref: ResourceRefOf<K>) => string;
  readonly widthHint?: ViewWidthHint;
  readonly compactSize?: { readonly width: number; readonly height: number };
  readonly singleton?: boolean;
  readonly keepAlive?: boolean;
  readonly load: () => Promise<{ readonly default: ComponentType<ViewProps<K>> }>;
  readonly defaultEnabled: boolean;
  readonly disableable: boolean;
}

export type AnyViewManifest = {
  [K in ResourceRefKind]: ViewManifest<K>;
}[ResourceRefKind];

export function defineViewManifest<K extends ResourceRefKind>(
  manifest: ViewManifest<K>,
): ViewManifest<K> {
  return manifest;
}

export interface ViewLoadRecord<K extends ResourceRefKind = ResourceRefKind> {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly component: ComponentType<ViewProps<K>> | null;
  readonly error: unknown;
}

export interface ViewRegistry {
  register<K extends ResourceRefKind>(manifest: ViewManifest<K>): void;
  registerAll(manifests: readonly AnyViewManifest[]): void;
  unregister(kind: ResourceRefKind): void;
  get<K extends ResourceRefKind>(kind: K): ViewManifest<K> | undefined;
  list(): readonly AnyViewManifest[];
  isEnabled(kind: ResourceRefKind): boolean;
  getLoadState<K extends ResourceRefKind>(kind: K): ViewLoadRecord<K>;
  subscribe(listener: () => void): () => void;
  loadView<K extends ResourceRefKind>(kind: K): Promise<ComponentType<ViewProps<K>> | null>;
}

const DEFAULT_LOAD_RECORD: ViewLoadRecord = {
  status: "idle",
  component: null,
  error: null,
};

export function isViewEnabled(
  manifest: Pick<ViewManifest, "disableable" | "defaultEnabled"> | undefined,
  override: boolean | undefined,
): boolean {
  if (!manifest) return false;
  return manifest.disableable ? (override ?? manifest.defaultEnabled) : manifest.defaultEnabled;
}

export function resourcesWidthKey(
  resources: ResourcesSlotLayout,
  registry: Pick<ViewRegistry, "get">,
): ResourcesWidthKey {
  if (resources.root.kind === "split") return "split";
  const kind = getActivePaneView(resources.root)?.resource.kind;
  return kind && registry.get(kind)?.widthHint ? kind : "shared";
}

/** A hint describes this surface, not a minimum to accumulate across successive tabs. */
export function resolvePreferredResourcesWidth(
  resources: ResourcesSlotLayout,
  registry: Pick<ViewRegistry, "get">,
): number {
  const manual = resources.manualWidthsPx?.[resourcesWidthKey(resources, registry)];
  if (manual !== undefined) return manual;
  const widths = resourcePanes(resources).map((pane) => {
    const kind = getActivePaneView(pane)?.resource.kind;
    const hint = kind && registry.get(kind)?.widthHint;
    if (!hint) return RESOURCES_DEFAULT_WIDTH_PX;
    const min = clampResourcesWidth(hint.minPx ?? RESOURCES_MIN_WIDTH_PX, 0);
    const max =
      hint.maxPx !== undefined && Number.isFinite(hint.maxPx)
        ? Math.max(min, hint.maxPx)
        : Infinity;
    return Math.min(
      max,
      Math.max(min, clampResourcesWidth(hint.preferredPx ?? RESOURCES_DEFAULT_WIDTH_PX, 0)),
    );
  });
  return Math.max(...widths);
}

export function createViewRegistry(
  initialManifests?: readonly AnyViewManifest[],
  getAvailabilityOverride?: (kind: ResourceRefKind) => boolean | undefined,
): ViewRegistry {
  const manifests = new Map<ResourceRefKind, AnyViewManifest>();
  const records = new Map<ResourceRefKind, ViewLoadRecord>();
  const inFlight = new Map<ResourceRefKind, Promise<ComponentType<ViewProps> | null>>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const registerManifest = (manifest: AnyViewManifest) => {
    manifests.set(manifest.kind, manifest);
    records.delete(manifest.kind);
    inFlight.delete(manifest.kind);
    notify();
  };

  const register = <K extends ResourceRefKind>(manifest: ViewManifest<K>) => {
    registerManifest(manifest as unknown as AnyViewManifest);
  };

  if (initialManifests) {
    for (const manifest of initialManifests) {
      registerManifest(manifest);
    }
  }

  const isEnabled = (kind: ResourceRefKind) =>
    isViewEnabled(manifests.get(kind), getAvailabilityOverride?.(kind));

  return {
    register,
    registerAll: (items) => {
      for (const item of items) {
        registerManifest(item);
      }
    },
    unregister: (kind) => {
      manifests.delete(kind);
      records.delete(kind);
      inFlight.delete(kind);
      notify();
    },
    get: <K extends ResourceRefKind>(kind: K) => manifests.get(kind) as ViewManifest<K> | undefined,
    list: () => [...manifests.values()],
    isEnabled,
    getLoadState: <K extends ResourceRefKind>(kind: K) =>
      (records.get(kind) ?? DEFAULT_LOAD_RECORD) as ViewLoadRecord<K>,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    loadView: async <K extends ResourceRefKind>(kind: K) => {
      if (!isEnabled(kind)) return null;
      const manifest = manifests.get(kind);
      if (!manifest) {
        return null;
      }
      const existing = records.get(kind);
      if (existing?.status === "ready" && existing.component) {
        return existing.component as unknown as ComponentType<ViewProps<K>>;
      }
      const pending = inFlight.get(kind);
      if (pending) {
        return (await pending) as unknown as ComponentType<ViewProps<K>> | null;
      }
      records.set(kind, { status: "loading", component: null, error: null });
      notify();

      const promise = (
        manifest.load as () => Promise<{ readonly default: ComponentType<ViewProps> }>
      )()
        .then((loaded) => {
          const component = loaded.default;
          records.set(kind, { status: "ready", component, error: null });
          inFlight.delete(kind);
          notify();
          return component;
        })
        .catch((error: unknown) => {
          records.set(kind, { status: "error", component: null, error });
          inFlight.delete(kind);
          notify();
          return null;
        });

      inFlight.set(kind, promise);
      return (await promise) as unknown as ComponentType<ViewProps<K>> | null;
    },
  };
}

export const WORKFLOW_WORKBENCH_RUN_ID = "__workbench__";
export const PROJECT_FILES_ROOT_PATH = "__project_root__";
const PR_BROWSER_REPOSITORY = "__all__";
const ISSUE_BROWSER_SCOPE = "__all__";
const ISSUE_BROWSER_KEY = "all";
const ISSUE_BROWSER_TRACKER = IssueTrackerKind.make("all");

export function isProjectFilesRootPath(path: string): boolean {
  return path.trim() === PROJECT_FILES_ROOT_PATH;
}

export function isPullRequestBrowserResource(ref: PrResourceRef): boolean {
  return ref.repository === PR_BROWSER_REPOSITORY;
}

export function isIssueBrowserResource(ref: IssueResourceRef): boolean {
  return ref.scope === ISSUE_BROWSER_SCOPE;
}

export function makePullRequestBrowserResource(projectId: ProjectId): PrResourceRef {
  return {
    kind: "pr",
    projectId,
    repository: PR_BROWSER_REPOSITORY,
    number: 1,
  };
}

export function makeIssueBrowserResource(projectId: ProjectId): IssueResourceRef {
  return {
    kind: "issue",
    projectId,
    tracker: ISSUE_BROWSER_TRACKER,
    scope: ISSUE_BROWSER_SCOPE,
    key: ISSUE_BROWSER_KEY,
  };
}

export function describeResourceKind(kind: ResourceRefKind): {
  readonly label: string;
  readonly icon: Icon;
} {
  switch (kind) {
    case "conversation":
      return { label: msg("Conversation"), icon: ChatCircle };
    case "contacts":
      return { label: msg("Contacts"), icon: UsersThree };
    case "bot-profile":
      return { label: msg("Bot profile"), icon: Robot };
    case "attention":
      return { label: msg("Pending"), icon: WarningCircle };
    case "activity-feed":
      return { label: msg("Activity feed"), icon: Bell };
    case "background-work":
      return { label: msg("Background work"), icon: ListChecks };
    case "automation":
      return { label: msg("Automation"), icon: Clock };
    case "matter":
      return { label: msg("Matters"), icon: ListChecks };
    case "daily-files":
      return { label: msg("Daily files"), icon: FolderSimple };
    case "file":
      return { label: msg("File"), icon: File };
    case "diff":
      return { label: msg("Diff"), icon: GitDiff };
    case "git":
      return { label: msg("Git"), icon: GitBranch };
    case "terminal":
      return { label: msg("Terminal"), icon: TerminalWindow };
    case "preview":
      return { label: msg("Preview"), icon: Globe };
    case "artifact":
      return { label: msg("Artifact"), icon: Layout };
    case "pr":
      return { label: msg("Pull request"), icon: GitPullRequest };
    case "issue":
      return { label: msg("Issue"), icon: Bug };
    case "workflow":
      return { label: msg("Workflow"), icon: FlowArrow };
    case "device":
      return { label: msg("Device"), icon: DeviceMobile };
    case "observation":
      return { label: msg("Observation"), icon: Eye };
  }
}

export function describeResourceTitle(ref: ResourceRef, translate: MessageResolver): string {
  switch (ref.kind) {
    case "conversation":
      return translate(msg("Conversation {id}", { id: ref.conversationId }));
    case "contacts":
      return translate(msg("Contacts"));
    case "bot-profile":
      return translate(msg("Bot {id}", { id: ref.botId }));
    case "attention":
      return translate(msg("Pending items"));
    case "activity-feed":
      return translate(msg("Activity feed"));
    case "background-work":
      return translate(msg("Background work"));
    case "automation":
      return ref.ruleId
        ? translate(msg("Automation {id}", { id: ref.ruleId }))
        : translate(msg("Automation"));
    case "matter":
      return translate(msg("Matters"));
    case "daily-files":
      return translate(msg("Daily files"));
    case "file":
      return isProjectFilesRootPath(ref.path)
        ? translate(msg("Files"))
        : (ref.path.split("/").at(-1) ?? ref.path);
    case "diff": {
      const { scope } = ref;
      const diff = translate(msg("Diff"));
      switch (scope.kind) {
        case "working_tree":
          return diff;
        case "branch_range":
          return `${diff} · ${scope.baseRef ?? translate(msg("Branch"))}`;
        case "commit":
          return `${diff} · ${scope.commitSha.slice(0, 7)}`;
        case "turn":
          return translate(msg("Turn changes"));
        case "turn_range":
          return `${translate(msg("Conversation"))} · ${diff} ${scope.fromTurnCount}–${scope.toTurnCount}`;
      }
    }
    case "git":
      return translate(msg("Git workbench"));
    case "terminal":
      return translate(
        msg("Terminal {id}", { id: terminalNumber(ref.terminalId) ?? ref.terminalId }),
      );
    case "preview":
      return translate(msg("Preview"));
    case "artifact":
      return translate(msg("Artifact {id}", { id: ref.artifactId }));
    case "pr":
      return isPullRequestBrowserResource(ref)
        ? translate(msg("Pull requests"))
        : `${ref.repository}#${ref.number}`;
    case "issue":
      return isIssueBrowserResource(ref) ? translate(msg("Issues")) : `${ref.scope} ${ref.key}`;
    case "workflow":
      return ref.runId === WORKFLOW_WORKBENCH_RUN_ID
        ? translate(msg("Workflows"))
        : (ref.workflow ?? ref.runId);
    case "device":
      return translate(msg("Device {id}", { id: ref.deviceId }));
    case "observation":
      return translate(msg("Observation {id}", { id: ref.subscriptionId }));
  }
}

export function describeResourceSummary(ref: ResourceRef): string {
  switch (ref.kind) {
    case "file":
      return isProjectFilesRootPath(ref.path) ? "" : ref.path;
    case "diff":
      return ref.scope.kind === "commit"
        ? ref.scope.commitSha.slice(0, 7)
        : ref.scope.kind === "branch_range" && ref.scope.baseRef
          ? ref.scope.baseRef
          : "";
    case "pr":
      return isPullRequestBrowserResource(ref) ? "" : `${ref.repository}#${ref.number}`;
    case "issue":
      return isIssueBrowserResource(ref) ? "" : `${ref.scope} · ${ref.key}`;
    case "terminal":
      return ref.terminalId;
    case "preview":
      return ref.sessionId === "new" ? "" : ref.sessionId;
    case "artifact":
      return ref.artifactId;
    case "workflow":
      return ref.workflow && ref.workflow !== ref.runId ? ref.runId : "";
    case "device":
      return ref.deviceId;
    case "observation":
      return ref.subscriptionId;
    case "automation":
      return ref.ruleId ?? "";
    case "conversation":
      return ref.conversationId;
    case "bot-profile":
      return ref.botId;
    default:
      return "";
  }
}

// Neither side of a horizontal split can take more than 75% of its usable width.
export function minimumDockWidth(node: LayoutNode, registry?: Pick<ViewRegistry, "get">): number {
  if (node.kind === "pane") {
    const view = getActivePaneView(node);
    const hint = view && registry?.get(view.resource.kind)?.widthHint;
    return Math.max(RESOURCES_MIN_WIDTH_PX, hint?.minPx ?? 0);
  }
  const first = minimumDockWidth(node.first, registry);
  const second = minimumDockWidth(node.second, registry);
  return node.orientation === "horizontal"
    ? Math.max(first + second, Math.ceil(Math.max(first, second) / 0.75)) + PANEL_SEPARATOR_WIDTH_PX
    : Math.max(first, second);
}
