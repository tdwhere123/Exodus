import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type {
  IssueResourceRef,
  PrResourceRef,
  ResourceRef,
  ResourceRefKind,
  ResourceRefOf,
} from "@exodus/contracts/protocol/resource-ref";
import { DEFAULT_TERMINAL_ID, IssueTrackerKind } from "@exodus/contracts/workspace";
import { terminalNumber } from "@exodus/shared/terminalLabels";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import {
  Bell,
  Bug,
  ChatCircle,
  Clock,
  DeviceMobile,
  Eye,
  File,
  Files,
  FlowArrow,
  FolderSimple,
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
  type Icon,
} from "~/ui/icons";

export const WORKFLOW_WORKBENCH_RUN_ID = "__workbench__";
export const PROJECT_FILES_ROOT_PATH = "__project_root__";
export const FILE_GROUP_TAB_ID = "group:files";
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

export type ViewAddMenuCategory = "personal" | "project" | "run" | "follow-up";

export interface ViewDefaultResourceContext {
  readonly projectId: ProjectId | null;
  readonly recent: readonly ResourceRef[];
  readonly live: readonly ResourceRef[];
}

export interface ViewSubtitleContext {
  readonly projectTitles: ReadonlyMap<string, string>;
}

export interface ViewCloseConfirmContext {
  readonly confirmTerminalClose: boolean;
  readonly isTerminalActive?: ((terminalId: string) => boolean) | undefined;
}

export interface ViewTabGroupingPolicy {
  readonly kind: "fold";
  readonly groupId: string;
  readonly minCount: number;
  readonly icon: Icon;
  readonly title: (count: number, translate: MessageResolver) => string;
}

export interface ResourceViewMetadata<K extends ResourceRefKind = ResourceRefKind> {
  readonly kindLabel: string;
  readonly icon: Icon;
  readonly category?: ViewAddMenuCategory;
  readonly categoryOrder?: number;
  readonly requiresProject?: boolean;
  readonly workbenchToggleOrder?: number;
  readonly describeTitle: (ref: ResourceRefOf<K>, translate: MessageResolver) => string;
  readonly describeSubtitle?: (
    ref: ResourceRefOf<K>,
    context: ViewSubtitleContext,
  ) => string | undefined;
  readonly describeSummary?: (ref: ResourceRefOf<K>) => string;
  readonly createDefaultResource?: (
    context: ViewDefaultResourceContext,
  ) => ResourceRefOf<K> | undefined;
  readonly tabGroupingPolicy?: ViewTabGroupingPolicy;
  readonly splitAction?: "spawn-terminal";
  readonly confirmClose?: (ref: ResourceRefOf<K>, context: ViewCloseConfirmContext) => boolean;
}

export type ResourceViewMetadataMap = {
  readonly [K in ResourceRefKind]: ResourceViewMetadata<K>;
};

const FILE_TAB_GROUPING_POLICY: ViewTabGroupingPolicy = {
  kind: "fold",
  groupId: FILE_GROUP_TAB_ID,
  minCount: 2,
  icon: Files,
  title: (count, translate) => translate(msg("Files · {count}", { count })),
};

