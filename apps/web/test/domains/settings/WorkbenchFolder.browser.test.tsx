import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { FilesystemBrowseResult } from "@exodus/contracts/workspace";
import { AsyncResult, Atom } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../render";
import { AddProjectFolderDialog } from "~/host/overlays/AddProjectFolderDialog";
import "~/index.css";

const browseFixtures = vi.hoisted(() => ({
  byPartialPath: new Map<string, FilesystemBrowseResult>(),
}));

vi.mock("~/environments/workspace/filesystem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/workspace/filesystem")>();
  return {
    ...actual,
    filesystemEnvironment: {
      ...actual.filesystemEnvironment,
      browse: ({ input }: { readonly input: { readonly partialPath: string } }) => {
        const hit = browseFixtures.byPartialPath.get(input.partialPath);
        return Atom.make(
          hit
            ? AsyncResult.success(hit)
            : AsyncResult.initial<FilesystemBrowseResult, never>(false),
        );
      },
    },
  };
});

it("inspects a new folder, confirms its identity, and reconciles unknown registration as an existing folder", async () => {
  const submit = vi
    .fn()
    .mockResolvedValueOnce({ kind: "preview", identity: "first", workspaceRoot: "/work/new" })
    .mockResolvedValueOnce({ kind: "registration_unknown" })
    .mockResolvedValueOnce({ kind: "preview", identity: "second", workspaceRoot: "/work/new" })
    .mockResolvedValueOnce({
      kind: "registered",
      projectId: ProjectId.make("p"),
      workspaceRoot: "/work/new",
      created: false,
    });
  await using screen = await render(
    <GTProvider locale="en" translations={{}}>
      <AddProjectFolderDialog
        open
        environmentId={EnvironmentId.make("home")}
        onOpenChange={vi.fn()}
        onSubmit={submit}
      />
    </GTProvider>,
  );
  await screen.getByRole("textbox", { name: "Existing folder or parent path" }).fill("/work");
  await screen.getByRole("textbox", { name: "New folder name (optional)" }).fill("new");
  await screen.getByRole("button", { name: "Inspect folder", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Confirm registration" })).toBeVisible();
  expect(submit).toHaveBeenNthCalledWith(1, { action: "inspect", path: "/work", childName: "new" });
  await screen.getByRole("button", { name: "Confirm registration" }).click();
  expect(submit).toHaveBeenNthCalledWith(2, {
    action: "confirm",
    path: "/work",
    childName: "new",
    identity: "first",
  });
  await screen.getByRole("button", { name: "Check registration", exact: true }).click();
  expect(submit).toHaveBeenNthCalledWith(3, { action: "inspect", path: "/work/new" });
  await screen.getByRole("button", { name: "Confirm registration" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      "Folder registered. Bot access and conversation work locations are unchanged.",
    );
  expect(submit).toHaveBeenCalledTimes(4);
});

it.each(["denied", "conflict", "invalid", "failed"])(
  "requires a fresh inspection after %s",
  async (kind) => {
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ kind: "preview", identity: "i", workspaceRoot: "/work" })
      .mockResolvedValueOnce({ kind });
    await using screen = await render(
      <GTProvider locale="en" translations={{}}>
        <AddProjectFolderDialog
          open
          environmentId={EnvironmentId.make("home")}
          onOpenChange={vi.fn()}
          onSubmit={submit}
        />
      </GTProvider>,
    );
    await screen.getByRole("textbox", { name: "Existing folder or parent path" }).fill("/work");
    await screen.getByRole("button", { name: "Inspect folder", exact: true }).click();
    await screen.getByRole("button", { name: "Confirm registration" }).click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Inspect folder", exact: true }))
      .toBeVisible();
  },
);

it("registers an existing folder in one click with grant access when grantTarget is set", async () => {
  const onRegistered = vi.fn();
  const onOpenChange = vi.fn();
  const existingSubmit = vi
    .fn()
    .mockResolvedValueOnce({ kind: "preview", identity: "existing-id", workspaceRoot: "/work/app" })
    .mockResolvedValueOnce({
      kind: "registered",
      projectId: ProjectId.make("proj-app"),
      workspaceRoot: "/work/app",
      created: false,
    });

  await using screen = await render(
    <GTProvider locale="en" translations={{}}>
      <AddProjectFolderDialog
        open
        environmentId={EnvironmentId.make("home")}
        grantTarget={{ botName: "Lin" }}
        onOpenChange={onOpenChange}
        onRegistered={onRegistered}
        onSubmit={existingSubmit}
      />
    </GTProvider>,
  );

  await expect
    .element(screen.getByRole("radio", { name: "Read & write" }))
    .toHaveAttribute("aria-checked", "true");
  await screen.getByRole("radio", { name: "Read-only" }).click();
  await screen.getByRole("textbox", { name: "Existing folder or parent path" }).fill("/work/app");
  await screen.getByRole("button", { name: "Add & switch", exact: true }).click();

  expect(existingSubmit).toHaveBeenNthCalledWith(1, { action: "inspect", path: "/work/app" });
  expect(existingSubmit).toHaveBeenNthCalledWith(2, {
    action: "confirm",
    path: "/work/app",
    identity: "existing-id",
  });
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onRegistered).toHaveBeenCalledWith({
    projectId: ProjectId.make("proj-app"),
    workspaceRoot: "/work/app",
    created: false,
    access: "read",
  });
});

