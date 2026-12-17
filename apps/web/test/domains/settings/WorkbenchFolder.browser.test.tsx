import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../render";
import { AddProjectFolderDialog } from "~/domains/settings/fields/WorkbenchFolderDialog";
import "~/index.css";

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
