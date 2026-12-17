import {
  useProjectEntriesQuery,
  useProjectFileQuery,
} from "~/domains/files/preview-core/state/projectFilesQueryState";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentScope } from "~/environments/access";
import { useProjects, useThreadShellsForProjectRefs } from "~/environments/entities";
import { environmentProjects, projectEnvironment } from "~/environments/workspace/projects";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import {
  useWriterLeaseSnapshot,
  useDraftProposalSnapshot,
} from "~/environments/workspace/collaboration";
import { useAssetUrlState } from "~/assets/assetUrls";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { assert, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { defaultInteractionTargetStore as chat } from "~/domains/interaction/target/interactionTargetStore";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { getSelectedGroupView, resourcePanes } from "~/space/spaceLayout";
import { createSpaceStore, defaultSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { PROJECT_FILES_ROOT_PATH } from "~/space/viewRegistry";
import { act, render } from "../../../render";
import "~/index.css";

const environmentId = EnvironmentId.make("daily-files-test");
const project = {
  environmentId,
  id: ProjectId.make("lake"),
  title: "Lake",
  workspaceRoot: "/lake",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const lake = Atom.make(project);
const missing = Atom.make(null);
let hasProject = true;
let canReadFiles = true;

vi.mock(import("~/environments/environments"), { spy: true });
vi.mock(import("~/environments/exodus"), { spy: true });
vi.mock(import("~/rpc/atomHooks"), { spy: true });
vi.mock(import("~/environments/access"), { spy: true });
vi.mock(import("~/environments/entities"), { spy: true });
vi.mock(import("~/environments/workspace/projects"), { spy: true });
vi.mock(import("~/environments/workspace/filesystem"), { spy: true });
vi.mock(import("~/environments/workspace/collaboration"), { spy: true });
vi.mock(import("~/assets/assetUrls"), { spy: true });

vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
vi.mocked(useEnvironmentScope).mockReturnValue(true);
vi.mocked(useExodusDomainProjection).mockReturnValue({
  status: "ready",
  state: emptyDomainProjectionState,
  error: null,
});
vi.mocked(useProjects).mockImplementation(() => [
  ...(hasProject ? [project] : []),
  { ...project, id: ProjectId.make("scratch"), title: "Scratch", isScratch: true },
  { ...project, environmentId: EnvironmentId.make("another"), title: "Remote" },
]);
vi.mocked(useThreadShellsForProjectRefs).mockReturnValue([]);
vi.mocked(environmentProjects.projectAtom).mockImplementation((ref) =>
  hasProject && ref.environmentId === environmentId && ref.projectId === project.id
    ? lake
    : missing,
);
vi.mocked(useFilesystemReadAccess).mockImplementation(() => ({
  canReadFiles,
  isPending: false,
  error: null,
}));
vi.mocked(useWriterLeaseSnapshot).mockReturnValue(null);
vi.mocked(useDraftProposalSnapshot).mockReturnValue(null);
vi.mocked(useAtomCommand).mockImplementation((command) =>
  command === projectEnvironment.workbenchDocuments
    ? vi.fn().mockResolvedValue({ _tag: "Success", value: { kind: "list", documents: [] } })
    : vi.fn(),
);
vi.mocked(useAssetUrlState).mockReturnValue({ _tag: "Loading" });

vi.mock(import("~/domains/files/explorer/FilesWorkspaceTools"));
vi.mock(import("~/domains/files/preview-core/state/projectFilesQueryState"));
vi.mocked(useProjectEntriesQuery).mockImplementation((_env, cwd) => ({
  data: {
    truncated: false,
    entries:
      cwd === project.workspaceRoot
        ? ["alpha.txt", "beta.txt"].map((path) => ({ path, kind: "file" as const }))
        : [],
  },
  isPending: false,
  error: null,
  refresh: vi.fn(),
}));
vi.mocked(useProjectFileQuery).mockReturnValue({
  data: null,
  isPending: false,
  error: null,
  readError: null,
  isFile: false,
  isNotFile: false,
  refresh: vi.fn(),
});

it("follows file availability and opens and updates the project tab only in the injected space", async () => {
  await page.viewport(1280, 800);
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const original = defaultSpaceStore.getSnapshot();
  const previous = chat.getActiveTarget();
  const conversationId = ConversationId.make("daily-files-current");
  chat.setExplicitTarget({ conversationId }, "user-select");
  chat.setDraftText(conversationId, "Keep this draft");
  const draft = chat.getDraft(conversationId);
  const verifyChat = () => {
    expect(chat.getActiveTarget()?.conversationId).toBe(conversationId);
    expect(chat.getDraft(conversationId)).toEqual(draft);
    expect(defaultSpaceStore.getSnapshot()).toBe(original);
  };
  const selected = () =>
    getSelectedGroupView(resourcePanes(store.getSnapshot().activeSpace.saved.resources)[0]!)
      ?.resource;
  try {
    const Daily = await store.registry.loadView("daily-files");
    assert(Daily, String(store.registry.getLoadState("daily-files").error));
    store.addViewToResources({ kind: "daily-files" });
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <SpaceStoreContext value={store}>
          <div data-exodus-shell="" style={{ width: 1200, height: 720 }}>
            <Daily container="resources" visible resource={{ kind: "daily-files" }} />
          </div>
        </SpaceStoreContext>
      </GTProvider>,
      { router: false },
    );
    const button = screen.getByRole("button", { name: "Lake" });
    await expect.element(button).toBeVisible();
    for (const name of ["Scratch", "Remote"])
      await expect.element(screen.getByRole("button", { name })).not.toBeInTheDocument();
    await act(() => store.setViewKindEnabled("file", false));
    await expect.element(button).not.toBeInTheDocument();
    await act(() => store.setViewKindEnabled("file", true));
    await button.click();
    const resource = selected();
    expect(resource).toEqual({
      kind: "file",
      projectId: project.id,
      path: PROJECT_FILES_ROOT_PATH,
    });
    verifyChat();
    const Files = await store.registry.loadView("file");
    assert(Files && resource?.kind === "file");
    await screen.rerender(
      <GTProvider locale="en" translations={{ en: {} }}>
        <SpaceStoreContext value={store}>
          <div data-exodus-shell="" style={{ width: 1200, height: 720 }}>
            <Files container="resources" visible resource={resource} />
          </div>
        </SpaceStoreContext>
      </GTProvider>,
    );
    await screen.getByRole("treeitem", { name: "beta.txt" }).click();
    expect(selected()).toEqual({ ...resource, path: "beta.txt" });
    verifyChat();
  } finally {
    chat.clearDraft(conversationId);
    chat.setExplicitTarget(previous, "user-select");
    store.dispose();
  }
});

it.each([
  [false, true, "Project workspace required"],
  [true, false, "Project access revoked"],
] as const)("handles project present=%s and read allowed=%s", async (present, allowed, message) => {
  hasProject = present;
  canReadFiles = allowed;
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  try {
    const Files = await store.registry.loadView("file");
    const Daily = await store.registry.loadView("daily-files");
    assert(Files && Daily, String(store.registry.getLoadState("file").error));
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <SpaceStoreContext value={store}>
          <Daily container="resources" visible resource={{ kind: "daily-files" }} />
          <Files
            container="resources"
            visible
            resource={{ kind: "file", projectId: project.id, path: PROJECT_FILES_ROOT_PATH }}
          />
        </SpaceStoreContext>
      </GTProvider>,
      { router: false },
    );
    await expect.element(screen.getByText(message)).toBeVisible();
    await expect.element(screen.getByRole("treeitem")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Lake" })).not.toBeInTheDocument();
    if (!allowed)
      await expect
        .element(screen.getByText("This connection cannot read documents."))
        .toBeVisible();
  } finally {
    hasProject = true;
    canReadFiles = true;
    store.dispose();
  }
});
