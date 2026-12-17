import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useQuietThreadShells } from "~/environments/entities";
import { useClientSettings } from "~/environments/settings/clientSettings";
import {
  usePreviewStreamAccess,
  refreshPreviewStreamAccess,
} from "~/environments/workspace/previewStream";
import { previewEnvironment } from "~/environments/workspace/collaboration";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, vi } from "vite-plus/test";
import PreviewResourceView from "~/domains/environment/preview/PreviewResourceView";
import { render } from "../../../render";

vi.mock(import("~/environments/environments"), { spy: true });
vi.mock(import("~/environments/exodus"), { spy: true });
vi.mock(import("~/rpc/atomHooks"), { spy: true });
vi.mock(import("~/environments/entities"), { spy: true });
vi.mock(import("~/environments/settings/clientSettings"), { spy: true });
vi.mock(import("~/environments/workspace/previewStream"), { spy: true });
vi.mock(import("~/environments/workspace/collaboration"), { spy: true });

export const openPreview = vi.fn();
vi.mocked(usePrimaryEnvironmentId).mockReturnValue(EnvironmentId.make("environment"));
vi.mocked(useExodusDomainProjection).mockReturnValue({
  status: "ready",
  state: emptyDomainProjectionState,
  error: null,
});
vi.mocked(useQuietThreadShells).mockReturnValue([
  { environmentId: EnvironmentId.make("environment"), id: ThreadId.make("thread") } as ReturnType<
    typeof useQuietThreadShells
  >[number],
]);
vi.mocked(useClientSettings).mockReturnValue([]);
vi.mocked(useAtomCommand).mockImplementation((command) =>
  command === previewEnvironment.open ? openPreview : vi.fn(),
);
vi.mocked(usePreviewStreamAccess).mockReturnValue(null);
vi.mocked(refreshPreviewStreamAccess).mockImplementation(vi.fn());

const url = "http://localhost:4173/notes";
const sessions = ["server", "desktop"].map((runtime) => ({
  threadId: "thread",
  tabId: runtime,
  runtime,
  headless: false,
  navStatus: { _tag: "Success", url, title: "Notes" },
}));
const list = Atom.make(AsyncResult.success({ serverEpoch: "epoch", sessions }));
const events = Atom.make(AsyncResult.initial(false));
const discovered = Atom.make(AsyncResult.success({ servers: [] }));

Object.assign(previewEnvironment, {
  list: () => list,
  events: () => events,
  discoveredServers: () => discovered,
});

export function preview(sessionId: string) {
  return (
    <PreviewResourceView resource={{ kind: "preview", sessionId }} container="resources" visible />
  );
}

export async function expectServerLaunch() {
  openPreview
    .mockReset()
    .mockImplementation(async ({ input }) => AsyncResult.success({ tabId: input.runtime }));
  await using screen = await render(preview("new"));
  await screen.getByRole("textbox", { name: "Preview launch URL" }).fill(url);
  await screen.getByRole("button", { name: /^Open$/ }).click();
  expect(openPreview).toHaveBeenCalledExactlyOnceWith({
    environmentId: "environment",
    input: expect.objectContaining({ threadId: "thread", url, runtime: "server" }),
  });
  await expect
    .element(screen.getByRole("button", { name: "Select element or region" }))
    .toBeDisabled();
  expect(document.querySelector('[data-slot="preview-stream-canvas"]')).toBeInTheDocument();
}
