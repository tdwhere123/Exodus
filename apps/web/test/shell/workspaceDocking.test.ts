import { ProjectId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { m } from "~/i18n/messages";
import {
  buildWorkspaceAddableViews,
  buildWorkspaceDocking,
  buildWorkspaceViewPool,
} from "~/shell/workspace/workspaceViewPool";
import { buildPaneMenu } from "~/space/connected-panel/FreeformPaneActions";
import { resolveViewTitle } from "~/space/connected-panel/groupResourceTabs";
import { getDockMoveActions } from "~/space/dock/dockCommands";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createViewRef, resourcePanes } from "~/space/spaceLayout";
import { PROJECT_FILES_ROOT_PATH } from "~/space/viewRegistry";
import { createSpaceStore } from "~/space/spaceStore";
import {
  botId,
  makeWorkspaceDomainState,
} from "../domains/conversation/conversationWorkspace.test-fixtures";

it("uses current sessions, keeps setup reachable and labels diffs without protocol keys", () => {
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  try {
    const { registry } = store;
    store.addViewToResources({ kind: "preview", sessionId: "previous-thread" });
    store.addViewToResources({ kind: "terminal", terminalId: "term-9" });
    const snapshot = store.getSnapshot();
    const viewPool = buildWorkspaceViewPool(registry, snapshot, null, m);
    expect(viewPool.find((entry) => entry.kind === "daily-files")?.resource).toEqual({
      kind: "daily-files",
    });
    expect(viewPool.find((entry) => entry.kind === "preview")?.resource).toEqual({
      kind: "preview",
      sessionId: "new",
    });
    expect(viewPool.find((entry) => entry.kind === "terminal")?.resource).toEqual({
      kind: "terminal",
      terminalId: "term-1",
    });
    const setup = vi.fn();
    const entries = buildWorkspaceAddableViews({
      registry,
      snapshot,
      projectId: null,
      registeredProjects: [],
      translate: m,
      viewPool,
      onOpenResource: vi.fn(),
      onRequireProject: setup,
    });
    const menu = buildPaneMenu(
      buildWorkspaceDocking(null, registry, m),
      snapshot.effectiveLayout,
      store,
      null,
      entries,
    );
    menu.find(({ id }) => id === "file")!.onSelect();
    expect(setup).toHaveBeenCalledOnce();
    expect(menu.some(({ id }) => id === "git")).toBe(false);
    const projectId = ProjectId.make("docs");
    expect(
      resolveViewTitle(
        createViewRef({ kind: "diff", projectId, scope: { kind: "working_tree" } }),
        registry,
        m,
      ),
    ).toBe("Diff");
    expect(
      resolveViewTitle(createViewRef({ kind: "terminal", terminalId: "term-2" }), registry, m),
    ).toBe("Terminal 2");
  } finally {
    store.dispose();
  }
});

