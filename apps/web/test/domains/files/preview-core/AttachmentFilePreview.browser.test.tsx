import "../../conversation/conversation.test.css";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../render";
import { AttachmentFilePreview } from "~/domains/files/preview-core/AttachmentFilePreview";
import { readInlineSelectionSource } from "~/domains/interaction/selection/InlineSelectionRoot";

vi.mock(import("~/ui/layout/toast"), () => {
  throw new Error("The attachment preview loaded the toast provider");
});
vi.mock(import("~/environments/settings/clientSettings"), () => {
  throw new Error("The attachment preview loaded legacy client settings");
});

it("renders a local source preview with attachment-only selection provenance", async () => {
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
    .poll(() => screen.container.querySelector("diffs-container")?.shadowRoot?.textContent ?? "", {
      timeout: 10_000,
    })
    .toContain("sharedPreview");

  // Keep the real preview wired as an attachment. The selection host uses this
  // registration to avoid citing an unrelated workspace file with the same name.
  const selectionRoot = screen.container
    .querySelector("diffs-container")
    ?.closest<HTMLElement>("[data-inline-selection]");
  expect(selectionRoot).toBeDefined();
  const source = readInlineSelectionSource(selectionRoot!);
  expect(source).toMatchObject({ kind: "attachment", label: "fixture.ts" });
  expect(source?.getText()).toBe("export const sharedPreview = true;");
});
