import { DraftTaskReviewView } from "@exodus/contracts/workspace";
import * as Schema from "effect/Schema";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import {
  TaskDraftProposalReview,
  matchTimelineTaskDraftReview,
} from "~/domains/files/writer-status/FileWriterBanner";
import { render } from "../../../render";

const at = "2027-01-01T11:20:00.000Z";
const decodeReview = Schema.decodeUnknownSync(DraftTaskReviewView);
const review = decodeReview({
  reviewId: "review-1",
  manifestDigest: "e".repeat(64),
  environmentId: "host-a",
  runId: "run-a",
  threadId: "thread-a",
  bindingId: "binding-a",
  bindingGeneration: 1,
  conversationId: "conversation-a",
  botId: "bot-a",
  authorLabel: "Ada",
  projectId: "project-a",
  cwd: "/repo",
  rootIdentity: { device: "1", inode: "2", birthtime: null },
  grantRevision: 1,
  createdAt: at,
  status: "proposed",
  receipt: null,
  files: [
    {
      proposalId: "one",
      relativePath: "first.txt",
      baseDigest: "a".repeat(64),
      resultDigest: "b".repeat(64),
      baseContents: "old first\n",
      content: "new first\n",
    },
    {
      proposalId: "two",
      relativePath: "second.txt",
      baseDigest: "c".repeat(64),
      resultDigest: "d".repeat(64),
      baseContents: "old second\n",
      content: "new second\n",
    },
  ],
});
const view = (props: Parameters<typeof TaskDraftProposalReview>[0]) => (
  <GTProvider locale="en" translations={{ en: {} }}>
    <TaskDraftProposalReview {...props} />
  </GTProvider>
);

it("shows the exact task diff without controls when current device may not write", async () => {
  await using screen = await render(view({ review }), { router: false });
  await expect
    .element(screen.getByText("Preview only. Applying changes is unavailable here."))
    .toBeVisible();
  const patches = Array.from(
    screen.container.querySelectorAll('[data-slot="draft-proposal-patch"]'),
  );
  expect(patches).toHaveLength(2);
  expect(patches[0]?.textContent).toContain("-old first\n+new first\n");
  expect(patches[1]?.textContent).toContain("-old second\n+new second\n");
  await expect
    .element(screen.getByRole("button", { name: "Apply changes", exact: true }))
    .not.toBeInTheDocument();
});
it("exposes exactly one human decision for both files, and blocks a repeated uncertain decision", async () => {
  const onApply = vi.fn(),
    onReject = vi.fn(),
    onRefresh = vi.fn();
  {
    await using screen = await render(
      view({
        review,
        decision: { pending: false, uncertain: false, onApply, onReject, onRefresh },
      }),
      { router: false },
    );
    expect(
      screen.container.querySelectorAll('[data-slot="draft-proposal-actions"] button'),
    ).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "Apply changes", exact: true }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onReject).not.toHaveBeenCalled();
  }
  {
    await using screen = await render(
      view({ review, decision: { pending: false, uncertain: true, onApply, onReject, onRefresh } }),
      { router: false },
    );
    await expect.element(screen.getByText("Review decision not yet confirmed.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Apply changes", exact: true }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Refresh review" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledTimes(1);
  }
});
it("rejects wrong origin and reports real partial outcomes without presenting repeat actions", async () => {
  const ref = { reviewId: review.reviewId, manifestDigest: review.manifestDigest };
  expect(matchTimelineTaskDraftReview(review, review.environmentId, review, ref)).toBe(review);
  expect(
    matchTimelineTaskDraftReview(review, review.environmentId, review, {
      ...ref,
      manifestDigest: "f".repeat(64),
    }),
  ).toBeNull();
  const partial = decodeReview({
    ...review,
    receipt: {
      reviewId: review.reviewId,
      requestId: "request-1",
      manifestDigest: review.manifestDigest,
      decision: "apply",
      state: "settled",
      progressVersion: 3,
      decidedAt: at,
      updatedAt: at,
      stopReason: "write_conflict",
      outcomes: [
        {
          proposalId: "one",
          status: "applied",
          attemptedAt: at,
          finishedAt: at,
          writtenRevision: { digest: "b".repeat(64), mtimeNs: "1", byteSize: 10 },
        },
        { proposalId: "two", status: "conflict", attemptedAt: at, finishedAt: at },
      ],
    },
  });
  await using screen = await render(view({ review: partial }), { router: false });
  await expect.element(screen.getByText("Only some file changes were applied.")).toBeVisible();
  await expect.element(screen.getByText("A file changed during application.")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Apply changes", exact: true }))
    .not.toBeInTheDocument();
});