it("offers live conversations once and binds project submenus to the addressed split", () => {
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  try {
    const { registry } = store;
    const state = makeWorkspaceDomainState();
    const config = buildWorkspaceDocking(state, registry, m);
    const anchor = config.views[0]!.ref;
    expect(config.views.map(({ label }) => label)).toEqual(["Mira"]);
    const bot = state.bots[botId]!;
    expect(
      buildWorkspaceDocking(
        {
          ...state,
          bots: {
            [botId]: {
              ...bot,
              lifecycle: "deleting",
              isMain: false,
              deletionBarrierAt: bot.createdAt,
            },
          },
        },
        registry,
        m,
      ).views,
    ).toEqual([]);
    const first = { id: ProjectId.make("docs"), title: "Docs" };
    const second = { id: ProjectId.make("app"), title: "App" };
    store.addViewToResources({ kind: "file", path: "notes.md", projectId: first.id });
    const actions = getDockMoveActions(
      anchor,
      { container: "activity", anchor: true },
      store.getSnapshot().effectiveLayout,
      registry,
      m,
    );
    expect(actions.some((action) => action.id === "close")).toBe(false);
    const split = actions.find((action) => action.id === "split-resources")!.command;
    expect(store.applyDockCommand(split)).toBe(true);
    expect(store.applyDockCommand(split)).toBe(false);
    store.setViewKindEnabled("preview", false);
    const snapshot = store.getSnapshot();
    const layout = snapshot.effectiveLayout;
    const pane = resourcePanes(layout.resources)[1]!;
    const setup = vi.fn();
    const menu = (registeredProjects: readonly (typeof first)[]) => {
      const entries = buildWorkspaceAddableViews({
        registry,
        snapshot,
        projectId: null,
        registeredProjects,
        translate: m,
        viewPool: buildWorkspaceViewPool(registry, snapshot, null, m),
        onOpenResource: vi.fn(),
        onRequireProject: setup,
      });
      return buildPaneMenu(config, layout, store, null, entries, pane.id);
    };
    menu([])
      .find(({ id }) => id === "file")!
      .onSelect();
    expect(setup).toHaveBeenCalledOnce();
    const options = menu([first, second]);
    expect(options.find(({ id }) => id === "file")?.children?.[0]?.detail).toBe(config.moveLabel);
    expect(options.map(({ id }) => id)).not.toContain("preview");
    expect(options.map(({ id }) => id)).not.toContain(anchor.identityKey);
    options.find(({ id }) => id === "file")!.children![1]!.onSelect();
    const panes = resourcePanes(store.getSnapshot().effectiveLayout.resources);
    expect(panes[0]!.views[0]!.resource).toEqual({
      kind: "file",
      path: "notes.md",
      projectId: first.id,
    });
    const titles = {
      ...config,
      projectTitles: new Map([
        [first.id, first.title],
        [second.id, second.title],
      ]),
    };
    expect(resolveViewTitle(panes[0]!.views[0]!, registry, m, titles)).toBe("notes.md · Docs");
    expect(resolveViewTitle(panes[1]!.views[1]!, registry, m, titles)).toBe("Files · App");
    expect(panes[1]!.views.map(({ resource }) => resource)).toEqual([
      anchor.resource,
      { kind: "file", path: PROJECT_FILES_ROOT_PATH, projectId: second.id },
    ]);
  } finally {
    store.dispose();
  }
});

it("keeps disabled resources and project setup out of the add menu and ends with More views", () => {
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  try {
    const { registry } = store;
    store.setViewKindEnabled("terminal", false);
    store.setViewKindEnabled("file", false);
    const snapshot = store.getSnapshot();
    const entries = buildWorkspaceAddableViews({
      registry,
      snapshot,
      projectId: null,
      registeredProjects: [],
      translate: m,
      viewPool: buildWorkspaceViewPool(registry, snapshot, null, m),
      onOpenResource: vi.fn(),
      onRequireProject: vi.fn(),
    });
    const onManageViews = vi.fn();
    const menu = buildPaneMenu(
      { ...buildWorkspaceDocking(null, registry, m), onManageViews },
      snapshot.effectiveLayout,
      store,
      null,
      entries,
      "resources",
    );
    expect(menu.some(({ id }) => id === "file" || id === "terminal")).toBe(false);
    expect(menu.at(-1)?.label).toBe("More views");
    menu.at(-1)?.onSelect();
    expect(onManageViews).toHaveBeenCalledOnce();
  } finally {
    store.dispose();
  }
});

it.each([0, 1, 2])(
  "keeps project tools out of an unbound picker with %i registered folders",
  (count) => {
    const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
    try {
      expect(store.setViewKindEnabled("workflow", true)).toBe(true);
      const snapshot = store.getSnapshot();
      const viewPool = buildWorkspaceViewPool(store.registry, snapshot, null, m);
      const entries = buildWorkspaceAddableViews({
        registry: store.registry,
        snapshot,
        viewPool,
        projectId: null,
        registeredProjects: ["Exodus", "Docs"]
          .slice(0, count)
          .map((title) => ({ id: ProjectId.make(title), title })),
        translate: m,
        onOpenResource: vi.fn(),
      });
      const ids = entries.map((entry) => entry.id);
      expect(ids).toEqual(
        expect.arrayContaining([
          "daily-files",
          "matter",
          "file",
          "terminal",
          "preview",
          "automation",
        ]),
      );
      for (const id of ["git", "diff", "pr", "issue", "workflow"]) expect(ids).not.toContain(id);
      const file = entries.find((entry) => entry.id === "file");
      if (count === 0) expect(file?.detail).toBe("Add project folder");
      if (count === 1) expect(file?.groupLabel).toBe("Project · Exodus");
      if (count === 2)
        expect(file?.children?.map((child) => child.label)).toEqual(["Exodus", "Docs"]);
    } finally {
      store.dispose();
    }
  },
);
