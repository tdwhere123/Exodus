import { EnvironmentId, Revision, SourceId, WorkItemId } from "@exodus/contracts/protocol/identity";
import type { ArtifactResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { expect, it, vi } from "vite-plus/test";
import ArtifactResourceView from "~/domains/files/artifact/ArtifactResourceView";
import type { Delivery } from "~/domains/files/daily/MessageDocument";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useEnvironmentScope } from "~/environments/access";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import { useAtomCommand } from "~/rpc/atomHooks";
import { projectEnvironment } from "~/environments/workspace/projects";
import { act, render } from "../../../render";

vi.mock(import("~/environments/environments"), { spy: true });
vi.mock(import("~/environments/access"), { spy: true });
vi.mock(import("~/environments/workspace/filesystem"), { spy: true });
vi.mock(import("~/rpc/atomHooks"), { spy: true });

it("reads only the selected authorized delivery from its own host, never a previous or guessed host", async () => {
  const environmentA = EnvironmentId.make("host-A");
  const environmentB = EnvironmentId.make("host-B");
  const source = { sourceId: SourceId.make("same-source"), revision: Revision.make(1) };
  const workItemId = WorkItemId.make("work-1");
  const artifact = {
    kind: "artifact",
    artifactId: "same-artifact",
    ...source,
    workItemId,
  } as const;
  const delivery = (contents: string, work = workItemId): Delivery => ({
    kind: "delivery",
    source,
    contents,
    digest: "b".repeat(64),
    documentId: null,
    locator: { kind: "work_artifact", workItemId: work, artifactId: "file" },
  });
  const pending = Promise.withResolvers<{ _tag: "Success"; value: Delivery }>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce({ _tag: "Success", value: delivery("Exact B") })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: delivery("Wrong work", WorkItemId.make("other")),
    });
  vi.mocked(useAtomCommand).mockImplementation((command) =>
    command === projectEnvironment.workbenchDocuments ? read : vi.fn(),
  );
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentA);
  vi.mocked(useFilesystemReadAccess).mockReturnValue({
    canReadFiles: true,
    isPending: false,
    error: null,
  });
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  const view = (resource: ArtifactResourceRef, visible = true) => (
    <ArtifactResourceView resource={resource} visible={visible} container="resources" />
  );

  await using screen = await render(view(artifact));
  expect(read).not.toHaveBeenCalled();
  await screen.rerender(view({ ...artifact, environmentId: environmentB }));
  expect(read).not.toHaveBeenCalled();
  const exactA = { ...artifact, environmentId: environmentA };
  await screen.rerender(view(exactA, false));
  expect(read).not.toHaveBeenCalled();
  vi.mocked(useEnvironmentScope).mockReturnValue(false);
  await screen.rerender(view(exactA));
  expect(read).not.toHaveBeenCalled();
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  // The mock has no reactive atom subscription, so pass a new equivalent prop to trigger a render.
  await screen.rerender(view({ ...exactA }));
  await expect.poll(() => read.mock.calls.length).toBe(1);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentB);
  await screen.rerender(view({ ...artifact, environmentId: environmentB }));
  await expect.element(screen.getByText("Exact B", { exact: true })).toBeVisible();
  await act(() => pending.resolve({ _tag: "Success", value: delivery("Late A") }));
  expect(screen.container.textContent).not.toContain("Late A");
  expect(
    screen.container
      .querySelector("[data-delivered-digest]")
      ?.getAttribute("data-delivered-digest"),
  ).toBe("b".repeat(64));
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentA);
  await screen.rerender(view(exactA));
  await expect.poll(() => read.mock.calls.length).toBe(3);
  expect(screen.container.textContent).not.toContain("Wrong work");
  expect(screen.container.querySelector('[data-slot="delivered-text"]')).toBeNull();
  expect(read.mock.calls).toEqual([
    [{ environmentId: environmentA, input: { action: "delivery", source } }],
    [{ environmentId: environmentB, input: { action: "delivery", source } }],
    [{ environmentId: environmentA, input: { action: "delivery", source } }],
  ]);
});
