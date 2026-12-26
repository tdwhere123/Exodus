import { Revision, SourceId, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { SourcePageCursor } from "@exodus/contracts/source";
import type { SourceReadResult } from "@exodus/contracts/source";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ForkConclusionSource } from "~/domains/conversation/fork/connected/ForkConclusionSource";
import { render } from "../../../../render";

it("reads the saved original and drops its text when the next page is denied", async () => {
  const read = vi
    .fn<() => Promise<SourceReadResult>>()
    .mockResolvedValueOnce({
      kind: "page",
      source: { sourceId: SourceId.make("reply-original"), revision: Revision.make(2) },
      text: "Unedited original reply",
      nextCursor: SourcePageCursor.make("next-page"),
    })
    .mockResolvedValueOnce({ kind: "unauthorized" });
  await using _screen = await render(
    <ForkConclusionSource
      bringBackId={TrimmedNonEmptyString.make("saved-conclusion")}
      read={read}
    />,
    { router: false },
  );
  await page.getByRole("button", { name: "Check original reply" }).click();
  await expect.element(page.getByText("Unedited original reply", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Source reply-original · revision 2")).toBeVisible();
  await page.getByRole("button", { name: "Next page of original reply" }).click();
  await expect
    .element(page.getByText("You no longer have access to this original reply."))
    .toBeVisible();
  await expect
    .element(page.getByText("Unedited original reply", { exact: true }))
    .not.toBeInTheDocument();
  expect(read.mock.calls).toEqual([
    [{ bringBackId: "saved-conclusion", cursor: null, limit: 4096 }],
    [{ bringBackId: "saved-conclusion", cursor: "next-page", limit: 4096 }],
  ]);
});
