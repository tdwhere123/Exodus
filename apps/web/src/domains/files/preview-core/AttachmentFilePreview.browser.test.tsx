import "~/domains/conversation/conversation.test.css";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../../test/render";
import { AttachmentFilePreview } from "./AttachmentFilePreview";

vi.mock(import("~/components/ui/toast"), () => {
  throw new Error("The attachment preview loaded the legacy toast provider");
});
vi.mock(import("~/composerDraftStore"), () => {
  throw new Error("The attachment preview loaded the legacy composer store");
});
vi.mock(import("~/hooks/useSettings"), () => {
  throw new Error("The attachment preview loaded legacy client settings");
});

it("renders a local source preview and honors its display preference standalone", async () => {
  const file = new Blob(["export const sharedPreview = true;"], { type: "text/plain" });
  await using screen = await render(
    <div style={{ display: "flex", width: 480, height: 240 }}>
      <AttachmentFilePreview
        file={file}
        name="fixture.ts"
        mimeType={file.type}
        sizeBytes={file.size}
        defaultWordWrap
        renderMarkdown={() => null}
        renderDocumentFrame={() => null}
        renderExpandedImage={() => null}
        renderMermaid={() => null}
      />
    </div>,
    { router: false },
  );
  await expect.element(screen.getByText("fixture.ts", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Disable word wrap" })).toBeVisible();
  await expect
    .poll(() => screen.container.querySelector("diffs-container")?.shadowRoot?.textContent)
    .toContain("sharedPreview");
});
