import type { PreviewResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { expect, it, vi } from "vite-plus/test";
import { ConnectedPreviewWorkspace } from "~/domains/environment/preview/PreviewResourceView";
import { render } from "../../../render";

const resource = { kind: "preview" as const, sessionId: "preview-session-1" };

it("invokes Reload and Open external link callbacks from the live preview toolbar", async () => {
  const onReload = vi.fn();
  const onOpenExternal = vi.fn();

  await using screen = await render(
    <ConnectedPreviewWorkspace
      resource={resource}
      visible={true}
      status="live"
      url="http://localhost:4173/notes"
      viewport={{ _tag: "freeform", width: 1280, height: 800 }}
      adapter={{
        kind: "stream",
        renderStream: (ref: PreviewResourceRef, visible: boolean) => (
          <div
            data-testid="preview-stream-frame"
            data-session={ref.sessionId}
            data-visible={String(visible)}
          >
            Stream ready
          </div>
        ),
      }}
      onReload={onReload}
      onOpenExternal={onOpenExternal}
    />,
  );

  await expect.element(screen.getByText("http://localhost:4173/notes")).toBeInTheDocument();
  await expect.element(screen.getByText("1280 x 800")).toBeInTheDocument();
  await expect.element(screen.getByTestId("preview-stream-frame")).toBeInTheDocument();

  await screen.getByRole("button", { name: /^Reload preview$/i }).click();
  expect(onReload).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: /^Open external link$/i }).click();
  expect(onOpenExternal).toHaveBeenCalledTimes(1);
});

it("displays disconnected and error states cleanly and invokes Retry", async () => {
  const onRetry = vi.fn();
  await using screen = await render(
    <ConnectedPreviewWorkspace
      resource={resource}
      visible={true}
      status="error"
      errorMessage="Localhost refused connection"
      adapter={null}
      onRetry={onRetry}
    />,
  );

  await expect.element(screen.getByText("Preview failed to load")).toBeInTheDocument();
  await expect.element(screen.getByText("Localhost refused connection")).toBeInTheDocument();

  await screen.getByRole("button", { name: /^Retry$/i }).click();
  expect(onRetry).toHaveBeenCalledTimes(1);

  await screen.rerender(
    <ConnectedPreviewWorkspace
      resource={resource}
      visible={true}
      status="disconnected"
      adapter={null}
      onRetry={onRetry}
    />,
  );

  await expect.element(screen.getByText("Preview disconnected")).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Reload preview$/i })).toBeDisabled();
});