export const RESOURCE_VIEW_METADATA: ResourceViewMetadataMap = {
  contacts: {
    kindLabel: msg("Contacts"),
    icon: UsersThree,
    describeTitle: (_, translate) => translate(msg("Contacts")),
  },
  "bot-profile": {
    kindLabel: msg("Bot profile"),
    icon: Robot,
    describeTitle: (ref, translate) => translate(msg("Bot {id}", { id: ref.botId })),
    describeSummary: (ref) => ref.botId,
  },
  conversation: {
    kindLabel: msg("Conversation"),
    icon: ChatCircle,
    describeTitle: (ref, translate) =>
      translate(msg("Conversation {id}", { id: ref.conversationId })),
    describeSummary: (ref) => ref.conversationId,
  },
  attention: {
    kindLabel: msg("Pending"),
    icon: WarningCircle,
    category: "follow-up",
    categoryOrder: 0,
    describeTitle: (_, translate) => translate(msg("Pending items")),
    createDefaultResource: () => ({ kind: "attention" }),
  },
  "activity-feed": {
    kindLabel: msg("Activity feed"),
    icon: Bell,
    category: "follow-up",
    categoryOrder: 1,
    describeTitle: (_, translate) => translate(msg("Activity feed")),
    createDefaultResource: () => ({ kind: "activity-feed", filter: {} }),
  },
  "background-work": {
    kindLabel: msg("Background work"),
    icon: ListChecks,
    category: "follow-up",
    categoryOrder: 2,
    describeTitle: (_, translate) => translate(msg("Background work")),
    createDefaultResource: () => ({ kind: "background-work", filter: {} }),
  },
  automation: {
    kindLabel: msg("Automation"),
    icon: Clock,
    category: "follow-up",
    categoryOrder: 3,
    describeTitle: (ref, translate) =>
      ref.ruleId
        ? translate(msg("Automation {id}", { id: ref.ruleId }))
        : translate(msg("Automation")),
    describeSubtitle: (ref) => ref.ruleId,
    describeSummary: (ref) => ref.ruleId ?? "",
    createDefaultResource: () => ({ kind: "automation" }),
  },
  "daily-files": {
    kindLabel: msg("Daily files"),
    icon: FolderSimple,
    category: "personal",
    categoryOrder: 0,
    describeTitle: (_, translate) => translate(msg("Daily files")),
    createDefaultResource: () => ({ kind: "daily-files" }),
  },
  matter: {
    kindLabel: msg("Matters"),
    icon: ListChecks,
    category: "personal",
    categoryOrder: 1,
    describeTitle: (_, translate) => translate(msg("Matters")),
    createDefaultResource: () => ({ kind: "matter" }),
  },
  file: {
    kindLabel: msg("File"),
    icon: File,
    category: "project",
    categoryOrder: 0,
    requiresProject: true,
    workbenchToggleOrder: 0,
    tabGroupingPolicy: FILE_TAB_GROUPING_POLICY,
    describeTitle: (ref, translate) =>
      isProjectFilesRootPath(ref.path)
        ? translate(msg("Files"))
        : (ref.path.split("/").at(-1) ?? ref.path),
    describeSubtitle: (ref, { projectTitles }) => {
      const projectLabel = projectTitles.get(ref.projectId);
      return projectLabel ? `${projectLabel} / ${ref.path}` : ref.path;
    },
    describeSummary: (ref) => (isProjectFilesRootPath(ref.path) ? "" : ref.path),
    createDefaultResource: ({ projectId, recent }) => {
      if (!projectId) return undefined;
      const existing = recent.find(
        (ref): ref is ResourceRefOf<"file"> => ref.kind === "file" && ref.projectId === projectId,
      );
      return existing ?? { kind: "file", projectId, path: PROJECT_FILES_ROOT_PATH };
    },
  },
  diff: {
    kindLabel: msg("Diff"),
    icon: GitDiff,
    category: "project",
    categoryOrder: 1,
    requiresProject: true,
    workbenchToggleOrder: 2,
    describeTitle: (ref, translate) => {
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
    },
    describeSubtitle: (ref, { projectTitles }) => projectTitles.get(ref.projectId),
    describeSummary: (ref) =>
      ref.scope.kind === "commit"
        ? ref.scope.commitSha.slice(0, 7)
        : ref.scope.kind === "branch_range" && ref.scope.baseRef
          ? ref.scope.baseRef
          : "",
    createDefaultResource: ({ projectId }) =>
      projectId ? { kind: "diff", projectId, scope: { kind: "working_tree" } } : undefined,
  },
  git: {
    kindLabel: msg("Git"),
    icon: GitBranch,
    category: "project",
    categoryOrder: 2,
    requiresProject: true,
    workbenchToggleOrder: 1,
    describeTitle: (_, translate) => translate(msg("Git workbench")),
    describeSubtitle: (ref, { projectTitles }) => projectTitles.get(ref.projectId),
    createDefaultResource: ({ projectId }) => (projectId ? { kind: "git", projectId } : undefined),
  },
  pr: {
    kindLabel: msg("Pull request"),
    icon: GitPullRequest,
    category: "project",
    categoryOrder: 3,
    requiresProject: true,
    describeTitle: (ref, translate) =>
      isPullRequestBrowserResource(ref)
        ? translate(msg("Pull requests"))
        : `${ref.repository}#${ref.number}`,
    describeSubtitle: (ref, { projectTitles }) => projectTitles.get(ref.projectId),
    describeSummary: (ref) =>
      isPullRequestBrowserResource(ref) ? "" : `${ref.repository}#${ref.number}`,
    createDefaultResource: ({ projectId, recent }) => {
      if (!projectId) return undefined;
      const existing = recent.find(
        (ref): ref is ResourceRefOf<"pr"> => ref.kind === "pr" && ref.projectId === projectId,
      );
      return existing ?? makePullRequestBrowserResource(projectId);
    },
  },
  issue: {
    kindLabel: msg("Issue"),
    icon: Bug,
    category: "project",
    categoryOrder: 4,
    requiresProject: true,
    describeTitle: (ref, translate) =>
      isIssueBrowserResource(ref) ? translate(msg("Issues")) : `${ref.scope} ${ref.key}`,
    describeSubtitle: (ref, { projectTitles }) => projectTitles.get(ref.projectId),
    describeSummary: (ref) => (isIssueBrowserResource(ref) ? "" : `${ref.scope} · ${ref.key}`),
    createDefaultResource: ({ projectId, recent }) => {
      if (!projectId) return undefined;
      const existing = recent.find(
        (ref): ref is ResourceRefOf<"issue"> => ref.kind === "issue" && ref.projectId === projectId,
      );
      return existing ?? makeIssueBrowserResource(projectId);
    },
  },
  terminal: {
    kindLabel: msg("Terminal"),
    icon: TerminalWindow,
    category: "run",
    categoryOrder: 0,
    splitAction: "spawn-terminal",
    confirmClose: (ref, { confirmTerminalClose, isTerminalActive }) =>
      confirmTerminalClose && (isTerminalActive ? isTerminalActive(ref.terminalId) : true),
    describeTitle: (ref, translate) =>
      translate(msg("Terminal {id}", { id: terminalNumber(ref.terminalId) ?? ref.terminalId })),
    describeSummary: (ref) => ref.terminalId,
    createDefaultResource: ({ live }) => {
      const existing = live.find(
        (ref): ref is ResourceRefOf<"terminal"> => ref.kind === "terminal",
      );
      return existing ?? { kind: "terminal", terminalId: DEFAULT_TERMINAL_ID };
    },
  },
  preview: {
    kindLabel: msg("Preview"),
    icon: Globe,
    category: "run",
    categoryOrder: 1,
    describeTitle: (_, translate) => translate(msg("Preview")),
    describeSummary: (ref) => (ref.sessionId === "new" ? "" : ref.sessionId),
    createDefaultResource: ({ live }) => {
      const existing = live.find((ref): ref is ResourceRefOf<"preview"> => ref.kind === "preview");
      return existing ?? { kind: "preview", sessionId: "new" };
    },
  },
  device: {
    kindLabel: msg("Device"),
    icon: DeviceMobile,
    category: "run",
    categoryOrder: 2,
    describeTitle: (ref, translate) => translate(msg("Device {id}", { id: ref.deviceId })),
    describeSummary: (ref) => ref.deviceId,
    createDefaultResource: ({ recent }) =>
      recent.find((ref): ref is ResourceRefOf<"device"> => ref.kind === "device"),
  },
  workflow: {
    kindLabel: msg("Workflow"),
    icon: FlowArrow,
    describeTitle: (ref, translate) =>
      ref.runId === WORKFLOW_WORKBENCH_RUN_ID
        ? translate(msg("Workflows"))
        : (ref.workflow ?? ref.runId),
    describeSubtitle: (ref) => (ref.workflow ? ref.runId : undefined),
    describeSummary: (ref) => (ref.workflow && ref.workflow !== ref.runId ? ref.runId : ""),
  },
  artifact: {
    kindLabel: msg("Artifact"),
    icon: Layout,
    describeTitle: (ref, translate) => translate(msg("Artifact {id}", { id: ref.artifactId })),
    describeSummary: (ref) => ref.artifactId,
  },
  observation: {
    kindLabel: msg("Observation"),
    icon: Eye,
    describeTitle: (ref, translate) =>
      translate(msg("Observation {id}", { id: ref.subscriptionId })),
    describeSummary: (ref) => ref.subscriptionId,
  },
};
