import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ProjectEntry } from "@exodus/contracts/workspace";
import { describe, expect, it, vi } from "vite-plus/test";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  areAllDirectoriesExpanded,
  setAllDirectoriesExpanded,
} from "~/ui/file-tree/fileTreeExpansion";
import {
  buildChatFileReference,
  buildFileExplorerTree,
  collectAncestorDirectoryPaths,
  collectDirectoryPaths,
  createFileTreeExpansionModel,
  flattenFileExplorerTree,
  insertFileReferenceIntoDraft,
  resolveEffectiveCollapsedPaths,
  resolveFileAvailabilityStatus,
  resolveFilePreviewMode,
} from "~/domains/files/explorer/fileExplorerProjection";
import { resolveFileWriter } from "~/domains/files/explorer/fileExplorerWriter";

const PROJECT_ALPHA = ProjectId.make("project-alpha");
const CONVERSATION_MAIN = ConversationId.make("conv-main-alpha");
const BOT_ALPHA = BotId.make("bot-alpha");
const THREAD_ALPHA = ThreadId.make("thread-alpha");

describe("fileExplorerProjection", () => {
  it("builds a folder-first sorted tree from flat entries and synthesizes ancestor directories", () => {
    const entries: ReadonlyArray<ProjectEntry> = [
      { path: "README.md", kind: "file" },
      { path: "src/zeta.ts", kind: "file" },
      { path: "src/components/Button.tsx", kind: "file" },
      { path: "docs/guide.md", kind: "file" },
      { path: "package.json", kind: "file" },
    ];

    const tree = buildFileExplorerTree(entries);
    expect(tree.map((node) => `${node.kind}:${node.name}`)).toEqual([
      "directory:docs",
      "directory:src",
      "file:package.json",
      "file:README.md",
    ]);

    const srcNode = tree[1];
    expect(srcNode?.kind).toBe("directory");
    if (srcNode?.kind === "directory") {
      expect(srcNode.children.map((node) => `${node.kind}:${node.name}`)).toEqual([
        "directory:components",
        "file:zeta.ts",
      ]);
    }
  });

  it("filters tree entries by search query and auto-expands matching ancestor folders", () => {
    const entries: ReadonlyArray<ProjectEntry> = [
      { path: "src/domain/alpha.ts", kind: "file" },
      { path: "src/domain/beta.ts", kind: "file" },
      { path: "docs/changelog.md", kind: "file" },
    ];

    const filtered = buildFileExplorerTree(entries, { searchQuery: "ALPHA" });
    expect(filtered.map((node) => node.path)).toEqual(["src"]);

    const collapsed = new Set<string>(["src", "src/domain"]);
    const flattened = flattenFileExplorerTree(filtered, collapsed, true);
    expect(flattened.map((row) => row.node.path)).toEqual([
      "src",
      "src/domain",
      "src/domain/alpha.ts",
    ]);
  });

  it("integrates collapsed directory state with FileTreeExpansionModel", () => {
    const entries: ReadonlyArray<ProjectEntry> = [
      { path: "docs/intro.md", kind: "file" },
      { path: "src/index.ts", kind: "file" },
    ];
    const tree = buildFileExplorerTree(entries);
    const directories = collectDirectoryPaths(tree);
    let collapsed: ReadonlySet<string> = new Set(["docs"]);

    const model = createFileTreeExpansionModel(directories, collapsed, (next) => {
      collapsed = next;
    });
    expect(areAllDirectoriesExpanded(model, directories)).toBe(false);

    setAllDirectoriesExpanded(model, directories, true);
    expect(collapsed.size).toBe(0);

    const refreshedModel = createFileTreeExpansionModel(directories, collapsed, (next) => {
      collapsed = next;
    });
    expect(areAllDirectoriesExpanded(refreshedModel, directories)).toBe(true);
  });

  it("collapses subdirectories by default except ancestors of the selected file and honors overrides", () => {
    const entries: ReadonlyArray<ProjectEntry> = [
      { path: "docs/guide/intro.md", kind: "file" },
      { path: "src/app/index.ts", kind: "file" },
      { path: "src/app/utils/format.ts", kind: "file" },
    ];
    const tree = buildFileExplorerTree(entries);
    const directories = collectDirectoryPaths(tree);

    expect([...collectAncestorDirectoryPaths("src/app/index.ts")]).toEqual(["src", "src/app"]);

    const collapsed = resolveEffectiveCollapsedPaths(directories, "src/app/index.ts", new Map());
    expect(collapsed.has("src")).toBe(false);
    expect(collapsed.has("src/app")).toBe(false);
    expect(collapsed.has("src/app/utils")).toBe(true);
    expect(collapsed.has("docs")).toBe(true);
    expect(collapsed.has("docs/guide")).toBe(true);

    const overridden = resolveEffectiveCollapsedPaths(
      directories,
      "src/app/index.ts",
      new Map([
        ["src/app", false],
        ["docs", true],
      ]),
    );
    expect(overridden.has("src/app")).toBe(true);
    expect(overridden.has("docs")).toBe(false);
  });

  it("detects preview/editor modes and editable gating accurately", () => {
    expect(resolveFilePreviewMode("docs/README.md")).toMatchObject({
      mode: "markdown",
      editable: true,
    });
    expect(resolveFilePreviewMode("src/app.ts")).toMatchObject({
      mode: "code",
      editable: true,
      language: { label: "ts", markdown: false },
    });
    expect(resolveFilePreviewMode("data/report.csv")).toMatchObject({
      mode: "table",
      editable: true,
      delimiter: ",",
    });
    expect(resolveFilePreviewMode("diagrams/arch.mmd")).toMatchObject({
      mode: "mermaid",
      editable: false,
    });
    expect(resolveFilePreviewMode("assets/logo.png")).toMatchObject({
      mode: "media",
      editable: false,
    });
    expect(resolveFilePreviewMode("specs/plan.pdf")).toMatchObject({
      mode: "document",
      editable: false,
    });
    expect(resolveFilePreviewMode("db/store.sqlite")).toMatchObject({
      mode: "binary",
      editable: false,
    });
  });

  it("resolves explicit file availability statuses cleanly", () => {
    expect(
      resolveFileAvailabilityStatus({
        hasProject: false,
        selectedPath: "README.md",
      }),
    ).toBe("no_project");

    expect(
      resolveFileAvailabilityStatus({
        hasProject: true,
        isScratchProject: true,
        selectedPath: "README.md",
      }),
    ).toBe("no_project");

    expect(
      resolveFileAvailabilityStatus({
        hasProject: true,
        projectAccessRevoked: true,
        selectedPath: "README.md",
      }),
    ).toBe("revoked");

    expect(
      resolveFileAvailabilityStatus({
        hasProject: true,
        readFailure: "workspace_path_outside_root",
        selectedPath: "../secret.txt",
      }),
    ).toBe("revoked");

    expect(
      resolveFileAvailabilityStatus({
        hasProject: true,
        isMissing: true,
        selectedPath: "deleted.md",
      }),
    ).toBe("missing");

    expect(
      resolveFileAvailabilityStatus({
        hasProject: true,
        externallyChanged: true,
        selectedPath: "README.md",
      }),
    ).toBe("changed");

    expect(
      resolveFileAvailabilityStatus({
        hasProject: true,
        selectedPath: "README.md",
      }),
    ).toBe("ready");
  });

  it("builds and inserts chat references into draft without mutating InteractionTarget", () => {
    const store = createInteractionTargetStore({ storage: null });
    const initialTarget = { conversationId: CONVERSATION_MAIN };
    const spySetTarget = vi.spyOn(store, "setExplicitTarget");
    store.setExplicitTarget(initialTarget, "user-select");
    spySetTarget.mockClear();

    const purePayload = buildChatFileReference({
      projectId: PROJECT_ALPHA,
      path: "docs/Architecture Notes.md",
      revealLine: 18,
      excerpt: "Section heading",
      activeConversationId: CONVERSATION_MAIN,
    });
    expect(purePayload.resource).toEqual({
      kind: "file",
      projectId: PROJECT_ALPHA,
      path: "docs/Architecture Notes.md",
      revealLine: 18,
    });
    expect(purePayload.draftToken).toBe("[Architecture Notes.md](docs/Architecture%20Notes.md)");

    const inserted = insertFileReferenceIntoDraft(store, {
      projectId: ProjectId.make("project-other"),
      path: "src/handler.ts",
      revealLine: 42,
      excerpt: "export function handle() {}",
    });

    expect(spySetTarget).not.toHaveBeenCalled();
    expect(store.getActiveTarget()).toEqual(initialTarget);
    expect(store.getDraft(CONVERSATION_MAIN)?.selection).toEqual(inserted.citation);
  });

  it("veils only the leased file while a running work item stays invisible to other files", () => {
    const bindingId = BindingId.make("binding-main");
    const workerBindingId = BindingId.make("binding-worker");
    const runId = RunId.make("run-active");
    const attemptId = RunAttemptId.make("attempt-1");
    const workerThreadId = ThreadId.make("thread-worker");
    const workItemId = WorkItemId.make("work-item-1");
    const workAttemptId = WorkAttemptId.make("work-attempt-1");

    const baseBot = {
      botId: BOT_ALPHA,
      name: "Ada",
      avatar: null,
      identityColor: "amber" as const,
      defaultModel: null,
      version: EntityVersion.make(1),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      lifecycle: "active" as const,
      deletionBarrierAt: null,
      isMain: true,
    };
    const domainState = {
      ...emptyDomainProjectionState,
      bots: { [BOT_ALPHA]: baseBot },
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId: CONVERSATION_MAIN,
          botId: BOT_ALPHA,
          kind: "bot_main" as const,
          generation: 1,
          projectId: PROJECT_ALPHA,
          threadId: THREAD_ALPHA,
          version: EntityVersion.make(1),
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          status: "valid" as const,
          invalidationReason: null,
        },
        [workerBindingId]: {
          bindingId: workerBindingId,
          conversationId: null,
          botId: BOT_ALPHA,
          kind: "ephemeral_worker" as const,
          generation: 1,
          projectId: PROJECT_ALPHA,
          threadId: workerThreadId,
          version: EntityVersion.make(1),
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          status: "valid" as const,
          invalidationReason: null,
        },
      },
      workItems: {
        [workItemId]: {
          workItemId,
          title: "Refactor auth",
          goal: "Update auth module",
          completionCondition: "Tests green",
          origin: {
            conversationId: CONVERSATION_MAIN,
            bindingId,
            messageId: null,
            initiator: { kind: "bot" as const, botId: BOT_ALPHA },
            audience: { kind: "project" as const, projectId: PROJECT_ALPHA },
          },
          responsibleBotId: BOT_ALPHA,
          projectId: PROJECT_ALPHA,
          currentAttemptId: null,
          result: null,
          artifacts: [],
          status: "running" as const,
          version: EntityVersion.make(2),
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
      workAttempts: {
        [workAttemptId]: {
          attemptId: workAttemptId,
          workItemId,
          attemptOrdinal: 1,
          bindingId: workerBindingId,
          childThreadId: workerThreadId,
          launchMode: "parent_run_delegation" as const,
          parentRunId: runId,
          delegatedTaskId: null,
          runId,
          executionSnapshotId: null,
          phase: "result_pending" as const,
          terminalOutcome: null,
          result: null,
          failureReason: null,
          isArchivedLateResult: false,
          version: EntityVersion.make(1),
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
    };

    const leased = {
      resourceKind: "workspace_file" as const,
      projectId: PROJECT_ALPHA,
      workspaceCwd: "/project",
      relativePath: "src/notes.md",
      phase: "write",
      threadId: THREAD_ALPHA,
      runId,
      attemptId,
      writerKind: "bot" as const,
    };
    const workerLease = {
      ...leased,
      relativePath: "src/auth.ts",
      threadId: workerThreadId,
      phase: "edit",
    };

    expect(
      resolveFileWriter({
        leases: [{ ...leased, workspaceCwd: "/other-checkout" }],
        projectId: PROJECT_ALPHA,
        workspaceCwd: "/project",
        relativePath: "src/notes.md",
        domainState,
      }),
    ).toBeNull();
    expect(
      resolveFileWriter({
        leases: [leased],
        projectId: PROJECT_ALPHA,
        workspaceCwd: "/project",
        relativePath: "src/other.md",
        domainState,
      }),
    ).toBeNull();
    expect(
      resolveFileWriter({
        leases: null,
        projectId: PROJECT_ALPHA,
        workspaceCwd: "/project",
        relativePath: "src/notes.md",
        domainState,
      }),
    ).toBeNull();
    expect(
      resolveFileWriter({
        leases: [leased, workerLease],
        projectId: PROJECT_ALPHA,
        workspaceCwd: "/project",
        relativePath: "./src/notes.md",
        domainState,
      }),
    ).toMatchObject({
      writer: { kind: "bot", name: "Ada" },
      phase: "write",
      botId: BOT_ALPHA,
    });
    expect(
      resolveFileWriter({
        leases: [workerLease],
        projectId: PROJECT_ALPHA,
        workspaceCwd: "/project",
        relativePath: "src/auth.ts",
        domainState,
      })?.writer,
    ).toEqual({
      kind: "worker",
      name: "Refactor auth",
      responsibleBotName: "Ada",
    });
  });
});