it("still pauses for confirmation when creating a new subfolder with grantTarget", async () => {
  const onRegistered = vi.fn();
  const newDirSubmit = vi
    .fn()
    .mockResolvedValueOnce({ kind: "preview", identity: "new-id", workspaceRoot: "/work/fresh" })
    .mockResolvedValueOnce({
      kind: "registered",
      projectId: ProjectId.make("proj-fresh"),
      workspaceRoot: "/work/fresh",
      created: true,
    });

  await using screen = await render(
    <GTProvider locale="en" translations={{}}>
      <AddProjectFolderDialog
        open
        environmentId={EnvironmentId.make("home")}
        grantTarget={{ botName: "Lin", defaultAccess: "work" }}
        onOpenChange={vi.fn()}
        onRegistered={onRegistered}
        onSubmit={newDirSubmit}
      />
    </GTProvider>,
  );

  await screen.getByRole("textbox", { name: "Existing folder or parent path" }).fill("/work");
  await screen.getByRole("textbox", { name: "New folder name (optional)" }).fill("fresh");
  await screen.getByRole("button", { name: "Add & switch", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Confirm & switch", exact: true }))
    .toBeVisible();
  expect(newDirSubmit).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: "Confirm & switch", exact: true }).click();
  expect(newDirSubmit).toHaveBeenNthCalledWith(2, {
    action: "confirm",
    path: "/work",
    childName: "fresh",
    identity: "new-id",
  });
  expect(onRegistered).toHaveBeenCalledWith({
    projectId: ProjectId.make("proj-fresh"),
    workspaceRoot: "/work/fresh",
    created: true,
    access: "work",
  });
});

it("lets users browse host directories visually without typing a raw path", async () => {
  browseFixtures.byPartialPath.clear();
  browseFixtures.byPartialPath.set("~", {
    parentPath: "/home/alice",
    entries: [
      { name: ".cache", fullPath: "/home/alice/.cache" },
      { name: "vibe", fullPath: "/home/alice/vibe" },
    ],
  });
  browseFixtures.byPartialPath.set("/home/alice/vibe/", {
    parentPath: "/home/alice/vibe",
    entries: [{ name: "Exodus", fullPath: "/home/alice/vibe/Exodus" }],
  });
  browseFixtures.byPartialPath.set("/home/alice/vibe/Exodus/", {
    parentPath: "/home/alice/vibe/Exodus",
    entries: [],
  });
  const onRegistered = vi.fn();
  const submit = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "preview",
      identity: "exodus-id",
      workspaceRoot: "/home/alice/vibe/Exodus",
    })
    .mockResolvedValueOnce({
      kind: "registered",
      projectId: ProjectId.make("proj-exodus"),
      workspaceRoot: "/home/alice/vibe/Exodus",
      created: false,
    });

  await using screen = await render(
    <GTProvider locale="en" translations={{}}>
      <AddProjectFolderDialog
        open
        environmentId={EnvironmentId.make("home")}
        grantTarget={{ botName: "Lin" }}
        onOpenChange={vi.fn()}
        onRegistered={onRegistered}
        onSubmit={submit}
      />
    </GTProvider>,
  );

  await expect.element(screen.getByRole("button", { name: "vibe", exact: true })).toBeVisible();
  expect(document.body.textContent).not.toContain(".cache");

  await screen.getByRole("button", { name: "vibe", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Exodus", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Exodus", exact: true }).click();
  await expect
    .element(screen.getByRole("textbox", { name: "Existing folder or parent path" }))
    .toHaveValue("/home/alice/vibe/Exodus");

  await screen.getByRole("button", { name: "Add & switch", exact: true }).click();
  expect(onRegistered).toHaveBeenCalledWith({
    projectId: ProjectId.make("proj-exodus"),
    workspaceRoot: "/home/alice/vibe/Exodus",
    created: false,
    access: "work",
  });
  browseFixtures.byPartialPath.clear();
});
